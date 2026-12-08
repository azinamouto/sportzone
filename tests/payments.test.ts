import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHmac } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import express from 'express';
// Establish isolation BEFORE importing modules that load dotenv or sessions.
process.env.DOTENV_CONFIG_PATH = '__payments_test_no_env__';
process.env.NODE_ENV = 'test';
for (const key of ['SUPABASE_URL','SUPABASE_SERVICE_ROLE_KEY','SUPABASE_KEY','SUPABASE_ANON_KEY','VERCEL']) delete process.env[key];
const { SqlTestStore, GatewayFixture, receiptToken } = await import('./helpers/payment-fixtures.ts');
const { PaymentService } = await import('../server/payments/service.ts');
const { paymentRoutes, webhookHandler } = await import('../server/payments/routes.ts');
const { PayMongo, inspectSession, verifyWebhook, requireGateway } = await import('../server/payments/paymongo.ts');
const { AuthController } = await import('../server/controllers/AuthController.ts');

test('checkout lifecycle uses transactional SQL, private tokens, signed events and real route boundaries', { timeout: 30000 }, async () => {
  const keys = ['PAYMENTS_ENABLED','PAYMONGO_MODE','PAYMONGO_SECRET_KEY','PAYMONGO_WEBHOOK_SECRET','PAYMENT_APP_URL','PAYMENTS_ALLOW_LIVE','PAYMONGO_METHODS','ADMIN_EMAIL','ADMIN_PASSWORD','ADMIN_USERS'];
  const old = Object.fromEntries(keys.map(k => [k,process.env[k]]));
  Object.assign(process.env, { PAYMENTS_ENABLED:'true', PAYMONGO_MODE:'test',PAYMONGO_SECRET_KEY:'sk_test_fixture',
    PAYMONGO_WEBHOOK_SECRET:'fixture-secret',PAYMENT_APP_URL:'https://test.example',PAYMENTS_ALLOW_LIVE:'false',
    PAYMONGO_METHODS:'gcash,maya,card',ADMIN_EMAIL:'payments@test.invalid',ADMIN_PASSWORD:'payments-fixture-password',ADMIN_USERS:'[]' });
  const store = new SqlTestStore();
  const gateway = new GatewayFixture();
  const service = new PaymentService(store,gateway);
  const app = express();
  app.post('/api/payments/webhook',express.raw({type:'application/json'}),webhookHandler(service));
  app.use(express.json());
  app.post('/api/auth/login',AuthController.login);
  app.use('/api',paymentRoutes(service));
  const server = app.listen(0,'127.0.0.1');
  await new Promise<void>(resolve => server.once('listening',resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const origin = `http://127.0.0.1:${address.port}`;
  const request = async (path: string, body?: any, token = receiptToken, admin = '') => fetch(`${origin}/api${path}`, {
    method:body === undefined ? 'GET':'POST',headers:{'Content-Type':'application/json','X-Receipt-Token':token,...(admin ? {Authorization:`Bearer ${admin}`}:{})},
    body:body === undefined ? undefined:JSON.stringify(body),
  });
  const event = (p: any, id = 'evt_Success') => ({data:{id,type:'event',attributes:{type:'checkout_session.payment.paid',livemode:false,
    data:gateway.sessions.get(p.provider_session_id)}}});
  const sendEvent = async (payload: any, forged = false) => {
    const raw = JSON.stringify(payload);
    const t = Math.floor(Date.now()/1000);
    const signature = createHmac('sha256','fixture-secret').update(`${t}.${raw}`).digest('hex');
    return fetch(`${origin}/api/payments/webhook`,{method:'POST',headers:{'Content-Type':'application/json',
      'Paymongo-Signature':`t=${t},te=${forged?'0'.repeat(64):signature},li=`},body:raw});
  };
  try {
    await store.init();
    // Ensure a rerun neither duplicates rates nor drops financial tables.
    await store.pg.exec(await readFile(new URL('../migrations/20261018_checkout.sql',import.meta.url),'utf8'));
    await store.seed('SZ-MXD8BHN9-464','pending');
    for (const credential of ['', 'bad', 'b'.repeat(64)]) {
      assert.equal((await request('/requests/SZ-MXD8BHN9-464/checkout',undefined,credential)).status,404);
      assert.equal((await request('/requests/SZ-MXD8BHN9-464/checkout',{method:'card'},credential)).status,404);
    }
    await assert.rejects(store.result(Promise.resolve({data:null,error:{message:'booking_unconfirmed'}})),
      /The venue must confirm your booking/i, 'Production storage translates ineligible booking states into a customer explanation');
    const pendingBooking = await request('/requests/SZ-MXD8BHN9-464/checkout',{method:'card'});
    assert.equal(pendingBooking.status,409);
    assert.equal((await pendingBooking.json()).message,'booking_unconfirmed',
      'The SQL fixture exposes the underlying eligibility condition');
    assert.equal(gateway.creates,0);
    await store.pg.query("update booking_requests set status='confirmed' where id='SZ-MXD8BHN9-464'");
    const summary = await (await request('/requests/SZ-MXD8BHN9-464/checkout')).json();
    assert.equal(summary.data.amount,52500);
    assert.equal(summary.data.booking.name,'Test Customer');
    assert.equal(summary.data.booking.tracking_token_hash,undefined);
    assert.deepEqual(summary.data.methods,['gcash','maya','card','cash']);
    for (const method of ['constructor','__proto__','crypto',null]) assert.equal((await request('/requests/SZ-MXD8BHN9-464/checkout',{method})).status,422);
    assert.equal((await request('/requests/SZ-MXD8BHN9-464/checkout',{method:'card',expected_amount:1})).status,409);
    assert.equal(gateway.creates,0,'Price changes require another customer review');

    const responses = await Promise.all(Array.from({length:8},()=>request('/requests/SZ-MXD8BHN9-464/checkout',{method:'card',amount:1,status:'paid'})));
    for (const response of responses) assert.equal(response.status,200);
    let p = (await store.forBooking('SZ-MXD8BHN9-464'))[0];
    assert.equal(gateway.creates,1);
    assert.equal(p.amount,52500);
    assert.equal(p.status,'pending');
    assert.equal((await store.booking('SZ-MXD8BHN9-464')).status,'confirmed');
    assert.equal((await request('/requests/SZ-MXD8BHN9-464/checkout',{method:'cash'})).status,409);
    assert.equal((await request(`/payments/${p.id}/confirm-cash`,{})).status,401);
    assert.equal((await request('/payments')).status,401);
    await store.seed('SZ-OTHER');
    assert.equal((await request(`/requests/SZ-OTHER/payments/${p.id}/cancel`,{})).status,404);
    assert.equal((await request(`/requests/SZ-MXD8BHN9-464/checkout?status=paid&success=true`)).status,200);
    assert.equal((await store.find(p.id)).status,'pending','A success URL cannot pay a booking');
    await assert.rejects(store.pg.query("update booking_requests set status='rejected' where id='SZ-MXD8BHN9-464'"));
    await assert.rejects(store.pg.query("update booking_requests set duration=3 where id='SZ-MXD8BHN9-464'"));
    gateway.fail(p.provider_session_id!);
    assert.equal((await request(`/requests/SZ-MXD8BHN9-464/payments/${p.id}/refresh`,{})).status,200);
    assert.equal((await store.find(p.id)).status,'failed');
    await request('/requests/SZ-MXD8BHN9-464/checkout',{method:'card'});
    assert.equal(gateway.creates,1,'Failed attempts reuse the same session');
    gateway.denyExpiry = true;
    assert.equal((await request(`/requests/SZ-MXD8BHN9-464/payments/${p.id}/cancel`,{})).status,409);
    assert.notEqual((await store.find(p.id)).status,'cancelled');
    gateway.denyExpiry = false;
    gateway.pay(p.provider_session_id!);
    assert.equal((await sendEvent(event(p),true)).status,401);
    assert.equal((await store.find(p.id)).status,'failed');
    assert.equal((await sendEvent(event(p))).status,200);
    assert.equal((await sendEvent(event(p))).status,200);
    p = await store.find(p.id);
    assert.equal(p.status,'paid');
    assert.equal((await store.pg.query<any>("select count(*) from payment_events where event_id='evt_Success'")).rows[0].count,1);
    assert.equal((await service.cancel(p)).status,'paid');
    await assert.rejects(store.pg.query("delete from booking_requests where id='SZ-MXD8BHN9-464'"));
    // Late stale verification and duplicated events cannot regress Paid.
    await store.apply(p.id,{status:'failed',sessionId:p.provider_session_id,providerPayment:null,checkoutUrl:null,refunded:0},'evt_Old','payment.failed');
    assert.equal((await store.find(p.id)).status,'paid');
    gateway.refund(p.provider_session_id!,10000);
    await service.reconcile(p);
    assert.equal((await store.find(p.id)).refunded_amount,10000);
    assert.equal((await store.find(p.id)).status,'paid');
    gateway.refund(p.provider_session_id!,42500);
    const refundEvent = {data:{id:'evt_Refund',attributes:{livemode:false,type:'payment.refund.updated',
      data:{type:'refund',id:'ref_Test1',attributes:{payment_id:p.provider_payment_id}}}}};
    assert.equal((await sendEvent(refundEvent)).status,200);
    assert.equal((await store.find(p.id)).status,'refunded');
    await store.apply(p.id,{status:'paid',sessionId:p.provider_session_id,providerPayment:p.provider_payment_id,checkoutUrl:null,refunded:0});
    assert.equal((await store.find(p.id)).refunded_amount,52500);
    assert.equal((await store.find(p.id)).status,'refunded');

    // Provider cancellation releases the slot; the old financial record remains.
    let other = await service.start('SZ-OTHER',receiptToken,'gcash');
    await assert.rejects(store.apply(other.id,{status:'paid',sessionId:other.provider_session_id,
      providerPayment:p.provider_payment_id,checkoutUrl:null,refunded:0},'evt_DuplicatePayment','checkout_session.payment.paid'));
    assert.equal(await store.hasEvent('evt_DuplicatePayment'),false,'A failed update rolls back the webhook ledger insertion');
    assert.equal((await store.find(other.id)).status,'pending');
    assert.equal((await service.cancel(await store.find(other.id))).status,'cancelled');
    other = await service.start('SZ-OTHER',receiptToken,'maya');
    gateway.pay(other.provider_session_id!);
    await service.reconcile(await store.find(other.id));
    assert.equal((await store.find(other.id)).status,'paid');
    assert.equal((await store.forBooking('SZ-OTHER')).length,2);

    await store.seed('SZ-CASH');
    const cash = await service.start('SZ-CASH',receiptToken,'cash');
    assert.equal(cash.status,'pending');
    const login = await (await request('/auth/login',{email:process.env.ADMIN_EMAIL,password:process.env.ADMIN_PASSWORD})).json();
    assert.ok(login.token);
    assert.equal((await request(`/payments/${other.id}/confirm-cash`,{},receiptToken,login.token)).status,409);
    for (let i=0;i<2;i++) assert.equal((await request(`/payments/${cash.id}/confirm-cash`,{},receiptToken,login.token)).status,200);
    assert.equal((await store.find(cash.id)).cash_confirmed_by,'payments@test.invalid');
    assert.equal((await store.pg.query<any>("select count(*) from payment_events where kind='cash.confirm'")).rows[0].count,1);
    const list = await (await request('/payments?status=paid',undefined,receiptToken,login.token)).json();
    assert.equal(list.data.count,2);
    await store.seed('SZ-UNPAID');
    const unpaid = await (await request('/payments/unpaid',undefined,receiptToken,login.token)).json();
    assert.equal(unpaid.data.count,1);
    assert.equal(unpaid.data.bookings[0].id,'SZ-UNPAID');
    assert.equal((await request('/payments?status=forged',undefined,receiptToken,login.token)).status,422);

    // Lost create response: concurrent/repeated requests never generate a second session.
    await store.seed('SZ-UNCERTAIN');
    gateway.loseCreateResponse = true;
    await assert.rejects(service.start('SZ-UNCERTAIN',receiptToken,'card'));
    const countBefore = gateway.creates;
    const uncertain = await service.start('SZ-UNCERTAIN',receiptToken,'card');
    assert.equal(uncertain.checkout_url,null);
    assert.equal(gateway.creates,countBefore);
    const originalSessionId = `cs_Test${gateway.creates}`;
    gateway.loseCreateResponse = false;
    // Admin recovery rejects another booking's session and accepts the original.
    assert.equal((await request(`/payments/${uncertain.id}/refresh`,{session_id:other.provider_session_id},receiptToken,login.token)).status,502);
    assert.equal((await request(`/payments/${uncertain.id}/refresh`,{session_id:originalSessionId},receiptToken,login.token)).status,200);
    assert.equal((await store.find(uncertain.id)).provider_session_id,originalSessionId);

    await store.seed('SZ-WEBHOOK-RECOVERY');
    gateway.loseCreateResponse = true;
    await assert.rejects(service.start('SZ-WEBHOOK-RECOVERY',receiptToken,'gcash'));
    const recovery = (await store.forBooking('SZ-WEBHOOK-RECOVERY'))[0];
    const cs = `cs_Test${gateway.creates}`;
    gateway.pay(cs);
    assert.equal((await sendEvent(event({...recovery,provider_session_id:cs},'evt_Recovery'))).status,200);
    assert.equal((await store.find(recovery.id)).status,'paid');
    gateway.loseCreateResponse = false;

    for (const [id,sport,duration] of [['SZ-NO-RATE','General Inquiry',1],['SZ-DURATION','General Inquiry',-1],['SZ-FRACTION','Basketball',1.1]] as const) {
      await store.seed(id,'confirmed',sport,duration);
      await assert.rejects(service.start(id,receiptToken,'cash'));
    }
    // Table grants, RLS and privileged RPC restrictions prevent browser DB writes.
    await store.pg.exec('set role anon');
    await assert.rejects(store.pg.query('select * from payments'));
    await assert.rejects(store.pg.query("select reserve_booking_payment('SZ-UNPAID','cash',false)"));
    await store.pg.exec('reset role');
    await store.pg.exec('set role authenticated');
    await assert.rejects(store.pg.query("update payments set status='paid'"));
    await store.pg.exec('reset role');
  } finally {
    await new Promise<void>(resolve => server.close(()=>resolve()));
    await store.pg.close();
    for (const key of keys) old[key] === undefined ? delete process.env[key] : process.env[key] = old[key];
  }
});

test('webhook signature validates exact bytes, timestamp and mode', () => {
  const now = Date.now(), t = String(Math.floor(now/1000)), raw = Buffer.from('{"data": {"id":"evt_Test"}}');
  const digest = createHmac('sha256','secret').update(t+'.').update(raw).digest('hex');
  assert.equal(verifyWebhook(raw,`t=${t},te=${digest},li=`,'secret',false,now),true);
  assert.equal(verifyWebhook(raw,`t=${t},te=${digest},li=`,'secret',true,now),false);
  assert.equal(verifyWebhook(raw,`t=${t},te=${digest},li=`,'secret',false,now+301000),false);
  assert.equal(verifyWebhook(Buffer.from('{"data":{"id":"evt_Test"}}'),`t=${t},te=${digest}`,'secret',false,now),false);
  assert.equal(verifyWebhook(raw,`t=${t},te=${digest},te=${digest}`,'secret',false,now),false);
  assert.equal(verifyWebhook(raw,`t=${t},te=a`,'secret',false,now),false);
});

test('gateway adapter uses server credentials, fixed PHP totals, metadata and idempotency', async () => {
  const configKeys = ['PAYMENTS_ENABLED','PAYMONGO_MODE','PAYMONGO_SECRET_KEY','PAYMONGO_WEBHOOK_SECRET','PAYMENT_APP_URL','PAYMENTS_ALLOW_LIVE'];
  const old = Object.fromEntries(configKeys.map(k=>[k,process.env[k]]));
  Object.assign(process.env,{PAYMENTS_ENABLED:'true',PAYMONGO_MODE:'test',PAYMONGO_SECRET_KEY:'sk_test_contract',PAYMONGO_WEBHOOK_SECRET:'secret',PAYMENT_APP_URL:'https://test.example',PAYMENTS_ALLOW_LIVE:'false'});
  let calls: any[] = [];
  const gateway = new PayMongo((async (url: any, init: any) => {
    calls.push({url,init});
    return new Response(JSON.stringify({data:{id:'cs_Test',attributes:{}}}),{status:200});
  }) as typeof fetch);
  try {
    const p = {id:'11111111-1111-4111-8111-111111111111',booking_id:'SZ-MXD8BHN9-464',method:'maya',amount:52500,description:'Basketball 1.5 hours',livemode:false} as any;
    await gateway.create(p);
    const body = JSON.parse(calls[0].init.body).data.attributes;
    assert.equal(calls[0].url,'https://api.paymongo.com/v2/checkout_sessions');
    assert.equal(calls[0].init.headers.Authorization,`Basic ${Buffer.from('sk_test_contract:').toString('base64')}`);
    assert.equal(calls[0].init.headers['Idempotency-Key'],`sportszone-checkout-${p.id}`);
    assert.deepEqual(body.payment_method_types,['paymaya']);
    assert.deepEqual(body.line_items,[{name:p.description,amount:52500,currency:'PHP',quantity:1}]);
    assert.equal(body.metadata.booking_id,'SZ-MXD8BHN9-464');
    assert.equal(body.pass_on_fees,false);
    assert.equal(body.success_url,'https://test.example/checkout.html?booking=SZ-MXD8BHN9-464');
    assert.equal(body.success_url.includes(receiptToken),false);
    const fixture = new GatewayFixture();
    const session = await fixture.create(p);
    fixture.pay(session.id);
    const paid = await fixture.session(session.id);
    assert.equal(inspectSession(p,paid).status,'paid');
    for (const mutate of [
      (s:any)=>s.attributes.livemode=true,
      (s:any)=>s.attributes.reference_number='other',
      (s:any)=>s.attributes.metadata.booking_id='other',
      (s:any)=>s.attributes.line_items[0].amount=1,
      (s:any)=>s.attributes.payments[0].attributes.amount=1,
      (s:any)=>s.attributes.payments[0].attributes.currency='USD',
      (s:any)=>s.attributes.payments[0].attributes.source.type='card',
    ]) {
      const altered=structuredClone(paid); mutate(altered); assert.throws(()=>inspectSession(p,altered));
    }
    process.env.PAYMONGO_MODE='live';
    process.env.PAYMONGO_SECRET_KEY='sk_live_contract';
    assert.throws(requireGateway,'Live payments require an explicit opt-in');
  } finally { for(const k of configKeys) old[k]===undefined ? delete process.env[k] : process.env[k]=old[k]; }
});

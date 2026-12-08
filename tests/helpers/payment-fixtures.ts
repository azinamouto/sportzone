// Test-only adapters. Production always uses Supabase and the real PayMongo API.
import { PGlite } from '@electric-sql/pglite';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { PaymentStore } from '../../server/payments/store.ts';
import { PayMongo } from '../../server/payments/paymongo.ts';
import { PaymentError, type Payment, type CheckoutMethod } from '../../server/payments/types.ts';

export const receiptToken = 'a'.repeat(64);
let seededDay = 0;
export class SqlTestStore extends PaymentStore {
  pg = new PGlite();
  async init() {
    await this.pg.exec('create role anon; create role authenticated; create role service_role;');
    await this.pg.exec("create schema auth; create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz); create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;");
    await this.pg.exec(await readFile(new URL('../../supabase-schema.sql', import.meta.url), 'utf8'));
    await this.pg.exec(await readFile(new URL('../../migrations/20261018_checkout.sql', import.meta.url), 'utf8'));
    await this.pg.exec(await readFile(new URL('../../migrations/20261208_admin_booking_updates.sql', import.meta.url), 'utf8'));
    await this.pg.exec(await readFile(new URL('../../migrations/20261209_enquirer_receipts.sql', import.meta.url), 'utf8'));
    await this.pg.exec(await readFile(new URL('../../migrations/20261210_customer_accounts_rls.sql', import.meta.url), 'utf8'));
  }
  async one(sql: string, args: any[] = []) {
    const r = await this.pg.query<any>(sql, args);
    return r.rows[0]?.data ?? null;
  }
  async rpc(sql: string, args: any[]) {
    try { return await this.one(sql, args); }
    catch (error: any) { throw new PaymentError(409, error.message); }
  }
  async seed(id = 'SZ-TEST', status = 'confirmed', sport = 'Basketball', duration = 1.5) {
    const date = `2026-11-${String(++seededDay).padStart(2, '0')}`;
    await this.pg.query(`insert into booking_requests(id,name,phone,email,sport,duration,status,tracking_token_hash,date,time)
      values($1,'Test Customer','09171234567','test@example.invalid',$2,$3,$4,$5,$6,'18:00')`,
    [id,sport,duration,status,createHash('sha256').update(receiptToken).digest('hex'),date]);
    return this.booking(id);
  }
  booking(id: string) { return this.one('select to_jsonb(b) as data from booking_requests b where id=$1', [id]); }
  async rate(sport: string) { return (await this.pg.query<any>('select hourly_amount from booking_rates where sport=$1', [sport])).rows[0]?.hourly_amount ?? null; }
  async forBooking(id: string) { return (await this.pg.query<Payment>('select * from payments where booking_id=$1 order by created_at desc', [id])).rows; }
  find(id: string) { return this.one('select to_jsonb(p) as data from payments p where id=$1', [id]); }
  byProvider(id: string) { return this.one('select to_jsonb(p) as data from payments p where provider_payment_id=$1', [id]); }
  reserve(booking: string, method: CheckoutMethod, live: boolean, expected: number | null = null) {
    return this.rpc('select reserve_booking_payment($1,$2,$3,$4) as data', [booking,method,live,expected]);
  }
  apply(id: string, p: any, event: string | null = null, kind = 'reconcile') {
    return this.rpc('select to_jsonb(apply_payment_verification($1,$2,$3,$4,$5,$6,$7,$8)) as data',
      [id,p.status,p.sessionId,p.providerPayment,p.checkoutUrl,p.refunded,event,kind]);
  }
  cash(id: string, action: 'confirm' | 'cancel', admin: string | null = null) {
    return this.rpc('select to_jsonb(change_cash_payment($1,$2,$3)) as data', [id,action,admin]);
  }
  async hasEvent(id: string) { return !!await this.one('select to_jsonb(e) as data from payment_events e where event_id=$1', [id]); }
  async list(status: string, page: number) {
    const payments = (await this.pg.query<any>(`select p.*,to_jsonb(b)-'tracking_token_hash'-'admin_notes'-'message' as booking
      from payments p join booking_requests b on b.id=p.booking_id where ($1='all' or p.status=$1) order by p.created_at desc limit 50 offset $2`, [status,(page-1)*50])).rows;
    const count = Number((await this.pg.query<any>("select count(*) from payments where ($1='all' or status=$1)", [status])).rows[0].count);
    return { payments,count,page };
  }
  unpaid(page: number) { return this.one('select unpaid_booking_payments($1) as data', [(page-1)*50]); }
}

export class GatewayFixture extends PayMongo {
  sessions = new Map<string, any>();
  creates = 0;
  expires = 0;
  loseCreateResponse = false;
  denyExpiry = false;
  async create(p: Payment) {
    this.creates++;
    const session = { id: `cs_Test${this.creates}`, type: 'checkout_session', attributes: {
      reference_number: p.id, metadata: { payment_id:p.id, booking_id:p.booking_id }, livemode:p.livemode,
      line_items: [{ amount:p.amount, currency:'PHP', quantity:1 }],
      payment_method_types: [p.method === 'maya' ? 'paymaya' : p.method],
      status:'active', payments:[], checkout_url:`https://checkout.paymongo.com/test${this.creates}`,
      payment_intent: null,
    } };
    this.sessions.set(session.id,session);
    if (this.loseCreateResponse) throw new PaymentError(503, 'Test timeout after provider creation');
    return structuredClone(session);
  }
  async session(id: string) {
    const session = this.sessions.get(id);
    if (!session) throw new PaymentError(503, 'Test session unavailable');
    return structuredClone(session);
  }
  async payment(id: string) {
    for (const session of this.sessions.values()) {
      const payment = session.attributes.payments.find((p: any) => p.id === id);
      if (payment) return structuredClone(payment);
    }
    throw new PaymentError(503, 'Test payment unavailable');
  }
  async expire(id: string) {
    this.expires++;
    const s = this.sessions.get(id);
    if (this.denyExpiry || s.attributes.payments.some((p: any) => p.attributes.status === 'paid')) throw new PaymentError(503, 'Test ongoing payment');
    s.attributes.status = 'expired';
    s.attributes.payment_intent = null;
    return structuredClone(s);
  }
  fail(id: string) {
    const s = this.sessions.get(id);
    s.attributes.payment_intent = { id:'pi_Test', attributes: { amount:s.attributes.line_items[0].amount,currency:'PHP',livemode:false,
      status:'awaiting_payment_method',last_payment_error:{ code:'card_declined' } } };
  }
  pay(id: string) {
    const s = this.sessions.get(id);
    s.attributes.payment_intent = { id:'pi_Test', attributes: { amount:s.attributes.line_items[0].amount,currency:'PHP',livemode:false,status:'succeeded' } };
    s.attributes.payments = [{ id:`pay_${id.slice(3)}`,type:'payment',attributes: { amount:s.attributes.line_items[0].amount,currency:'PHP',livemode:false,
      status:'paid',source:{type:s.attributes.payment_method_types[0]},refunds:[] } }];
  }
  refund(id: string, amount: number) {
    const p = this.sessions.get(id).attributes.payments[0];
    p.attributes.refunds.push({ id:`ref_Test${p.attributes.refunds.length}`,attributes:{payment_id:p.id,amount,currency:'PHP',status:'succeeded'} });
  }
}

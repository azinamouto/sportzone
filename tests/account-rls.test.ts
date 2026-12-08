import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SqlTestStore } from './helpers/payment-fixtures.ts';

test('verified accounts can read only their own inquiries and receipts', { timeout: 30000 }, async () => {
  const store = new SqlTestStore();
  await store.init();
  const userA = '00000000-0000-4000-8000-000000000001';
  const userB = '00000000-0000-4000-8000-000000000002';
  const inquiryA = 'SZ-ACCOUNT-A';
  const inquiryB = 'SZ-ACCOUNT-B';
  try {
    await store.pg.query('insert into auth.users(id,email,email_confirmed_at) values($1,$2,now())', [userA, 'account-a@example.invalid']);
    await store.pg.query(`insert into booking_requests(id,name,phone,email,sport,status,admin_notes,tracking_token_hash,user_id)
      values($1,'A Customer','09171111111','account-a@example.invalid','General Inquiry','pending','private A notes',$2,$3)`,
    [inquiryA, 'a'.repeat(64), userA]);

    // Legacy inquiry is attached only after its email owner completes verification.
    await store.pg.query(`insert into booking_requests(id,name,phone,email,sport,status,admin_notes,tracking_token_hash)
      values($1,'B Customer','09172222222','account-b@example.invalid','General Inquiry','pending','private B notes',$2)`,
    [inquiryB, 'b'.repeat(64)]);
    await store.pg.query('insert into auth.users(id,email,email_confirmed_at) values($1,$2,null)', [userB, 'account-b@example.invalid']);
    assert.equal((await store.pg.query<{ user_id: string | null }>('select user_id from booking_requests where id=$1', [inquiryB])).rows[0].user_id, null);
    await store.pg.query('update auth.users set email_confirmed_at=now() where id=$1', [userB]);
    assert.equal((await store.pg.query<{ user_id: string | null }>('select user_id from booking_requests where id=$1', [inquiryB])).rows[0].user_id, userB);

    await store.pg.query(`insert into booking_notification_receipts(
      id,booking_id,recipient_name,recipient_phone,recipient_email,updated_status,body,sms_status,email_status
    ) values
      ('10000000-0000-4000-8000-000000000001',$1,'A Customer','09171111111','account-a@example.invalid','pending','A receipt','sent','sent'),
      ('10000000-0000-4000-8000-000000000002',$2,'B Customer','09172222222','account-b@example.invalid','pending','B receipt','sent','sent')`, [inquiryA, inquiryB]);

    await store.pg.exec('set role authenticated');
    await store.pg.query("select set_config('request.jwt.claim.sub',$1,false)", [userA]);
    const visibleA = await store.pg.query<{ id: string }>('select id from booking_requests where id=$1', [inquiryA]);
    const hiddenB = await store.pg.query<{ id: string }>('select id from booking_requests where id=$1', [inquiryB]);
    assert.deepEqual(visibleA.rows.map(row => row.id), [inquiryA]);
    assert.deepEqual(hiddenB.rows, [], 'A direct inquiry ID must not reveal another account\'s record');
    const visibleReceiptA = await store.pg.query<{ booking_id: string; body: string }>('select booking_id,body from booking_notification_receipts where booking_id=$1', [inquiryA]);
    const hiddenReceiptB = await store.pg.query<{ booking_id: string }>('select booking_id from booking_notification_receipts where booking_id=$1', [inquiryB]);
    assert.equal(visibleReceiptA.rows.length, 1);
    assert.deepEqual(hiddenReceiptB.rows, [], 'A direct receipt lookup must not reveal another account\'s receipt');
    await assert.rejects(store.pg.query('select admin_notes from booking_requests where id=$1', [inquiryA]), /permission denied/i);
    await assert.rejects(store.pg.query('select tracking_token_hash from booking_requests where id=$1', [inquiryA]), /permission denied/i);
    await assert.rejects(store.pg.query('select recipient_phone from booking_notification_receipts where booking_id=$1', [inquiryA]), /permission denied/i);
    await assert.rejects(store.pg.query("update booking_requests set status='completed' where id=$1", [inquiryA]), /permission denied/i);
    await store.pg.exec('reset role; set role authenticated');
    await store.pg.query("select set_config('request.jwt.claim.sub',$1,false)", [userB]);
    assert.deepEqual((await store.pg.query<{ id: string }>('select id from booking_requests where id=$1', [inquiryA])).rows, []);
    assert.deepEqual((await store.pg.query<{ id: string }>('select id from booking_requests where id=$1', [inquiryB])).rows.map(row => row.id), [inquiryB]);
    await store.pg.exec('reset role; set role anon');
    await assert.rejects(store.pg.query('select id from booking_requests'), /permission denied/i);
  } finally { await store.pg.close(); }
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import type { BookingRequest } from '../server/types/booking.ts';
import { SqlTestStore } from './helpers/payment-fixtures.ts';

process.env.DOTENV_CONFIG_PATH = '__admin_update_test_no_env__';
process.env.NODE_ENV = 'test';
delete process.env.SUPABASE_URL;
delete process.env.SUPABASE_SERVICE_ROLE_KEY;
delete process.env.SUPABASE_KEY;
delete process.env.SUPABASE_ANON_KEY;
delete process.env.VERCEL;
process.env.ADMIN_EMAIL = 'admin-update@test.invalid';
process.env.ADMIN_PASSWORD = 'admin-update-test-password';
delete process.env.ADMIN_USERS;

const { default: app } = await import('../server/app.ts');
const { BookingRequestModel: Model } = await import('../server/models/BookingRequest.ts');

test('admin updates save status, matching court and notes; errors preserve records and explain conflicts', async () => {
  const originals = { all: Model.all, find: Model.find, update: Model.update, availabilityRange: Model.availabilityRange };
  const token = 'c'.repeat(64);
  const record: BookingRequest = {
    // Matches the generated public reference format seen in the dashboard report.
    id: 'SZ-MXD8BHN9-464', name: 'Admin Test', phone: '09171234567', sport: 'Basketball',
    date: '2099-01-01', time: '18:00', duration: 1, status: 'pending', court_assigned: '', admin_notes: '',
    created_at: new Date().toISOString(), updated_at: '2000-01-01T00:00:00.000Z',
    tracking_token_hash: createHash('sha256').update(token).digest('hex'),
  };
  let updateError: any = null;
  Model.all = async () => [record];
  Model.find = async id => id === record.id ? record : null;
  Model.update = async (id, updates) => {
    if (id !== record.id) return null;
    if (updateError) throw updateError;
    Object.assign(record, updates, { updated_at: new Date().toISOString() });
    return record;
  };
  Model.availabilityRange = async () => [{ sport: 'Basketball', date: record.date!, time: '18:00', duration: 1, status: 'confirmed' }];

  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const base = `http://127.0.0.1:${address.port}/api`;
  const headers = { 'Content-Type': 'application/json' };
  try {
    const login = await fetch(`${base}/auth/login`, { method: 'POST', headers,
      body: JSON.stringify({ email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_PASSWORD }) });
    assert.equal(login.status, 200);
    const credentials = `Bearer ${(await login.json()).token}`;
    const update = (id: string, body: unknown, auth = credentials) => fetch(`${base}/requests/${id}`, {
      method: 'PATCH', headers: { ...headers, Authorization: auth }, body: JSON.stringify(body),
    });

    assert.equal((await update(record.id, { status: 'confirmed' }, '')).status, 401, 'Updates require an administrator session');
    assert.equal((await update('missing-reference', { status: 'confirmed' })).status, 404, 'Unknown IDs return not found');
    assert.equal((await update(record.id, { status: 'confirmed', court_assigned: 'Main Badminton Court' })).status, 422,
      'The backend rejects a court that does not match the sport');

    const before = await (await fetch(`${base}/requests`, { headers: { Authorization: credentials } })).json();
    assert.equal(before.data[0].id, 'SZ-MXD8BHN9-464', 'The dashboard list exposes the reference used by PATCH');

    const confirmed = await update(record.id, { status: 'confirmed', court_assigned: 'Main Basketball Court', admin_notes: 'Approved by admin.' });
    assert.equal(confirmed.status, 200);
    assert.equal(record.status, 'confirmed');
    assert.equal(record.court_assigned, 'Main Basketball Court');
    assert.equal(record.admin_notes, 'Approved by admin.');
    assert.notEqual(record.updated_at, '2000-01-01T00:00:00.000Z');
    const refreshed = await (await fetch(`${base}/requests`, { headers: { Authorization: credentials } })).json();
    assert.equal(refreshed.data[0].status, 'confirmed', 'A dashboard refresh reads the persisted update');
    assert.equal((await update('SZ-MISSING-999', { status: 'confirmed' })).status, 404,
      'A genuinely missing reference remains a not-found response');
    const customerReceipt = await fetch(`${base}/requests/${record.id}/receipt`, { headers: { 'X-Receipt-Token': token } });
    assert.equal((await customerReceipt.json()).data.status, 'confirmed');

    assert.equal((await update(record.id, { status: 'rejected', decline_reason: 'The court is under repair.' })).status, 200);
    const declinedReceipt = await (await fetch(`${base}/requests/${record.id}/receipt`, { headers: { 'X-Receipt-Token': token } })).json();
    assert.equal(declinedReceipt.data.decline_reason, 'The court is under repair.');
    assert.equal((await update(record.id, { status: 'completed' })).status, 200);
    assert.equal((await update(record.id, { status: 'cancelled', decline_reason: 'Cancelled by venue.' })).status, 200);
    assert.equal(record.status, 'cancelled');

    updateError = { code: 'P0001', message: 'Court is already reserved for this time.' };
    const conflict = await update(record.id, { status: 'confirmed' });
    assert.equal(conflict.status, 409);
    const conflictBody = await conflict.json();
    assert.match(conflictBody.message, /already reserved/i);
    assert.deepEqual(conflictBody.next_available, { date: '2099-01-01', time: '19:00', duration: 1 });
    assert.equal(record.status, 'cancelled', 'A rejected conflicting update leaves the booking unchanged');
    updateError = { code: '42703', message: 'column decline_reason does not exist' };
    const schemaError = await update(record.id, { status: 'rejected' });
    assert.equal(schemaError.status, 503);
    assert.match((await schemaError.json()).message, /latest SportZone migration/i);
    assert.equal(record.status, 'cancelled', 'A schema-rejected update leaves the booking unchanged');
  } finally {
    Object.assign(Model, originals);
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});

test('Postgres schedule trigger rejects overlapping admin approval without changing the test booking', { timeout: 30000 }, async () => {
  const store = new SqlTestStore();
  await store.init();
  try {
    const existing = await store.seed('SZ-ADMIN-EXISTING', 'confirmed');
    await store.pg.query(`insert into booking_requests(id,name,phone,sport,date,time,duration,status)
      values('SZ-ADMIN-PENDING','Test Customer','09171234567','Basketball',$1,'18:00',1,'pending')`, [existing.date]);

    let databaseError: any;
    try {
      await store.pg.query("update booking_requests set status='confirmed', court_assigned='Main Basketball Court' where id='SZ-ADMIN-PENDING'");
    } catch (error) { databaseError = error; }
    assert.match(databaseError?.message || '', /Court is already reserved/i);
    assert.equal((await store.booking('SZ-ADMIN-PENDING')).status, 'pending', 'The rejected database update is atomic');

    await store.pg.query("update booking_requests set status='confirmed', court_assigned='Main Basketball Court', time='20:00' where id='SZ-ADMIN-PENDING'");
    const refreshed = await store.booking('SZ-ADMIN-PENDING');
    assert.equal(refreshed.status, 'confirmed');
    assert.equal(refreshed.court_assigned, 'Main Basketball Court');
    assert.equal(refreshed.time, '20:00');
  } finally { await store.pg.close(); }
});

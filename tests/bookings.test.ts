import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';

process.env.DOTENV_CONFIG_PATH = '__booking_test_no_env__';
process.env.NODE_ENV = 'test';
for (const key of ['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'SUPABASE_KEY', 'SUPABASE_ANON_KEY', 'VERCEL']) delete process.env[key];

const { default: app } = await import('../server/app.ts');
const { BookingRequestModel: Model } = await import('../server/models/BookingRequest.ts');
const { SqlTestStore, receiptToken } = await import('./helpers/payment-fixtures.ts');

test('court booking validation, conflicts, receipts, cancellation and failures', async () => {
  const originals = {
    create: Model.create, createCourtBooking: Model.createCourtBooking, availability: Model.availability,
    availabilityRange: Model.availabilityRange, find: Model.find, update: Model.update,
  };
  const records = new Map<string, any>();
  let sequence = 0;
  Model.createCourtBooking = async dto => {
    if (dto.date === '2099-01-01') return { conflict: true };
    const record = { ...dto, id: `SZ-BOOKING-${++sequence}`, duration: Number(dto.duration), status: 'confirmed' as const,
      created_at: new Date().toISOString(), updated_at: new Date().toISOString() };
    records.set(record.id, record);
    return { booking: record };
  };
  Model.create = async dto => {
    const record = { ...dto, id: `SZ-INQUIRY-${++sequence}`, duration: Number(dto.duration || 1), status: 'pending' as const,
      created_at: new Date().toISOString(), updated_at: new Date().toISOString() };
    records.set(record.id, record);
    return record;
  };
  Model.availability = async date => [...records.values()].filter(r => r.date === date && r.time && ['confirmed', 'completed'].includes(r.status));
  Model.availabilityRange = async () => [{ sport: 'Basketball', date: '2099-01-01', time: '18:00', duration: 0.5, status: 'confirmed' }];
  Model.find = async id => records.get(id) || null;
  Model.update = async (id, updates) => {
    const record = records.get(id);
    if (!record) return null;
    Object.assign(record, updates);
    return record;
  };

  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const base = `http://127.0.0.1:${address.port}/api`;
  const post = (overrides: Record<string, unknown> = {}) => fetch(`${base}/requests`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Test Customer', phone: '09171234567', sport: 'Basketball',
      date: '2099-01-02', time: '18:00', duration: 3, ...overrides }),
  });
  try {
    assert.equal((await post({ duration: 3.5 })).status, 422, 'The API enforces the three-hour maximum');
    assert.equal((await post({ time: '05:30' })).status, 422, 'Weekday bookings must start during opening hours');
    assert.equal((await post({ time: '19:30', duration: 3 })).status, 422, 'Bookings must end by closing time');

    const bookedResponse = await post();
    assert.equal(bookedResponse.status, 201);
    const booked = await bookedResponse.json();
    assert.equal(booked.data.status, 'confirmed', 'Available court bookings are approved immediately');
    assert.match(booked.tracking_token, /^[a-f0-9]{64}$/);
    assert.equal(records.get(booked.data.id).tracking_token_hash, createHash('sha256').update(booked.tracking_token).digest('hex'));

    const conflict = await post({ date: '2099-01-01', duration: 1 });
    assert.equal(conflict.status, 409, 'An overlap is rejected');
    assert.deepEqual((await conflict.json()).next_available, { date: '2099-01-01', time: '18:30', duration: 1 });

    const general = await post({ sport: 'General Inquiry', date: '', time: '', duration: '' });
    assert.equal(general.status, 201);
    assert.equal((await general.json()).data.status, 'pending', 'General inquiries do not reserve courts');

    const cancelUrl = `${base}/requests/${booked.data.id}/cancel`;
    assert.equal((await fetch(cancelUrl, { method: 'POST', headers: { 'X-Receipt-Token': '0'.repeat(64) } })).status, 404);
    const cancelled = await fetch(cancelUrl, { method: 'POST', headers: { 'X-Receipt-Token': booked.tracking_token } });
    assert.equal(cancelled.status, 200);
    assert.equal((await cancelled.json()).data.status, 'cancelled');
    assert.equal(records.get(booked.data.id).decline_reason, 'Cancelled by customer.');
    assert.deepEqual((await (await fetch(`${base}/availability?date=2099-01-01`)).json()).bookings, [], 'Cancellation releases the court');
    assert.equal((await fetch(cancelUrl, { method: 'POST', headers: { 'X-Receipt-Token': booked.tracking_token } })).status, 409);

    Model.create = async () => { throw new Error('Storage offline'); };
    const failed = await post({ sport: 'General Inquiry', date: '', time: '' });
    assert.equal(failed.status, 500);
    assert.equal((await failed.json()).tracking_token, undefined, 'A storage failure must not look successful');
  } finally {
    Object.assign(Model, originals);
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});

test('the database serializes overlapping simultaneous bookings and frees cancelled slots', { timeout: 30000 }, async () => {
  const store = new SqlTestStore();
  await store.init();
  const create = (id: string, time = '18:00', duration = 1) => store.pg.query<any>(
    'select public.create_court_booking($1::jsonb) as result', [JSON.stringify({
      id, name: 'Test Customer', phone: '09171234567', email: 'test@example.invalid', sport: 'Basketball',
      date: '2099-01-01', time, duration, status: 'confirmed', admin_notes: '', decline_reason: '', court_assigned: 'Main Basketball Court',
      estimated_price: 350, tracking_token_hash: createHash('sha256').update(receiptToken).digest('hex'),
      created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
    })]);
  try {
    const results = await Promise.all([create('SZ-RACE-A'), create('SZ-RACE-B')]);
    const outcomes = results.map(result => result.rows[0].result);
    assert.equal(outcomes.filter(result => result.success).length, 1);
    assert.equal(outcomes.filter(result => !result.success).length, 1);
    const winner = outcomes.find(result => result.success).booking.id;
    await store.pg.query("update booking_requests set status='cancelled', decline_reason='Cancelled by customer.' where id=$1", [winner]);
    assert.equal((await create('SZ-RACE-C')).rows[0].result.success, true, 'A released slot can be booked again');
    await store.pg.exec('set role anon');
    await assert.rejects(store.pg.query("update booking_requests set status='completed' where id='SZ-RACE-C'"), 'Browser roles cannot update bookings directly');
    await store.pg.exec('reset role');
    await assert.rejects(create('SZ-TOO-LONG', '18:00', 3.5), /no more than 3 hours/i);
  } finally {
    await store.pg.close();
  }
});

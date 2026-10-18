import { createHash, timingSafeEqual } from 'node:crypto';
import { PaymentStore } from './store.ts';
import { PayMongo, inspectSession, paymentConfig, requireGateway } from './paymongo.ts';
import { PaymentError, type CheckoutMethod, type Payment } from './types.ts';

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
export class PaymentService {
  constructor(public store = new PaymentStore(), public gateway = new PayMongo()) {}
  async authorize(bookingId: string, token: string) {
    if (!/^[a-f0-9]{64}$/.test(token) || token.length !== 64 || !bookingId || bookingId.length > 100) {
      throw new PaymentError(404, 'Open checkout from your private inquiry receipt.');
    }
    const booking = await this.store.booking(bookingId);
    const hash = createHash('sha256').update(token).digest();
    const stored = Buffer.from(booking?.tracking_token_hash || '', 'hex');
    if (!booking || stored.length !== hash.length || !timingSafeEqual(stored, hash)) {
      throw new PaymentError(404, 'Open checkout from your private inquiry receipt.');
    }
    return booking;
  }
  async summary(bookingId: string, token: string) {
    const b = await this.authorize(bookingId, token);
    const [rate, payments] = await Promise.all([this.store.rate(b.sport), this.store.forBooking(b.id)]);
    const amount = rate && [1, 1.5, 2, 3].includes(Number(b.duration)) ? rate * Number(b.duration) : null;
    const active = payments.find(p => p.status !== 'cancelled');
    let online = false;
    try { requireGateway(); online = true; } catch { /* Cash remains independently available. */ }
    return {
      booking: { id: b.id, name: b.name, phone: b.phone, email: b.email, sport: b.sport,
        date: b.date, time: b.time, duration: b.duration, status: b.status, court: b.court_assigned },
      amount: active?.amount ?? amount, currency: 'PHP', eligible: b.status === 'confirmed' && amount !== null,
      methods: [...(online ? paymentConfig().methods : []), 'cash'],
      test_mode: !paymentConfig().live, payments: payments.map(publicPayment),
    };
  }
  async start(bookingId: string, token: string, method: unknown, expected: unknown = null) {
    const booking = await this.authorize(bookingId, token);
    if (!['cash', 'gcash', 'maya', 'card'].includes(method as string)) throw new PaymentError(422, 'Choose a payment method.');
    if (expected !== null && (!Number.isSafeInteger(expected) || Number(expected) <= 0 || Number(expected) > 2147483647)) {
      throw new PaymentError(422, 'Refresh and review the booking total before paying.');
    }
    const config = paymentConfig();
    if (method !== 'cash') {
      requireGateway();
      if (!config.methods.includes(method as string)) throw new PaymentError(422, 'This payment method is not available.');
    }
    const { payment, created } = await this.store.reserve(booking.id, method as CheckoutMethod, config.live, expected as number | null);
    if (payment.livemode !== config.live) throw new PaymentError(409, 'This transaction belongs to a different payment environment.');
    if (payment.method !== method && !['paid', 'refunded'].includes(payment.status)) {
      throw new PaymentError(409, 'Cancel the existing payment before choosing another method.');
    }
    if (!created || payment.method === 'cash') return publicPayment(payment);
    // Exactly one reservation winner calls the provider. If the process dies or
    // times out, never create another session blindly. Signed events or admin
    // reconciliation recover the original session by its reference number.
    const session = await this.gateway.create(payment);
    return publicPayment(await this.reconcile(payment, session));
  }
  async reconcile(payment: Payment, session?: any, event: string | null = null, kind = 'reconcile') {
    if (payment.method === 'cash') return payment;
    if (payment.livemode !== paymentConfig().live) throw new PaymentError(409, 'This transaction belongs to a different payment environment.');
    if (!session && !payment.provider_session_id) throw new PaymentError(409, 'Checkout is being verified. Contact the venue if this continues; do not submit another payment.');
    session ||= await this.gateway.session(payment.provider_session_id!);
    const first = inspectSession(payment, session);
    // Retrieve the payment itself to obtain current refunds as well as the
    // session's current payment status. This also repairs missed webhooks.
    const paid = first.providerPayment ? await this.gateway.payment(first.providerPayment) : undefined;
    const proof = inspectSession(payment, session, paid);
    return this.store.apply(payment.id, proof, event, kind);
  }
  async owned(bookingId: string, token: string, id: string) {
    await this.authorize(bookingId, token);
    if (!UUID.test(id)) throw new PaymentError(404, 'Payment not found.');
    const payment = await this.store.find(id);
    if (!payment || payment.booking_id !== bookingId) throw new PaymentError(404, 'Payment not found.');
    return payment;
  }
  async cancel(payment: Payment) {
    if (payment.livemode !== paymentConfig().live) throw new PaymentError(409, 'This transaction belongs to a different payment environment.');
    if (['paid', 'refunded', 'cancelled'].includes(payment.status)) return payment;
    if (payment.method === 'cash') return this.store.cash(payment.id, 'cancel');
    const current = await this.reconcile(payment);
    if (['paid', 'refunded', 'cancelled'].includes(current.status)) return current;
    try { await this.gateway.expire(current.provider_session_id!); }
    catch {
      const checked = await this.reconcile(current);
      if (['paid', 'refunded', 'cancelled'].includes(checked.status)) return checked;
      throw new PaymentError(409, 'The provider has not cancelled this payment. Refresh its status before trying again.');
    }
    // A back/return navigation never cancels a payment. Only verified expiry does.
    const checked = await this.reconcile(current);
    if (!['cancelled', 'paid', 'refunded'].includes(checked.status)) throw new PaymentError(409, 'Cancellation is still being verified.');
    return checked;
  }
  async webhook(event: any) {
    if (!/^evt_[a-zA-Z0-9]+$/.test(event?.id || '') || !event.attributes) throw new PaymentError(400, 'Invalid event.');
    const a = event.attributes;
    if (a.livemode !== paymentConfig().live) throw new PaymentError(400, 'Wrong payment environment.');
    if (await this.store.hasEvent(event.id)) return;
    const resource = a.data;
    if (a.type === 'checkout_session.payment.paid') {
      const reference = resource?.attributes?.reference_number;
      if (!UUID.test(reference || '')) return; // Another application on this merchant account.
      const payment = await this.store.find(reference);
      if (!payment) return;
      const session = await this.gateway.session(resource.id);
      await this.reconcile(payment, session, event.id, a.type);
    } else if (['payment.refunded', 'payment.refund.updated', 'payment.paid', 'payment.failed'].includes(a.type)) {
      const providerId = resource?.type === 'refund' ? resource.attributes?.payment_id : resource?.id;
      if (!/^pay_[a-zA-Z0-9]+$/.test(providerId || '')) throw new PaymentError(400, 'Invalid payment event.');
      const payment = await this.store.byProvider(providerId);
      if (payment) await this.reconcile(payment, undefined, event.id, a.type);
      // Refunds can arrive before the checkout-paid event; request redelivery.
      else if (a.type.startsWith('payment.refund')) throw new PaymentError(503, 'Payment event is awaiting reconciliation.');
      // Failed attempts are reflected by the next session reconciliation. A
      // failed payment resource is not the successful payment ID for a booking.
    }
  }
}

export function publicPayment(p: Payment) {
  const { id, booking_id, method, status, amount, currency, refunded_amount, created_at, updated_at, paid_at,
    provider_payment_id, provider_session_id, livemode } = p;
  return { id, booking_id, method, status, amount, currency, refunded_amount, created_at, updated_at, paid_at,
    provider_payment_id, provider_session_id, livemode,
    checkout_url: ['pending', 'failed'].includes(status) ? p.checkout_url : null };
}

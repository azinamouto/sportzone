import { createHmac, timingSafeEqual } from 'node:crypto';
import { PaymentError, type Payment, type PaymentStatus } from './types.ts';

export function paymentConfig() {
  const enabled = process.env.PAYMENTS_ENABLED === 'true';
  const live = process.env.PAYMONGO_MODE === 'live';
  const key = process.env.PAYMONGO_SECRET_KEY || '';
  const webhookSecret = process.env.PAYMONGO_WEBHOOK_SECRET || '';
  const origin = process.env.PAYMENT_APP_URL || '';
  const methods = (process.env.PAYMONGO_METHODS || 'gcash,maya,card').split(',').map(s => s.trim())
    .filter(s => ['gcash', 'maya', 'card'].includes(s));
  return { enabled, live, key, webhookSecret, origin, methods };
}

export function requireGateway() {
  const c = paymentConfig();
  let url: URL;
  try { url = new URL(c.origin); } catch { throw new PaymentError(503, 'Online payments are not configured yet.'); }
  if (!c.enabled || !c.webhookSecret || !c.key.startsWith(c.live ? 'sk_live_' : 'sk_test_')
    || (c.live && process.env.PAYMENTS_ALLOW_LIVE !== 'true')
    || (url.protocol !== 'https:' && !(url.protocol === 'http:' && !c.live && ['localhost', '127.0.0.1'].includes(url.hostname)))
    || url.origin !== c.origin || url.username || url.password) {
    throw new PaymentError(503, 'Online payments are not configured yet.');
  }
  return c;
}

export function verifyWebhook(raw: Buffer, header: string, secret: string, live: boolean, now = Date.now()) {
  const parts = new Map<string, string>();
  for (const part of header.split(',')) {
    const [key, value] = part.trim().split('=');
    if (parts.has(key)) return false;
    parts.set(key, value);
  }
  const timestamp = parts.get('t') || '';
  const signature = parts.get(live ? 'li' : 'te') || '';
  if (!secret || !/^\d{10}$/.test(timestamp) || !/^[a-f0-9]{64}$/.test(signature)
    || Math.abs(now / 1000 - Number(timestamp)) > 300) return false;
  const expected = createHmac('sha256', secret).update(timestamp + '.').update(raw).digest();
  return timingSafeEqual(expected, Buffer.from(signature, 'hex'));
}

export function safeCheckoutUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.hostname === 'checkout.paymongo.com' && !url.username && !url.password && !url.port ? value : null;
  } catch { return null; }
}

export class PayMongo {
  constructor(private request: typeof fetch = fetch) {}
  async call(path: string, method = 'GET', attributes?: object, idempotencyKey?: string) {
    const config = requireGateway();
    let response: Response;
    try {
      response = await this.request(`https://api.paymongo.com${path}`, {
        method, headers: {
          Authorization: `Basic ${Buffer.from(config.key + ':').toString('base64')}`,
          'Content-Type': 'application/json',
          ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
        },
        body: attributes ? JSON.stringify({ data: { attributes } }) : undefined,
        signal: AbortSignal.timeout(12000), redirect: 'error',
      });
    } catch { throw new PaymentError(503, 'Payment provider unavailable. Refresh the payment status before trying again.'); }
    if (!response.ok) throw new PaymentError(503, 'The provider could not complete this request. Refresh the payment status or contact the venue.');
    const json = await response.json();
    if (!json.data?.id || !json.data?.attributes) throw new PaymentError(503, 'Invalid response from the payment provider.');
    return json.data;
  }
  create(payment: Payment) {
    const { origin } = requireGateway();
    const returnUrl = `${origin}/checkout.html?booking=${encodeURIComponent(payment.booking_id)}`;
    return this.call('/v2/checkout_sessions', 'POST', {
      reference_number: payment.id, metadata: { payment_id: payment.id, booking_id: payment.booking_id },
      line_items: [{ name: payment.description, amount: payment.amount, currency: 'PHP', quantity: 1 }],
      payment_method_types: [payment.method === 'maya' ? 'paymaya' : payment.method],
      success_url: returnUrl, cancel_url: `${returnUrl}&returned=1`,
      description: `Sports Zone booking ${payment.booking_id}`,
      send_email_receipt: true, show_line_items: true, show_description: true, pass_on_fees: false,
    }, `sportszone-checkout-${payment.id}`);
  }
  session(id: string) { return this.call(`/v1/checkout_sessions/${encodeURIComponent(id)}`); }
  payment(id: string) { return this.call(`/v1/payments/${encodeURIComponent(id)}`); }
  expire(id: string) { return this.call(`/v1/checkout_sessions/${encodeURIComponent(id)}/expire`, 'POST', undefined, `expire-${id}`); }
}

// Accept only an authenticated API response. Never use the redirect URL or a
// client-supplied status, amount, payment ID, or webhook payload as payment proof.
export function inspectSession(record: Payment, session: any, paidResource?: any) {
  const a = session?.attributes;
  const mismatch = () => { throw new PaymentError(502, 'Payment verification did not match the booking. Contact the venue.'); };
  if (!/^cs_[a-zA-Z0-9]+$/.test(session?.id || '') || !a || a.livemode !== record.livemode
    || a.reference_number !== record.id || a.metadata?.booking_id !== record.booking_id
    || a.metadata?.payment_id !== record.id
    || (record.provider_session_id && record.provider_session_id !== session.id)) mismatch();
  if (!Array.isArray(a.line_items) || a.line_items.length !== 1
    || a.line_items[0].amount !== record.amount || a.line_items[0].currency !== 'PHP' || a.line_items[0].quantity !== 1) mismatch();
  const intent = a.payment_intent?.attributes;
  if (intent && (intent.amount !== record.amount || intent.currency !== 'PHP' || intent.livemode !== record.livemode)) mismatch();
  const payments = a.payments || [];
  if (!Array.isArray(payments)) mismatch();
  const successful = payments.filter((p: any) => p.attributes?.status === 'paid');
  if (successful.length > 1) mismatch();
  const paid = paidResource || successful[0];
  let status: PaymentStatus = 'pending';
  let refunded = 0;
  let providerPayment: string | null = null;
  if (paid) {
    const p = paid.attributes;
    if (!successful.some((item: any) => item.id === paid.id) || !/^pay_[a-zA-Z0-9]+$/.test(paid.id)
      || p?.status !== 'paid' || p.amount !== record.amount || p.currency !== 'PHP' || p.livemode !== record.livemode
      || p.source?.type !== (record.method === 'maya' ? 'paymaya' : record.method)) mismatch();
    const refunds = p.refunds || [];
    if (!Array.isArray(refunds)) mismatch();
    const seen = new Set();
    for (const refund of refunds) {
      const r = refund.attributes || refund;
      if (r.status !== 'succeeded') continue;
      if (!refund.id || seen.has(refund.id) || !Number.isSafeInteger(r.amount) || r.amount <= 0
        || (r.currency && r.currency !== 'PHP') || (r.payment_id && r.payment_id !== paid.id)) mismatch();
      seen.add(refund.id);
      refunded += r.amount;
    }
    if (refunded > record.amount) mismatch();
    status = refunded === record.amount ? 'refunded' : 'paid';
    providerPayment = paid.id;
  } else if (intent?.status === 'succeeded') {
    // A partially populated API response is not evidence of failure/cancellation.
    throw new PaymentError(503, 'Payment is still being verified. Refresh shortly.');
  } else if (a.status === 'expired') status = 'cancelled';
  else if (intent?.last_payment_error && intent.status === 'awaiting_payment_method') status = 'failed';
  return { status, refunded, providerPayment, sessionId: session.id, checkoutUrl: safeCheckoutUrl(a.checkout_url) };
}

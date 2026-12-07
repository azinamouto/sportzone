const $ = id => document.getElementById(id);
const money = amount => new Intl.NumberFormat('en-PH', { style: 'currency', currency: 'PHP' }).format(amount / 100);
const names = { gcash: 'GCash', maya: 'Maya', card: 'Credit / debit card', cash: 'Pay at venue' };
let bookingId = new URLSearchParams(location.search).get('booking') || '';
let token = '';
let current;
let reviewedAmount;
let busy = false;
let onlineChecks = 0;
const fragment = /^#receipt=([^.]*)\.([a-f0-9]{64})$/.exec(location.hash);
if (fragment) {
  try { bookingId = decodeURIComponent(fragment[1]); token = fragment[2]; } catch { /* Invalid private link. */ }
}
try {
  if (!token) token = sessionStorage.getItem(`checkout:${bookingId}`) || '';
  if (!token) token = JSON.parse(localStorage.getItem('sportszone_receipts') || '[]').find(r => r.id === bookingId)?.token || '';
  if (token) sessionStorage.setItem(`checkout:${bookingId}`, token);
} catch { /* The private link still works while this tab remains open. */ }
if (fragment) history.replaceState(null, '', `${location.pathname}?booking=${encodeURIComponent(bookingId)}${location.hash}`);
if (bookingId && token) $('back-receipt').href = `/#receipt=${encodeURIComponent(bookingId)}.${token}`;

function details(target, rows) {
  target.replaceChildren();
  for (const [label, value] of rows) {
    const dt = document.createElement('dt'); dt.textContent = label;
    const dd = document.createElement('dd'); dd.textContent = value || '—';
    target.append(dt, dd);
  }
}
async function api(path = '', options = {}) {
  const response = await fetch(`/api/requests/${encodeURIComponent(bookingId)}${path}`, {
    ...options, headers: { 'Content-Type': 'application/json', 'X-Receipt-Token': token },
    cache: 'no-store', signal: AbortSignal.timeout(30000),
  });
  const json = await response.json();
  if (!response.ok || !json.success) throw new Error(json.message || 'Unable to load payment status. Please refresh.');
  return json.data;
}
function setBusy(value) {
  busy = value;
  $('checkout-content').setAttribute('aria-busy', String(value));
  document.querySelectorAll('.checkout-payment button').forEach(button => button.disabled = value);
  $('checkout-methods').disabled = value;
}
function render(data) {
  reviewedAmount = data.amount;
  const b = data.booking;
  current = data.payments.find(p => p.status !== 'cancelled') || data.payments[0];
  const active = current && current.status !== 'cancelled';
  $('checkout-content').hidden = false;
  $('checkout-mode').hidden = !data.test_mode;
  $('checkout-service').textContent = b.sport;
  $('checkout-slot').textContent = `${b.date || 'Date to be arranged'} · ${b.time || 'Time to be arranged'} · ${b.duration} hour(s)`;
  $('checkout-total').textContent = data.amount === null ? 'To be quoted' : money(data.amount);
  details($('checkout-details'), [['Reference', b.id], ['Booking status', b.status], ['Court', b.court || 'To be assigned'],
    ['Customer', b.name], ['Contact', b.phone], ['Email', b.email || 'Not provided']]);
  $('checkout-message').textContent = b.status === 'pending'
    ? 'Your inquiry is submitted. Payment opens after the venue confirms your booking.'
    : b.status === 'cancelled' ? 'This booking was cancelled. Contact the venue if you need help.'
    : b.status === 'rejected' ? 'This booking was declined. Contact the venue about any existing payment.'
    : data.amount === null ? 'Contact the venue for a quote for this inquiry.'
    : 'Review your booking and customer details before paying.';
  $('checkout-form').hidden = !!active || !data.eligible;
  for (const input of document.querySelectorAll('[name="method"]')) {
    input.closest('label').hidden = !data.methods.includes(input.value);
    input.disabled = !data.methods.includes(input.value);
    if (input.disabled) input.checked = false;
  }
  $('payment-result').hidden = !current;
  $('checkout-resume').hidden = true;
  $('checkout-cancel').hidden = !active || !['pending','failed'].includes(current.status);
  if (current) {
    const messages = {
      pending: current.method === 'cash' ? ['Pay at venue', 'Your cash payment is pending. The venue will record it when received.']
        : ['Payment pending', current.checkout_url ? 'Complete payment with the provider, then refresh to verify it.' : 'Your checkout is being verified. Contact the venue if this continues.'],
      paid: ['Payment received', 'Your payment has been verified. Keep your inquiry receipt for the booking details.'],
      failed: ['Payment failed', 'The provider reported a failed attempt. Continue payment to try again, or cancel to change the method.'],
      cancelled: ['Payment cancelled', 'No payment was collected by this checkout. You can choose a new payment method.'],
      refunded: ['Payment refunded', 'The provider confirmed a full refund. Your bank or wallet controls when it appears in your account.'],
    };
    const [title, text] = messages[current.status] || ['Checking payment', 'Refresh to check your payment.'];
    $('payment-result-title').textContent = title;
    $('payment-result-text').textContent = text;
    details($('payment-result-details'), [['Method', names[current.method]], ['Amount', money(current.amount)],
      ['Payment reference', current.provider_payment_id || current.id],
      ...(current.refunded_amount > 0 ? [['Refunded', money(current.refunded_amount)]] : [])]);
    if (current.checkout_url && ['pending','failed'].includes(current.status) && b.status === 'confirmed') {
      const url = new URL(current.checkout_url);
      if (url.protocol === 'https:' && url.hostname === 'checkout.paymongo.com') {
        $('checkout-resume').href = current.checkout_url;
        $('checkout-resume').hidden = false;
      }
    }
  }
}
async function load(verify = false) {
  if (busy) return;
  setBusy(true);
  try {
    let data = await api('/checkout');
    const payment = data.payments.find(p => p.status !== 'cancelled') || data.payments[0];
    let verificationError = '';
    if (verify && payment?.method !== 'cash' && payment?.provider_session_id) {
      try { await api(`/payments/${payment.id}/refresh`, { method: 'POST' }); data = await api('/checkout'); }
      catch (error) { verificationError = `${error.message} Showing the last saved status.`; }
    }
    render(data);
    $('checkout-retry').hidden = true;
    $('payment-feedback').textContent = verificationError;
  } catch (error) {
    const message = error.name === 'TimeoutError' ? 'The request timed out. Refresh before trying another payment.' : error.message;
    ($('checkout-content').hidden ? $('checkout-message') : $('payment-feedback')).textContent = message;
    $('checkout-retry').hidden = !$('checkout-content').hidden;
  } finally { setBusy(false); }
}
$('checkout-form').addEventListener('change', () => {
  const cash = new FormData($('checkout-form')).get('method') === 'cash';
  $('checkout-submit').textContent = cash ? 'Choose pay at venue' : 'Proceed to Payment';
  $('checkout-method-note').textContent = cash ? 'Payment remains pending until the venue receives your cash.' : 'Online payments open securely on PayMongo.';
});
$('checkout-form').addEventListener('submit', async event => {
  event.preventDefault();
  if (busy) return;
  const method = new FormData($('checkout-form')).get('method');
  setBusy(true);
  $('payment-feedback').textContent = 'Preparing your payment…';
  try {
    const p = await api('/checkout', { method: 'POST', body: JSON.stringify({ method, expected_amount: reviewedAmount }) });
    if (p.checkout_url && ['pending','failed'].includes(p.status)) {
      const url = new URL(p.checkout_url);
      if (url.protocol !== 'https:' || url.hostname !== 'checkout.paymongo.com') throw new Error('Unable to open the payment provider.');
      location.assign(url.href);
      return;
    }
    render(await api('/checkout'));
    $('payment-feedback').textContent = '';
    $('payment-result').focus();
  } catch (error) {
    $('payment-feedback').textContent = error.message;
    // The request may have succeeded despite a network failure. Recover the
    // reservation instead of inviting the customer to submit a second charge.
    try { render(await api('/checkout')); } catch { /* Retain actionable error. */ }
  } finally { setBusy(false); }
});
$('checkout-refresh').addEventListener('click', () => { onlineChecks = 0; load(true); });
$('checkout-retry').addEventListener('click', () => load(true));
$('checkout-cancel').addEventListener('click', async () => {
  if (busy || !current || !confirm('Cancel this payment? Any online checkout must be cancelled by the provider before you can choose another method.')) return;
  setBusy(true);
  try {
    await api(`/payments/${current.id}/cancel`, { method: 'POST' });
    render(await api('/checkout'));
    $('payment-feedback').textContent = '';
    $('payment-result').focus();
  } catch (error) { $('payment-feedback').textContent = error.message; }
  finally { setBusy(false); }
});
if (!bookingId || !token) $('checkout-message').textContent = 'Open checkout from your private inquiry receipt to review and pay.';
else {
  load(true);
  setInterval(() => {
    if (!document.hidden && !busy && onlineChecks++ < 20 && (!current || ['pending','failed'].includes(current.status))) load(true);
  }, 15000);
}

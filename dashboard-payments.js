const money = value => new Intl.NumberFormat('en-PH', { style: 'currency', currency: 'PHP' }).format(value / 100);
const methods = { cash: 'Cash at venue', card: 'Card', gcash: 'GCash', maya: 'Maya' };
const labels = { pending: 'Pending', paid: 'Paid', failed: 'Failed', cancelled: 'Cancelled', refunded: 'Refunded' };
const element = (tag, text, className) => {
  const el = document.createElement(tag);
  if (text !== undefined) el.textContent = text;
  if (className) el.className = className;
  return el;
};

export function createPaymentManager(container, headers) {
  const section = element('section', undefined, 'payment-admin');
  section.setAttribute('aria-labelledby', 'payments-heading');
  // Static UI only; customer and provider values are inserted with textContent.
  section.innerHTML = `
    <div class="payment-admin-heading">
      <h2 id="payments-heading">Payments & transactions</h2>
      <div class="payment-admin-tools">
        <label for="payment-filter">Status</label>
        <select class="form-input" id="payment-filter">
          <option value="all">All payments</option><option value="pending">Pending</option>
          <option value="paid">Paid</option><option value="failed">Failed</option>
          <option value="cancelled">Cancelled</option><option value="refunded">Refunded</option>
        </select>
        <button type="button" class="btn btn-secondary" id="payments-refresh">Refresh list</button>
      </div>
    </div>
    <p id="payments-feedback" role="status" aria-live="polite"></p>
    <div class="payment-table-scroll" tabindex="0" role="region" aria-label="Transactions">
      <table class="payment-table"><thead><tr><th>Customer / booking</th><th>Method</th><th>Amount</th><th>Status</th><th>References / date</th><th>Actions</th></tr></thead><tbody id="payments-rows"></tbody></table>
    </div>
    <div class="payment-pagination"><button type="button" class="btn btn-secondary" id="payments-prev">Previous</button><span id="payments-page"></span><button type="button" class="btn btn-secondary" id="payments-next">Next</button></div>
    <h3>Unpaid confirmed & completed bookings</h3>
    <div class="payment-table-scroll" tabindex="0" role="region" aria-label="Unpaid bookings">
      <table class="payment-table"><thead><tr><th>Customer</th><th>Booking</th><th>Slot</th><th>Payment</th></tr></thead><tbody id="unpaid-rows"></tbody></table>
    </div>
    <div class="payment-pagination"><button type="button" class="btn btn-secondary" id="unpaid-prev">Previous</button><span id="unpaid-page"></span><button type="button" class="btn btn-secondary" id="unpaid-next">Next</button></div>`;
  container.append(section);
  const $ = id => section.querySelector(`#${id}`);
  let page = 1, unpaidPage = 1, generation = 0, loading = false, queued = false;
  async function api(path, body) {
    const res = await fetch(`/api/payments${path}`, { headers: headers(), method: body ? 'POST' : 'GET',
      body: body ? JSON.stringify(body) : undefined, cache: 'no-store', signal: AbortSignal.timeout(30000) });
    const json = await res.json();
    if (!res.ok || !json.success) throw new Error(json.message || 'Unable to load payments.');
    return json.data;
  }
  function button(label, handler) {
    const b = element('button', label, 'btn btn-secondary'); b.type = 'button'; b.addEventListener('click', handler); return b;
  }
  function appendLine(parent, text) { parent.append(element('small', text)); }
  async function action(payment, kind) {
    let body = {};
    if (kind === 'confirm-cash' && !confirm(`Confirm you received ${money(payment.amount)} in cash from ${payment.booking?.name || 'this customer'}?`)) return;
    if (kind === 'cancel' && !confirm('Cancel this unpaid checkout? The provider must verify cancellation before another payment can start.')) return;
    if (kind === 'refresh' && !payment.provider_session_id && payment.method !== 'cash') {
      const sessionId = prompt(`Find reference ${payment.id} in PayMongo and enter its checkout session ID (cs_…). Do not create another checkout.`);
      if (!sessionId) return;
      body = { session_id: sessionId.trim() };
    }
    const version = generation;
    section.querySelectorAll('button').forEach(b => b.disabled = true);
    $('payments-feedback').textContent = 'Verifying payment…';
    try {
      await api(`/${payment.id}/${kind}`, body);
      if (version !== generation) return;
      await load();
      $('payments-feedback').textContent = 'Payment updated.';
    } catch (error) { if (version === generation) $('payments-feedback').textContent = error.message; }
    finally {
      if (version === generation) {
        section.querySelectorAll('.payment-table button, #payments-refresh').forEach(b => b.disabled = false);
      }
    }
  }
  async function load() {
    if (loading) { queued = true; return; }
    loading = true;
    const version = generation;
    const requestedPage = page, requestedUnpaidPage = unpaidPage, requestedStatus = $('payment-filter').value;
    $('payments-feedback').textContent = 'Loading payments…';
    section.setAttribute('aria-busy', 'true');
    try {
      const [result, unpaid] = await Promise.all([api(`?status=${requestedStatus}&page=${requestedPage}`), api(`/unpaid?page=${requestedUnpaidPage}`)]);
      if (version !== generation) return;
      if (queued) return;
      $('payments-rows').replaceChildren();
      for (const p of result.payments) {
        const row = element('tr');
        const customer = element('td', p.booking?.name || 'Customer');
        appendLine(customer, `${p.booking?.sport || 'Booking'} · ${p.booking_id}`);
        appendLine(customer, `${p.booking?.date || 'Flexible date'} · ${p.booking?.time || 'Flexible time'}`);
        appendLine(customer, `Booking: ${p.booking?.status || 'unknown'}`);
        const method = element('td', methods[p.method]);
        appendLine(method, p.livemode ? 'Live' : 'Test');
        const amount = element('td', money(p.amount), 'money');
        if (p.refunded_amount) appendLine(amount, `${money(p.refunded_amount)} refunded`);
        const status = element('td', labels[p.status]);
        if (p.cash_confirmed_by) appendLine(status, `Received by ${p.cash_confirmed_by}`);
        const reference = element('td', p.provider_payment_id || p.id, 'payment-reference');
        if (p.provider_session_id) appendLine(reference, p.provider_session_id);
        appendLine(reference, new Date(p.created_at).toLocaleString('en-PH'));
        const actions = element('td');
        if (p.method === 'cash' && p.status === 'pending' && ['confirmed','completed'].includes(p.booking?.status)) actions.append(button('Confirm cash received', () => action(p, 'confirm-cash')));
        if (p.method !== 'cash') actions.append(button(p.provider_session_id ? 'Check provider' : 'Recover checkout', () => action(p, 'refresh')));
        if (['pending','failed'].includes(p.status)) actions.append(button('Cancel checkout', () => action(p, 'cancel')));
        row.append(customer, method, amount, status, reference, actions);
        $('payments-rows').append(row);
      }
      if (!result.payments.length) {
        const td = element('td', 'No payments match this filter.'); td.colSpan = 6;
        const tr = element('tr'); tr.append(td); $('payments-rows').append(tr);
      }
      $('payments-page').textContent = `Page ${requestedPage} · ${result.count} transactions`;
      $('payments-prev').disabled = requestedPage <= 1;
      $('payments-next').disabled = requestedPage * 50 >= result.count;
      $('unpaid-rows').replaceChildren();
      for (const b of unpaid.bookings) {
        const row = element('tr');
        row.append(element('td', b.name), element('td', `${b.sport} · ${b.id}`),
          element('td', `${b.date || 'Flexible date'} · ${b.time || 'Flexible time'}`), element('td', labels[b.payment_status] || 'Not started'));
        $('unpaid-rows').append(row);
      }
      $('unpaid-page').textContent = `Page ${requestedUnpaidPage} · ${unpaid.count} unpaid bookings`;
      $('unpaid-prev').disabled = requestedUnpaidPage <= 1;
      $('unpaid-next').disabled = requestedUnpaidPage * 50 >= unpaid.count;
      $('payments-feedback').textContent = 'Saved payment statuses. Use Check provider to reconcile an online transaction.';
    } catch (error) { if (version === generation) $('payments-feedback').textContent = error.message; }
    finally {
      loading = false; section.setAttribute('aria-busy', 'false');
      if (queued) { queued = false; load(); }
    }
  }
  $('payments-refresh').addEventListener('click', load);
  $('payment-filter').addEventListener('change', () => { page = 1; load(); });
  $('payments-prev').addEventListener('click', () => { page = Math.max(1, page - 1); load(); });
  $('payments-next').addEventListener('click', () => { page++; load(); });
  $('unpaid-prev').addEventListener('click', () => { unpaidPage = Math.max(1, unpaidPage - 1); load(); });
  $('unpaid-next').addEventListener('click', () => { unpaidPage++; load(); });
  return { load, clear() { generation++; queued = false; page = unpaidPage = 1; $('payments-rows').replaceChildren(); $('unpaid-rows').replaceChildren(); } };
}

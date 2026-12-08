import { accountHeaders, authClient, setAuthSession } from './auth-client.js';
import { attachPasswordControls } from './password-rules.js';

const $ = id => document.getElementById(id);
const authPanel = $('auth-panel');
const accountView = $('account-view');
const status = $('account-status');
let activeMfaFactor = '';
let isAdmin = false;

['signup-form', 'reset-form', 'login-form'].forEach(id => attachPasswordControls($(id)));

function message(text, target = status, show = true) {
  target.textContent = text;
  target.hidden = !show;
}

function selectForm(view) {
  document.querySelectorAll('[data-auth-form]').forEach(form => { form.hidden = form.id !== `${view}-form`; });
  document.querySelectorAll('[data-view]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.view === view)));
  $('account-title').textContent = view === 'signup' ? 'Create your account.' : view === 'forgot' ? 'Reset your password.' : view === 'reset' ? 'Choose a new password.' : 'Your inquiries, in one place.';
  $('mfa-panel').hidden = true;
  message('', status, false);
}

document.querySelectorAll('[data-view]').forEach(button => button.addEventListener('click', () => selectForm(button.dataset.view)));

async function post(path, body, authenticated = false) {
  const headers = authenticated ? await accountHeaders() : { 'Content-Type': 'application/json' };
  const response = await fetch(`/api${path}`, { method: 'POST', headers, body: JSON.stringify(body), cache: 'no-store' });
  const json = await response.json();
  if (!response.ok || !json.success) throw new Error(json.message || 'This request could not be completed.');
  return json;
}

async function loadInquiryList(inquiryId = '') {
  const inquiryStatus = $('inquiry-status');
  const headers = await accountHeaders();
  const path = inquiryId ? `/api/account/inquiries/${encodeURIComponent(inquiryId)}` : '/api/account/inquiries';
  const response = await fetch(path, { headers, cache: 'no-store' });
  const json = await response.json();
  const list = $('inquiry-list');
  list.replaceChildren();
  if (response.status === 404) {
    message('Inquiry not found.', inquiryStatus);
    return;
  }
  if (!response.ok || !json.success) {
    message(json.message || 'Your inquiries are temporarily unavailable.', inquiryStatus);
    return;
  }
  const inquiries = inquiryId ? [json.data] : json.data;
  if (!inquiries.length) {
    message('No inquiries are linked to this account yet.', inquiryStatus);
    return;
  }
  message('', inquiryStatus, false);
  inquiries.forEach(inquiry => {
    const card = document.createElement('article');
    card.className = 'inquiry-item';
    const heading = document.createElement('h2');
    heading.textContent = `${inquiry.sport} · ${inquiry.id}`;
    const details = document.createElement('p');
    details.textContent = `${inquiry.status} · ${inquiry.date || 'Date to be arranged'}${inquiry.time ? ` at ${inquiry.time}` : ''}${inquiry.court_assigned ? ` · ${inquiry.court_assigned}` : ''}`;
    card.append(heading, details);
    for (const receipt of inquiry.receipts || []) {
      const receiptBody = document.createElement('p');
      receiptBody.textContent = receipt.body;
      const receiptDelivery = document.createElement('p');
      receiptDelivery.className = 'receipt-state';
      receiptDelivery.textContent = `Receipt · Text: ${receipt.sms_status}; Email: ${receipt.email_status}`;
      card.append(receiptBody, receiptDelivery);
    }
    if (!inquiryId) {
      const link = document.createElement('a');
      link.href = `/account?inquiry=${encodeURIComponent(inquiry.id)}`;
      link.textContent = 'Open inquiry';
      card.append(link);
    }
    list.append(card);
  });
}

async function currentUser() {
  const headers = await accountHeaders();
  const response = await fetch('/api/auth/me', { headers, cache: 'no-store' });
  if (!response.ok) return null;
  return (await response.json()).user || null;
}

async function showSignedIn(user, { redirectAdmin = false } = {}) {
  isAdmin = !!user.is_admin;
  authPanel.hidden = !isAdmin || user.aal === 'aal2';
  accountView.hidden = false;
  $('signed-in-email').textContent = user.email || '';
  $('dashboard-link').hidden = !isAdmin || user.aal !== 'aal2';
  await loadInquiryList(new URLSearchParams(location.search).get('inquiry') || '');
  if (isAdmin && user.aal !== 'aal2') {
    authPanel.hidden = false;
    document.querySelectorAll('[data-auth-form]').forEach(form => { form.hidden = true; });
    document.querySelectorAll('[data-view]').forEach(button => { button.hidden = true; });
    await startAdminMfa();
  } else if (isAdmin && redirectAdmin) {
    location.replace('/dashboard');
  }
}

async function startAdminMfa() {
  const panel = $('mfa-panel');
  const qr = $('mfa-qr');
  const secret = $('mfa-secret');
  const instructions = $('mfa-instructions');
  const { data, error } = await authClient.auth.mfa.listFactors();
  if (error) { message('Admin verification is unavailable. Sign in again.', status); return; }
  const factor = (data.totp || []).find(item => item.status === 'verified');
  if (factor) {
    activeMfaFactor = factor.id;
    instructions.textContent = 'Enter the current code from your authenticator app.';
    qr.hidden = true;
    secret.hidden = true;
  } else {
    const enrolled = await authClient.auth.mfa.enroll({ factorType: 'totp', friendlyName: 'Sports Zone admin' });
    if (enrolled.error || !enrolled.data?.id) { message('Could not start authenticator setup. Try again.', status); return; }
    activeMfaFactor = enrolled.data.id;
    instructions.textContent = 'Scan this QR code with an authenticator app, then enter its 6-digit code.';
    qr.src = enrolled.data.totp.qr_code;
    qr.hidden = false;
    secret.textContent = `Setup key: ${enrolled.data.totp.secret}`;
    secret.hidden = false;
  }
  panel.hidden = false;
  $('mfa-code').focus();
}

$('mfa-form').addEventListener('submit', async event => {
  event.preventDefault();
  if (!activeMfaFactor) return;
  const button = $('mfa-form').querySelector('button[type="submit"]');
  button.disabled = true;
  try {
    const challenge = await authClient.auth.mfa.challenge({ factorId: activeMfaFactor });
    if (challenge.error) throw challenge.error;
    const result = await authClient.auth.mfa.verify({ factorId: activeMfaFactor, challengeId: challenge.data.id, code: $('mfa-code').value.trim() });
    if (result.error) throw result.error;
    const user = await currentUser();
    if (!user || user.aal !== 'aal2') throw new Error('Verification did not complete. Try a fresh authenticator code.');
    location.replace('/dashboard');
  } catch {
    message('That code could not be verified. Check the code and try again.');
    $('mfa-code').select();
  } finally { button.disabled = false; }
});

$('login-form').addEventListener('submit', async event => {
  event.preventDefault();
  const button = event.submitter;
  button.disabled = true;
  try {
    if (!authClient) throw new Error('Sign-in is not configured yet.');
    const result = await post('/auth/login', {
      email: $('login-email').value.trim(), password: $('login-password').value,
    });
    await setAuthSession(result.session);
    const user = await currentUser();
    if (!user) throw new Error('Email or password is incorrect.');
    await showSignedIn(user, { redirectAdmin: user.is_admin && user.aal === 'aal2' });
    if (!user.is_admin) selectForm('login');
  } catch (error) { message(error.message || 'Email or password is incorrect.'); }
  finally { button.disabled = false; }
});

$('signup-form').addEventListener('submit', async event => {
  event.preventDefault();
  const button = event.submitter;
  button.disabled = true;
  try {
    const result = await post('/auth/signup', { email: $('signup-email').value.trim(), password: $('signup-password').value });
    message(result.message);
  } catch (error) { message(error.message || 'Account creation is temporarily unavailable.'); }
  finally { button.disabled = false; }
});

$('forgot-form').addEventListener('submit', async event => {
  event.preventDefault();
  const button = event.submitter;
  button.disabled = true;
  try {
    const result = await post('/auth/password-reset', { email: $('forgot-email').value.trim() });
    message(result.message);
  } catch (error) { message(error.message || 'Password reset is temporarily unavailable.'); }
  finally { button.disabled = false; }
});

$('reset-form').addEventListener('submit', async event => {
  event.preventDefault();
  const button = event.submitter;
  button.disabled = true;
  try {
    const result = await post('/auth/password', { password: $('reset-password').value }, true);
    await authClient.auth.signOut();
    $('reset-password').value = '';
    selectForm('login');
    message(result.message);
  } catch (error) { message(error.message || 'Password reset is temporarily unavailable.'); }
  finally { button.disabled = false; }
});

$('signout-button').addEventListener('click', async () => {
  await authClient?.auth.signOut();
  location.replace('/account');
});

if (authClient) {
  authClient.auth.onAuthStateChange(async event => {
    if (event === 'PASSWORD_RECOVERY') {
      authPanel.hidden = false;
      accountView.hidden = true;
      selectForm('reset');
    }
  });
}

const initialMode = new URLSearchParams(location.search).get('mode');
if (initialMode === 'reset') selectForm('reset');
else if (initialMode === 'forgot') selectForm('forgot');
else if (initialMode === 'signup') selectForm('signup');

if (!authClient) message('Account access requires Supabase Auth configuration.');
else authClient.auth.getSession().then(async ({ data }) => {
  if (!data.session) return;
  const user = await currentUser();
  if (user) await showSignedIn(user, { redirectAdmin: initialMode === 'admin-mfa' && user.aal === 'aal2' });
}).catch(() => {});

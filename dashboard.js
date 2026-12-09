// Sports Zone Admin Dashboard Client Logic
// Refined, compact SaaS layout with unclipped floating actions and responsive mobile cards

import { paymentMethodLabel } from './payment-methods.js';
import { createPaymentManager } from './dashboard-payments.js';
import { authClient, setAuthSession } from './auth-client.js';

document.addEventListener('DOMContentLoaded', () => {
  const loginView = document.getElementById('login-view');
  const dashboardView = document.getElementById('dashboard-view');
  const loginForm = document.getElementById('login-form');
  const loginError = document.getElementById('login-error');
  const logoutBtn = document.getElementById('logout-btn');
  const authNavItems = document.querySelectorAll('.auth-only-nav');
  const userLabel = document.getElementById('nav-user-label');
  let accessToken = '';

  const tbody = document.getElementById('requests-tbody');
  const cardsContainer = document.getElementById('requests-cards');
  const searchInput = document.getElementById('search-input');
  const filterSport = document.getElementById('filter-sport');
  const sortSelect = document.getElementById('sort-select');
  const refreshBtn = document.getElementById('refresh-btn');
  const countLabel = document.getElementById('table-count-label');
  const footerSummary = document.getElementById('footer-summary-text');
  const storageBadge = document.getElementById('storage-status-badge');
  let refreshCourtAvailability = async () => {};
  const availabilityDate = document.getElementById('dash-availability-date');
  const availabilityList = document.getElementById('dash-availability-list');
  if (availabilityDate && availabilityList) {
    const todayParts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date());
    availabilityDate.value = ['year', 'month', 'day'].map(type => todayParts.find(part => part.type === type).value).join('-');
    const timeLabel = value => new Date(`2000-01-01T${value}:00`).toLocaleTimeString('en-PH', { hour: 'numeric', minute: '2-digit' });
    const courtHasFreeHour = (sport, bookings) => {
      const weekend = [0, 6].includes(new Date(`${availabilityDate.value}T00:00:00Z`).getUTCDay());
      const opening = weekend ? 330 : 360;
      const closing = weekend ? 1350 : 1320;
      for (let start = opening; start + 60 <= closing; start += 30) {
        if (!bookings.some(booking => {
          const bookedStart = Number(booking.time.slice(0, 2)) * 60 + Number(booking.time.slice(3, 5));
          return start < bookedStart + Number(booking.duration) * 60 && start + 60 > bookedStart;
        })) return true;
      }
      return false;
    };
    refreshCourtAvailability = async function () {
      try {
        const response = await fetch(`/api/availability?date=${encodeURIComponent(availabilityDate.value)}`, { cache: 'no-store' });
        if (!response.ok) throw new Error('unavailable');
        const bookings = (await response.json()).bookings || [];
        const fragment = document.createDocumentFragment();
        ['Basketball', 'Badminton', 'Volleyball', 'Pickleball'].forEach(sport => {
          const reserved = bookings.filter(booking => booking.sport === sport).sort((a, b) => a.time.localeCompare(b.time));
          const fullyReserved = !courtHasFreeHour(sport, reserved);
          const row = document.createElement('article');
          row.className = 'dash-court-status';
          const heading = document.createElement('p');
          heading.className = `dash-court-status-label${fullyReserved ? ' is-booked' : ''}`;
          const dot = document.createElement('span');
          dot.className = `availability-dot${fullyReserved ? ' is-booked' : ''}`;
          dot.setAttribute('aria-hidden', 'true');
          const name = document.createElement('strong');
          name.textContent = `${sport} Court`;
          const state = fullyReserved ? 'Fully reserved' : reserved.length ? 'Available · some times reserved' : 'Available';
          heading.append(dot, name, document.createTextNode(` · ${state}`));
          row.append(heading);
          if (reserved.length) {
            const list = document.createElement('ul');
            reserved.forEach(booking => {
              const item = document.createElement('li');
              const start = Number(booking.time.slice(0, 2)) * 60 + Number(booking.time.slice(3, 5));
              const end = start + Number(booking.duration) * 60;
              item.textContent = `${timeLabel(booking.time)}–${timeLabel(`${String(Math.floor(end / 60) % 24).padStart(2, '0')}:${String(end % 60).padStart(2, '0')}`)} · Reserved`;
              list.append(item);
            });
            row.append(list);
          } else {
            const open = document.createElement('p');
            open.className = 'dash-court-open';
            open.textContent = 'No reservations';
            row.append(open);
          }
          fragment.append(row);
        });
        availabilityList.replaceChildren(fragment);
      } catch {
        availabilityList.textContent = 'Schedule unavailable. Refresh to try again.';
      }
    };
    availabilityDate.addEventListener('change', refreshCourtAvailability);
    refreshCourtAvailability();
    setInterval(() => { if (!document.hidden) refreshCourtAvailability(); }, 15000);
  }

  // Floating Action Menu
  const floatingMenu = document.getElementById('floating-menu');
  const menuOptConfirm = document.getElementById('menu-opt-confirm');
  const menuOptAssign = document.getElementById('menu-opt-assign');
  const menuOptComplete = document.getElementById('menu-opt-complete');
  const menuOptReject = document.getElementById('menu-opt-reject');
  const menuOptDelete = document.getElementById('menu-opt-delete');
  let activeMenuRequest = null;
  let activeTriggerButton = null;

  // Status Tabs
  const statusTabs = document.querySelectorAll('.dash-tab');
  let currentActiveTab = 'all';

  // Stats elements
  const statTotal = document.getElementById('stat-total');
  const statPending = document.getElementById('stat-pending');
  const statConfirmed = document.getElementById('stat-confirmed');
  const statToday = document.getElementById('stat-today');
  const tabCountAll = document.getElementById('tab-count-all');
  const tabCountPending = document.getElementById('tab-count-pending');
  const tabCountConfirmed = document.getElementById('tab-count-confirmed');
  const tabCountCompleted = document.getElementById('tab-count-completed');
  const tabCountRejected = document.getElementById('tab-count-rejected');
  const tabCountCancelled = document.getElementById('tab-count-cancelled');

  // New Request Modal
  const newModal = document.getElementById('new-request-modal');
  const openNewNav = document.getElementById('open-new-modal-nav');
  const openNewBtn = document.getElementById('open-new-modal-btn');
  const closeNewBtn = document.getElementById('close-new-modal');
  const cancelNewBtn = document.getElementById('cancel-new-modal');
  const newForm = document.getElementById('dash-new-form');
  const newSport = newForm?.elements.namedItem('sport');
  const newDate = newForm?.elements.namedItem('date');
  const newTime = newForm?.elements.namedItem('time');
  if (newSport && newDate && newTime) {
    const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date());
    newDate.min = ['year', 'month', 'day'].map(type => parts.find(part => part.type === type).value).join('-');
    const requireSchedule = () => {
      const needsSlot = ['Basketball', 'Badminton', 'Volleyball', 'Pickleball'].includes(newSport.value);
      newDate.required = newTime.required = needsSlot;
    };
    newSport.addEventListener('change', requireSchedule);
    requireSchedule();
  }

  // Assign Modal
  const assignModal = document.getElementById('assign-modal');
  const closeAssignBtn = document.getElementById('close-assign-modal');
  const cancelAssignBtn = document.getElementById('cancel-assign-modal');
  const assignForm = document.getElementById('dash-assign-form');
  const assignReqId = document.getElementById('assign-req-id');
  const assignStatus = document.getElementById('assign-status');
  const assignCourt = document.getElementById('assign-court');
  const assignNotes = document.getElementById('assign-notes');
  const assignEnquirerMessage = document.getElementById('assign-enquirer-message');
  const assignNotificationId = document.getElementById('assign-notification-id');
  const assignDeliveryStatus = document.getElementById('assign-delivery-status');
  const assignDeliveryLines = document.getElementById('assign-delivery-lines');
  let assignFormEdited = false;
  let assignDeliveryBusy = false;
  let activeAssignRequest = null;
  const assignTitle = document.getElementById('assign-modal-title');

  // Detail Modal
  const detailModal = document.getElementById('detail-modal');
  const closeDetailBtn = document.getElementById('close-detail-modal');
  const detailRefId = document.getElementById('detail-ref-id');
  const detailStatusBadge = document.getElementById('detail-status-badge');
  const detailName = document.getElementById('detail-name');
  const detailPhone = document.getElementById('detail-phone');
  const detailEmail = document.getElementById('detail-email');
  const detailSport = document.getElementById('detail-sport');
  const detailSchedule = document.getElementById('detail-schedule');
  const detailPrice = document.getElementById('detail-price');
  const detailMessage = document.getElementById('detail-message');
  const detailCourt = document.getElementById('detail-court');
  const detailNotes = document.getElementById('detail-notes');
  const detailBtnConfirm = document.getElementById('detail-btn-confirm');
  const detailBtnAssign = document.getElementById('detail-btn-assign');
  const detailBtnComplete = document.getElementById('detail-btn-complete');
  const detailBtnReject = document.getElementById('detail-btn-reject');
  let activeDetailRequest = null;

  let allRequests = [];
  const paymentManager = createPaymentManager(dashboardView, getAuthHeaders);

  function getToken() {
    return accessToken;
  }

  function setToken(token) {
    accessToken = token || '';
  }

  function getAuthHeaders() {
    const token = getToken();
    return {
      'Content-Type': 'application/json',
      'Authorization': token ? `Bearer ${token}` : '',
    };
  }

  function updateView(isAuthenticated, user) {
    if (isAuthenticated) {
      loginView.style.display = 'none';
      dashboardView.style.display = 'block';
      paymentManager.load();
      authNavItems.forEach(el => el.style.display = el.classList.contains('nav-cta-item') ? 'block' : 'inline-flex');
      if (userLabel && user?.email) {
        userLabel.innerHTML = `<span>👤</span> ${escapeHtml(user.email)}`;
      }
    } else {
      loginView.style.display = 'flex';
      dashboardView.style.display = 'none';
      paymentManager.clear();
      authNavItems.forEach(el => el.style.display = 'none');
      closeFloatingMenu();
    }
  }

  async function checkAuth() {
    if (!authClient) {
      updateView(false);
      loginError.textContent = 'Supabase Auth is not configured.';
      loginError.style.display = 'block';
      return;
    }

    try {
      const { data } = await authClient.auth.getSession();
      setToken(data.session?.access_token || '');
      if (!getToken()) { updateView(false); return; }
      const res = await fetch('/api/auth/me', { headers: getAuthHeaders() });
      const json = await res.json();
      if (json.success && json.authenticated && json.user?.is_admin && json.user?.aal === 'aal2') {
        updateView(true, json.user);
        loadStats();
        loadRequests();
      } else if (json.success && json.authenticated && json.user?.is_admin) {
        location.replace('/account?mode=admin-mfa');
      } else {
        await authClient.auth.signOut();
        setToken('');
        updateView(false);
      }
    } catch {
      updateView(false);
      loginError.textContent = 'Could not verify your session. Check your connection and try again.';
      loginError.style.display = 'block';
    }
  }

  // Login handler
  loginForm.addEventListener('submit', async event => {
    event.preventDefault();
    if (!loginForm.reportValidity()) return;
    loginError.style.display = 'none';
    loginError.textContent = '';
    const email = document.getElementById('login-email').value.trim();
    const password = document.getElementById('login-password').value;
    const submitBtn = document.getElementById('login-submit-btn');

    submitBtn.disabled = true;
    submitBtn.textContent = 'Signing in…';

    try {
      if (!authClient) throw new Error('Supabase Auth is not configured.');
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
        cache: 'no-store',
        signal: AbortSignal.timeout(15000),
      });
      const json = await res.json();

      if (res.ok && json.success && json.session) {
        await setAuthSession(json.session);
        setToken(json.session.access_token);
        const meResponse = await fetch('/api/auth/me', { headers: getAuthHeaders() });
        const me = await meResponse.json();
        if (!me.success || !me.user?.is_admin) {
          await authClient.auth.signOut();
          throw new Error('Email or password is incorrect.');
        }
        if (me.user.aal !== 'aal2') {
          location.replace('/account?mode=admin-mfa');
          return;
        }
        updateView(true, me.user);
        await Promise.all([loadStats(), loadRequests()]);
      } else {
        loginError.textContent = json.message || (res.status === 401 || res.status === 429
          ? 'Email or password is incorrect.'
          : 'Authentication service unavailable. Please try again later.');
        loginError.style.display = 'block';
      }
    } catch (error) {
      loginError.textContent = error.name === 'TimeoutError'
        ? 'Sign-in timed out. Check your connection and try again.'
        : error.message || 'Could not connect to sign-in. Try again.';
      loginError.style.display = 'block';
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = 'Access Dashboard ↗';
    }
  });

  // Logout handler
  if (logoutBtn) {
    logoutBtn.addEventListener('click', async () => {
      try {
        await fetch('/api/auth/logout', { method: 'POST', headers: getAuthHeaders() });
      } catch { /* Ignore */ }
      await authClient?.auth.signOut();
      setToken('');
      updateView(false);
    });
  }

  authClient?.auth.onAuthStateChange((_event, session) => setToken(session?.access_token || ''));

  // Status Tab Clicks
  statusTabs.forEach(tab => {
    tab.addEventListener('click', () => {
      statusTabs.forEach(t => t.classList.remove('active'));
      tab.classList.add('active');
      currentActiveTab = tab.dataset.tab;
      closeFloatingMenu();
      renderUI();
    });
  });

  async function loadStats() {
    try {
      const res = await fetch('/api/stats', { headers: getAuthHeaders() });
      if (res.status === 401) {
        setToken('');
        updateView(false);
        return;
      }
      const json = await res.json();
      if (json.success && json.data) {
        const d = json.data;
        statTotal.textContent = d.total || 0;
        statPending.textContent = d.pending || 0;
        statConfirmed.textContent = d.confirmed || 0;
        statToday.textContent = d.todayCount || 0;

        tabCountAll.textContent = d.total || 0;
        tabCountPending.textContent = d.pending || 0;
        tabCountConfirmed.textContent = d.confirmed || 0;
        tabCountCompleted.textContent = d.completed || 0;
        tabCountRejected.textContent = d.rejected || 0;
        tabCountCancelled.textContent = d.cancelled || 0;

        if (d.isSupabaseActive) {
          storageBadge.className = 'storage-status-tag active';
          storageBadge.innerHTML = '<span class="status-dot" style="background:#10b981;"></span> Supabase Cloud Active';
        } else {
          storageBadge.className = 'storage-status-tag';
          storageBadge.innerHTML = '<span class="status-dot" style="background:#3b82f6;"></span> Server Persistent Store';
        }
      }
    } catch (err) {
      console.warn('Failed to fetch stats:', err);
    }
  }

  function getInitials(name) {
    if (!name) return 'SZ';
    const parts = name.trim().split(/\s+/);
    if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
    return name.slice(0, 2).toUpperCase();
  }

  function getSportEmoji(sport) {
    if (!sport) return '⚡';
    if (sport.includes('Basket')) return '🏀';
    if (sport.includes('Badmin')) return '🏸';
    if (sport.includes('Volley')) return '🏐';
    if (sport.includes('Pickle')) return '🏓';
    return '⚡';
  }

  function formatDate(dateStr) {
    if (!dateStr) return 'Flexible';
    try {
      const parts = dateStr.split('-');
      if (parts.length === 3) {
        const year = parseInt(parts[0], 10);
        const month = parseInt(parts[1], 10) - 1;
        const day = parseInt(parts[2], 10);
        const d = new Date(year, month, day);
        return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
      }
      const d = new Date(dateStr);
      if (isNaN(d.getTime())) return dateStr;
      return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
    } catch {
      return dateStr;
    }
  }

  function formatTime(timeStr) {
    if (!timeStr) return 'Flexible';
    const parts = timeStr.split(':');
    if (parts.length < 2) return timeStr;
    let hour = parseInt(parts[0], 10);
    const minute = parts[1];
    const ampm = hour >= 12 ? 'PM' : 'AM';
    hour = hour % 12 || 12;
    return `${hour}:${minute} ${ampm}`;
  }

  async function loadRequests() {
    closeFloatingMenu();
    tbody.innerHTML = `<tr><td colspan="8" style="text-align:center; padding:2.5rem; color:var(--dash-muted);">Fetching requests from database...</td></tr>`;
    if (cardsContainer) cardsContainer.innerHTML = `<div style="text-align:center; padding:2rem; color:var(--dash-muted);">Loading...</div>`;

    try {
      const res = await fetch('/api/requests', { headers: getAuthHeaders() });
      if (res.status === 401) {
        setToken('');
        updateView(false);
        return;
      }

      const json = await res.json();
      if (!json.success || !Array.isArray(json.data)) {
        tbody.innerHTML = `<tr><td colspan="8" style="text-align:center; padding:2rem; color:#ef4444;">Failed to load data from API</td></tr>`;
        return;
      }

      allRequests = json.data;
      renderUI();
    } catch (err) {
      console.error('loadRequests error:', err);
      tbody.innerHTML = `<tr><td colspan="8" style="text-align:center; padding:2rem; color:#ef4444;">Network error connecting to /api/requests</td></tr>`;
    }
  }

  function getFilteredRequests() {
    let filtered = [...allRequests];

    // Filter by Tab
    if (currentActiveTab !== 'all') {
      filtered = filtered.filter(r => r.status === currentActiveTab);
    }

    // Filter by Sport
    const selectedSport = filterSport.value;
    if (selectedSport && selectedSport !== 'all') {
      filtered = filtered.filter(r => r.sport.toLowerCase() === selectedSport.toLowerCase());
    }

    // Search query
    const query = searchInput.value.trim().toLowerCase();
    if (query) {
      filtered = filtered.filter(r =>
        r.name.toLowerCase().includes(query) ||
        r.phone.toLowerCase().includes(query) ||
        (r.email && r.email.toLowerCase().includes(query)) ||
        r.id.toLowerCase().includes(query) ||
        r.sport.toLowerCase().includes(query) ||
        (r.court_assigned && r.court_assigned.toLowerCase().includes(query)) ||
        (r.message && r.message.toLowerCase().includes(query))
      );
    }

    // Sort
    const sortVal = sortSelect.value;
    if (sortVal === 'newest') {
      filtered.sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
    } else if (sortVal === 'oldest') {
      filtered.sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime());
    } else if (sortVal === 'name') {
      filtered.sort((a, b) => a.name.localeCompare(b.name));
    } else if (sortVal === 'sport') {
      filtered.sort((a, b) => a.sport.localeCompare(b.sport));
    }

    return filtered;
  }

  function renderUI() {
    closeFloatingMenu();
    const filtered = getFilteredRequests();

    countLabel.textContent = `Showing ${filtered.length} of ${allRequests.length} requests`;
    footerSummary.textContent = `Displaying ${filtered.length} inquiries · Filter: ${currentActiveTab.toUpperCase()}`;

    renderTable(filtered);
    renderMobileCards(filtered);
  }

  function renderTable(filtered) {
    if (filtered.length === 0) {
      tbody.innerHTML = `
        <tr>
          <td colspan="8" style="text-align:center; padding:3rem 1rem;">
            <div style="font-size: 1.8rem; margin-bottom: 0.35rem;">📋</div>
            <div style="font-weight: 700; font-size: 0.95rem; color: var(--dash-text);">No matching inquiries</div>
            <div style="font-size: 0.8rem; color: var(--dash-muted); margin-top: 0.2rem;">
              No booking requests match your current filters.
            </div>
            <button id="reset-filters-btn" class="btn btn-secondary btn-sm" style="margin-top: 0.85rem; min-height: 32px; padding: 0 0.85rem;" type="button">
              Clear Filters
            </button>
          </td>
        </tr>
      `;
      const resetBtn = document.getElementById('reset-filters-btn');
      if (resetBtn) {
        resetBtn.addEventListener('click', () => {
          searchInput.value = '';
          filterSport.value = 'all';
          currentActiveTab = 'all';
          statusTabs.forEach(t => t.classList.toggle('active', t.dataset.tab === 'all'));
          renderUI();
        });
      }
      return;
    }

    tbody.innerHTML = filtered.map(req => {
      const sportEmoji = getSportEmoji(req.sport);
      const initials = getInitials(req.name);
      const formattedDate = formatDate(req.date);
      const formattedTime = formatTime(req.time);
      const submissionDate = new Date(req.created_at).toLocaleDateString('en-US', {
        month: 'short',
        day: 'numeric',
      });
      const status = req.status || 'pending';
      const statusClass = `badge-${status}`;

      return `
        <tr data-id="${req.id}">
          <!-- 1. Ref ID -->
          <td>
            <span class="ref-id-tag" title="Reference Identifier">${escapeHtml(req.id)}</span>
            <div class="ref-sub-date">${submissionDate}</div>
          </td>

          <!-- 2. Customer -->
          <td>
            <div class="customer-cell">
              <div class="customer-avatar" title="${escapeHtml(req.name)}">${initials}</div>
              <div class="customer-info">
                <div class="customer-name" title="${escapeHtml(req.name)}">${escapeHtml(req.name)}</div>
                <div class="customer-sub">
                  <a href="tel:${escapeHtml(req.phone)}" title="Direct Phone">📞 ${escapeHtml(req.phone)}</a>
                  ${req.email ? `<span style="opacity: 0.4;">·</span><a href="mailto:${escapeHtml(req.email)}" title="${escapeHtml(req.email)}">✉️</a>` : ''}
                </div>
              </div>
            </div>
          </td>

          <!-- 3. Sport -->
          <td>
            <span class="badge-sport">
              <span>${sportEmoji}</span>
              <span>${escapeHtml(req.sport)}</span>
            </span>
          </td>

          <!-- 4. Schedule -->
          <td>
            <div class="schedule-main">${formattedDate}</div>
            <div class="schedule-sub">${formattedTime} · ${req.duration || 1}h</div>
          </td>

          <!-- 5. Rate / Est. Fee -->
          <td>
            <div class="fee-amount">₱${req.estimated_price ? req.estimated_price.toLocaleString() : '—'}</div>
            <div class="fee-sub">est. fee</div>
            <div class="fee-sub">Payment: ${paymentMethodLabel(req.payment_method)}</div>
          </td>

          <!-- 6. Status -->
          <td>
            <span class="badge-status ${statusClass}">
              ${status.toUpperCase()}
            </span>
          </td>

          <!-- 7. Court & Notes -->
          <td>
            ${req.court_assigned ? `<div class="court-tag">📍 ${escapeHtml(req.court_assigned)}</div>` : `<span class="court-empty">Unassigned</span>`}
            ${req.message ? `<div class="note-preview-line" title="Customer message: ${escapeHtml(req.message)}">💬 ${escapeHtml(req.message)}</div>` : ''}
            ${req.admin_notes ? `<div class="note-preview-line" style="color:var(--dash-muted);" title="Staff note: ${escapeHtml(req.admin_notes)}">📝 ${escapeHtml(req.admin_notes)}</div>` : ''}
          </td>

          <!-- 8. Compact SaaS Actions Column -->
          <td style="text-align: right;">
            <div class="actions-cell-wrap">
              <button class="btn-action-view" data-action="view" data-id="${req.id}" title="View all details">
                View
              </button>
              <button class="btn-action-menu-trigger" data-action="menu-trigger" data-id="${req.id}" aria-label="More actions">
                <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor"><circle cx="12" cy="5" r="2.2"/><circle cx="12" cy="12" r="2.2"/><circle cx="12" cy="19" r="2.2"/></svg>
              </button>
            </div>
          </td>
        </tr>
      `;
    }).join('');
  }

  function renderMobileCards(filtered) {
    if (!cardsContainer) return;

    if (filtered.length === 0) {
      cardsContainer.innerHTML = '';
      return;
    }

    cardsContainer.innerHTML = filtered.map(req => {
      const sportEmoji = getSportEmoji(req.sport);
      const initials = getInitials(req.name);
      const formattedDate = formatDate(req.date);
      const formattedTime = formatTime(req.time);
      const status = req.status || 'pending';
      const statusClass = `badge-${status}`;

      return `
        <div class="mobile-req-card" data-id="${req.id}">
          <div class="mobile-card-top">
            <span class="ref-id-tag">${escapeHtml(req.id)}</span>
            <div style="display: flex; align-items: center; gap: 0.5rem;">
              <span class="badge-status ${statusClass}">${status.toUpperCase()}</span>
              <button class="btn-action-menu-trigger" data-action="menu-trigger" data-id="${req.id}" aria-label="More actions">
                <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor"><circle cx="12" cy="5" r="2.2"/><circle cx="12" cy="12" r="2.2"/><circle cx="12" cy="19" r="2.2"/></svg>
              </button>
            </div>
          </div>

          <div class="mobile-card-customer">
            <div class="customer-avatar">${initials}</div>
            <div>
              <div class="customer-name" style="font-size: 0.95rem;">${escapeHtml(req.name)}</div>
              <div class="customer-sub" style="font-size: 0.8rem;">
                <a href="tel:${escapeHtml(req.phone)}">📞 ${escapeHtml(req.phone)}</a>
                ${req.email ? ` · <a href="mailto:${escapeHtml(req.email)}">✉️ ${escapeHtml(req.email)}</a>` : ''}
              </div>
            </div>
          </div>

          <div class="mobile-card-details-grid">
            <div>
              <div class="dash-stat-label">Sport</div>
              <span class="badge-sport" style="margin-top: 0.15rem;">
                <span>${sportEmoji}</span>
                <span>${escapeHtml(req.sport)}</span>
              </span>
            </div>
            <div>
              <div class="dash-stat-label">Est. Fee</div>
              <div class="fee-sub">Payment: ${paymentMethodLabel(req.payment_method)}</div>
              <div class="fee-amount" style="margin-top: 0.15rem;">₱${req.estimated_price ? req.estimated_price.toLocaleString() : '—'}</div>
            </div>
            <div>
              <div class="dash-stat-label">Schedule</div>
              <div style="font-weight: 600; color: var(--dash-text); margin-top: 0.15rem;">${formattedDate}</div>
              <div style="color: var(--dash-muted); font-size: 0.72rem;">${formattedTime} (${req.duration || 1}h)</div>
            </div>
            <div>
              <div class="dash-stat-label">Court</div>
              <div style="margin-top: 0.15rem;">
                ${req.court_assigned ? `<span class="court-tag">📍 ${escapeHtml(req.court_assigned)}</span>` : `<span class="court-empty">Unassigned</span>`}
              </div>
            </div>
          </div>

          ${req.message ? `
            <div style="font-size: 0.78rem; color: var(--dash-muted); margin-bottom: 0.75rem; background: rgba(255,255,255,0.02); padding: 0.5rem 0.65rem; border-radius: 6px;">
              💬 "${escapeHtml(req.message)}"
            </div>
          ` : ''}

          <div class="mobile-card-actions">
            <button class="btn btn-secondary btn-sm" data-action="view" data-id="${req.id}" type="button">
              View Details
            </button>
            ${status === 'pending' ? `
              <button class="btn btn-sm" data-action="quick-confirm" data-id="${req.id}" style="background:#10b981; color:white;" type="button">
                ✓ Confirm
              </button>
            ` : ''}
          </div>
        </div>
      `;
    }).join('');
  }

  function escapeHtml(str) {
    if (!str) return '';
    const div = document.createElement('div');
    div.textContent = str;
    return div.innerHTML;
  }

  // Floating Action Menu Management (Zero clipping guarantee)
  function openFloatingMenu(button, req) {
    activeDetailRequest = req;
    activeMenuRequest = req;
    if (activeTriggerButton) activeTriggerButton.classList.remove('active');
    activeTriggerButton = button;
    button.classList.add('active');

    // Update menu option states based on request status
    menuOptAssign.style.display = 'flex';
    menuOptConfirm.style.display = req.status === 'confirmed' ? 'none' : 'flex';
    menuOptComplete.style.display = req.status === 'completed' ? 'none' : 'flex';
    menuOptReject.style.display = req.status === 'rejected' ? 'none' : 'flex';
    if (req.status === 'cancelled') {
      menuOptConfirm.style.display = 'none';
      menuOptComplete.style.display = 'none';
      menuOptReject.style.display = 'none';
      menuOptAssign.style.display = 'none';
    }

    // Calculate fixed viewport position
    const rect = button.getBoundingClientRect();
    const menuWidth = 190;
    const menuHeight = 180;

    let left = rect.right - menuWidth;
    if (left < 10) left = 10;

    let top = rect.bottom + 6;
    // Auto-flip upward if too close to bottom edge of window
    if (top + menuHeight > window.innerHeight && rect.top > menuHeight) {
      top = rect.top - menuHeight - 6;
    }

    floatingMenu.style.top = `${Math.round(top)}px`;
    floatingMenu.style.left = `${Math.round(left)}px`;
    floatingMenu.classList.add('open');
  }

  function closeFloatingMenu() {
    floatingMenu.classList.remove('open');
    if (activeTriggerButton) {
      activeTriggerButton.classList.remove('active');
      activeTriggerButton = null;
    }
  }

  // Close floating menu on document clicks outside or scroll
  document.addEventListener('click', event => {
    if (!floatingMenu.contains(event.target) && !event.target.closest('.btn-action-menu-trigger')) {
      closeFloatingMenu();
    }
  });

  window.addEventListener('scroll', closeFloatingMenu, { passive: true });
  window.addEventListener('resize', closeFloatingMenu);
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape') closeFloatingMenu();
  });

  // Floating Menu Actions
  menuOptConfirm.addEventListener('click', async () => {
    if (!activeMenuRequest) return;
    const req = activeMenuRequest;
    closeFloatingMenu();
    await updateStatus(req.id, 'confirmed');
  });

  menuOptComplete.addEventListener('click', async () => {
    if (!activeMenuRequest) return;
    const req = activeMenuRequest;
    closeFloatingMenu();
    await updateStatus(req.id, 'completed');
  });

  menuOptAssign.addEventListener('click', () => {
    if (!activeMenuRequest) return;
    const req = activeMenuRequest;
    closeFloatingMenu();
    openAssignModal(req);
  });

  menuOptReject.addEventListener('click', async () => {
    if (!activeMenuRequest) return;
    const req = activeMenuRequest;
    closeFloatingMenu();
    if (confirm(`Decline booking inquiry for ${req.name} (${req.sport})?`)) {
      const reason = prompt('Decline reason shown to the customer:', req.decline_reason || 'The requested schedule is unavailable.');
      if (reason !== null) await updateStatus(req.id, 'rejected', { decline_reason: reason.trim() });
    }
  });

  menuOptDelete.addEventListener('click', async () => {
    if (!activeMenuRequest) return;
    const req = activeMenuRequest;
    closeFloatingMenu();
    if (confirm(`Are you sure you want to delete inquiry ${req.id} for ${req.name}? This operation is permanent.`)) {
      await deleteRequest(req.id);
    }
  });

  // Open Detail Modal
  function openDetailModal(req) {
    activeDetailRequest = req;
    closeFloatingMenu();

    detailRefId.textContent = req.id;
    detailStatusBadge.className = `badge-status badge-${req.status || 'pending'}`;
    detailStatusBadge.textContent = (req.status || 'PENDING').toUpperCase();

    detailName.textContent = req.name;
    detailPhone.textContent = `📞 ${req.phone}`;
    detailEmail.textContent = req.email ? `✉️ ${req.email}` : 'No email provided';

    detailSport.textContent = `${getSportEmoji(req.sport)} ${req.sport}`;
    detailSchedule.textContent = `📅 ${formatDate(req.date)} · ${formatTime(req.time)} (${req.duration || 1}h)`;
    detailPrice.textContent = req.estimated_price ? `Estimated Price: ₱${req.estimated_price.toLocaleString()}` : 'Custom rate';

    detailMessage.textContent = req.message || 'No additional note provided by customer.';
    document.getElementById('detail-payment').textContent = `Preferred payment: ${paymentMethodLabel(req.payment_method)}`;
    detailCourt.textContent = req.court_assigned ? `📍 Court Allocated: ${req.court_assigned}` : '📍 Court: Not yet assigned';
    detailNotes.textContent = req.admin_notes ? `📝 Staff Note: ${req.admin_notes}` : '📝 Staff Note: None';

    detailBtnConfirm.style.display = ['confirmed', 'cancelled'].includes(req.status) ? 'none' : 'inline-flex';
    detailBtnReject.style.display = ['rejected', 'cancelled'].includes(req.status) ? 'none' : 'inline-flex';
    detailBtnComplete.style.display = ['completed', 'cancelled'].includes(req.status) ? 'none' : 'inline-flex';

    detailModal.classList.add('open');
  }

  function openAssignModal(req) {
    activeAssignRequest = req;
    assignReqId.value = req.id;
    assignNotificationId.value = crypto.randomUUID();
    assignEnquirerMessage.value = '';
    assignFormEdited = false;
    clearAssignDeliveryStatus();
    assignStatus.value = req.status;
    const expectedCourt = ['Basketball', 'Badminton', 'Volleyball', 'Pickleball'].includes(req.sport) ? `Main ${req.sport} Court` : '';
    assignCourt.replaceChildren(new Option('No court assigned', ''));
    if (expectedCourt) {
      assignCourt.add(new Option(expectedCourt, expectedCourt));
      if (req.court_assigned && req.court_assigned !== expectedCourt) {
        assignCourt.add(new Option(`Replace invalid assignment (${req.court_assigned})`, req.court_assigned));
      }
    }
    assignCourt.disabled = !expectedCourt;
    assignCourt.value = req.court_assigned === expectedCourt ? expectedCourt : '';
    assignNotes.value = req.admin_notes || '';
    assignTitle.textContent = `Court Assignment · ${req.id}`;
    assignModal.classList.add('open');
    loadLatestAssignReceipt(req.id);
  }

  function clearAssignDeliveryStatus() {
    assignDeliveryStatus.hidden = true;
    assignDeliveryLines.replaceChildren();
  }

  function showAssignDeliveryError(message) {
    assignDeliveryLines.replaceChildren();
    const line = document.createElement('p');
    line.style.margin = '0';
    line.textContent = message;
    assignDeliveryLines.append(line);
    assignDeliveryStatus.hidden = false;
  }

  function renderAssignDelivery(receipt) {
    assignDeliveryLines.replaceChildren();
    for (const [channel, label] of [['sms', 'Text'], ['email', 'Email']]) {
      const delivery = receipt[channel];
      const line = document.createElement('div');
      line.style.display = 'flex';
      line.style.alignItems = 'center';
      line.style.justifyContent = 'space-between';
      line.style.flexWrap = 'wrap';
      line.style.gap = '0.5rem';
      const description = document.createElement('span');
      const stateLabels = { sent: 'Sent', pending: 'Waiting to send', sending: 'Sending…', failed: 'Failed', skipped: 'Not sent', unknown: 'Needs provider check' };
      description.textContent = `${label}: ${stateLabels[delivery.status] || 'Status unavailable'}${delivery.error ? ` — ${delivery.error}` : ''}`;
      line.append(description);
      if (delivery.status === 'failed' && delivery.can_retry) {
        const retry = document.createElement('button');
        retry.type = 'button';
        retry.className = 'btn btn-secondary btn-sm';
        retry.style.minHeight = '30px';
        retry.textContent = `Retry ${label.toLowerCase()}`;
        retry.dataset.retryChannel = channel;
        retry.dataset.receiptId = receipt.id;
        retry.disabled = assignDeliveryBusy;
        line.append(retry);
      }
      assignDeliveryLines.append(line);
    }
    assignDeliveryStatus.hidden = false;
  }

  async function loadLatestAssignReceipt(id) {
    const formId = assignNotificationId.value;
    try {
      const response = await fetch(`/api/requests/${encodeURIComponent(id)}/notifications/latest`, { headers: getAuthHeaders() });
      if (!response.ok) return;
      const json = await response.json();
      if (assignReqId.value !== id || assignNotificationId.value !== formId || !json.data) return;
      if (!assignFormEdited) assignEnquirerMessage.value = json.data.message_to_enquirer || '';
      renderAssignDelivery(json.data);
    } catch { /* Notification history is optional until a receipt has been sent. */ }
  }

  assignForm.addEventListener('input', () => {
    assignFormEdited = true;
    assignNotificationId.value = crypto.randomUUID();
    clearAssignDeliveryStatus();
  });
  assignForm.addEventListener('change', () => {
    assignFormEdited = true;
    assignNotificationId.value = crypto.randomUUID();
    clearAssignDeliveryStatus();
  });

  assignDeliveryStatus.addEventListener('click', async event => {
    const button = event.target.closest('[data-retry-channel]');
    if (!button || assignDeliveryBusy) return;
    assignDeliveryBusy = true;
    button.disabled = true;
    try {
      const response = await fetch(`/api/requests/${encodeURIComponent(assignReqId.value)}/notifications/${encodeURIComponent(button.dataset.receiptId)}/${button.dataset.retryChannel}/retry`, {
        method: 'POST', headers: getAuthHeaders(),
      });
      const json = await response.json();
      if (!response.ok || !json.success) throw new Error(json.message || `Could not retry ${button.dataset.retryChannel}.`);
      renderAssignDelivery(json.data);
    } catch (error) {
      showAssignDeliveryError(error.message || 'The message could not be retried. Check its provider status before trying again.');
    } finally {
      assignDeliveryBusy = false;
      assignDeliveryLines.querySelectorAll('[data-retry-channel]').forEach(retry => { retry.disabled = false; });
    }
  });

  if (closeDetailBtn) {
    closeDetailBtn.addEventListener('click', () => detailModal.classList.remove('open'));
  }

  // Detail Modal Actions
  detailBtnConfirm.addEventListener('click', async () => {
    if (!activeDetailRequest) return;
    await updateStatus(activeDetailRequest.id, 'confirmed');
    detailModal.classList.remove('open');
  });

  detailBtnReject.addEventListener('click', async () => {
    if (!activeDetailRequest) return;
    if (confirm(`Decline booking request for ${activeDetailRequest.name}?`)) {
      const reason = prompt('Decline reason shown to the customer:', activeDetailRequest.decline_reason || 'The requested schedule is unavailable.');
      if (reason !== null) await updateStatus(activeDetailRequest.id, 'rejected', { decline_reason: reason.trim() });
      detailModal.classList.remove('open');
    }
  });

  detailBtnComplete.addEventListener('click', async () => {
    if (!activeDetailRequest) return;
    await updateStatus(activeDetailRequest.id, 'completed');
    detailModal.classList.remove('open');
  });

  detailBtnAssign.addEventListener('click', () => {
    if (!activeDetailRequest) return;
    const req = activeDetailRequest;
    detailModal.classList.remove('open');
    openAssignModal(req);
  });

  // Event Delegation for Table & Cards
  document.addEventListener('click', async event => {
    // Menu trigger
    const menuTrigger = event.target.closest('[data-action="menu-trigger"]');
    if (menuTrigger) {
      event.stopPropagation();
      const id = menuTrigger.dataset.id;
      const req = allRequests.find(r => r.id === id);
      if (req) {
        if (floatingMenu.classList.contains('open') && activeTriggerButton === menuTrigger) {
          closeFloatingMenu();
        } else {
          openFloatingMenu(menuTrigger, req);
        }
      }
      return;
    }

    // View button
    const viewBtn = event.target.closest('[data-action="view"]');
    if (viewBtn) {
      const id = viewBtn.dataset.id;
      const req = allRequests.find(r => r.id === id);
      if (req) openDetailModal(req);
      return;
    }

    // Quick confirm on mobile
    const quickConfirm = event.target.closest('[data-action="quick-confirm"]');
    if (quickConfirm) {
      const id = quickConfirm.dataset.id;
      await updateStatus(id, 'confirmed');
      return;
    }
  });

  async function updateStatus(id, status, extra = {}) {
    try {
      const res = await fetch(`/api/requests/${id}`, {
        method: 'PATCH',
        headers: getAuthHeaders(),
        body: JSON.stringify({ status, ...extra }),
      });
      const json = await res.json();
      if (json.success) {
        await Promise.all([loadRequests(), loadStats(), refreshCourtAvailability()]);
      } else {
        alert(json.message || 'Failed to update status');
      }
    } catch {
      alert('Error communicating with backend API');
    }
  }

  async function deleteRequest(id) {
    try {
      const res = await fetch(`/api/requests/${id}`, {
        method: 'DELETE',
        headers: getAuthHeaders(),
      });
      const json = await res.json();
      if (json.success) {
        await Promise.all([loadRequests(), loadStats(), refreshCourtAvailability()]);
      } else {
        alert(json.message || 'Failed to delete request');
      }
    } catch {
      alert('Error communicating with backend API');
    }
  }

  // Assign Modal Submission
  assignForm.addEventListener('submit', async event => {
    event.preventDefault();
    const id = assignReqId.value;
    const payload = {
      status: assignStatus.value,
      court_assigned: assignCourt.value.trim(),
      admin_notes: assignNotes.value.trim(),
      message_to_enquirer: assignEnquirerMessage.value,
      notification_id: assignNotificationId.value,
    };
    if (['rejected', 'cancelled'].includes(payload.status)) {
      const fallbackReason = payload.status === 'cancelled' ? 'The booking was cancelled by the venue.' : 'The requested schedule is unavailable.';
      const reason = prompt('Customer-facing status reason:', activeAssignRequest?.decline_reason || fallbackReason);
      if (reason === null) return;
      payload.decline_reason = reason.trim();
    }
    const submitButton = assignForm.querySelector('button[type="submit"]');
    submitButton.disabled = true;
    submitButton.textContent = 'Saving & sending…';

    try {
      const res = await fetch(`/api/requests/${id}`, {
        method: 'PATCH',
        headers: getAuthHeaders(),
        body: JSON.stringify(payload),
      });
      const json = await res.json();
      if (res.status === 401) {
        alert('Your admin session has expired. Sign in again to update this booking.');
        setToken('');
        updateView(false);
        return;
      }
      if (json.success) {
        activeAssignRequest = json.data;
        if (json.notification) renderAssignDelivery(json.notification);
        else if (json.notification_error) showAssignDeliveryError(json.notification_error);
        else showAssignDeliveryError('The booking was saved, but message delivery status was not returned. Refresh this form to check it.');
        await Promise.all([loadRequests(), loadStats(), refreshCourtAvailability()]);
      } else {
        let message = json.message || 'Database update failed. Please try again.';
        if (json.next_available) {
          const next = json.next_available;
          message += ` Next available: ${next.date} at ${next.time} for ${next.duration} hour${next.duration === 1 ? '' : 's'}.`;
        }
        alert(message);
      }
    } catch (error) {
      console.error('Admin booking update failed:', error);
      alert('Could not reach the booking service. Check your connection and try again.');
    } finally {
      submitButton.disabled = false;
      submitButton.textContent = 'Update Request';
    }
  });

  closeAssignBtn.addEventListener('click', () => assignModal.classList.remove('open'));
  cancelAssignBtn.addEventListener('click', () => assignModal.classList.remove('open'));

  // New Request Modal Handlers
  const openNew = () => {
    newForm.reset();
    if (newDate) newDate.value = newDate.min;
    if (newSport) newSport.dispatchEvent(new Event('change'));
    newModal.classList.add('open');
  };
  const closeNew = () => newModal.classList.remove('open');

  if (openNewNav) openNewNav.addEventListener('click', openNew);
  if (openNewBtn) openNewBtn.addEventListener('click', openNew);
  if (closeNewBtn) closeNewBtn.addEventListener('click', closeNew);
  if (cancelNewBtn) cancelNewBtn.addEventListener('click', closeNew);

  newForm.addEventListener('submit', async event => {
    event.preventDefault();
    const formData = new FormData(newForm);
    const payload = Object.fromEntries(formData);

    try {
      const res = await fetch('/api/requests', {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify(payload),
      });
      const json = await res.json();
      if (json.success) {
        closeNew();
        await Promise.all([loadRequests(), loadStats(), refreshCourtAvailability()]);
      } else {
        alert(json.message || 'Failed to create request');
      }
    } catch {
      alert('Error saving booking request');
    }
  });

  // Search & Filter Events
  let searchTimer;
  searchInput.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(renderUI, 120);
  });

  filterSport.addEventListener('change', renderUI);
  sortSelect.addEventListener('change', renderUI);
  refreshBtn.addEventListener('click', () => {
    loadRequests();
    loadStats();
  });

  // Table header sorting
  document.querySelectorAll('.dash-table th[data-sort]').forEach(th => {
    th.addEventListener('click', () => {
      const sortKey = th.dataset.sort;
      if (sortKey === 'id') sortSelect.value = sortSelect.value === 'newest' ? 'oldest' : 'newest';
      else if (sortKey === 'name') sortSelect.value = 'name';
      else if (sortKey === 'sport') sortSelect.value = 'sport';
      renderUI();
    });
  });

  // Check auth and initialize
  checkAuth();
});

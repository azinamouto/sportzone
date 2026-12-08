import { createReceiptTracker } from './receipt.js';
import { initHomepageMotion } from './homepage-motion.js';
import { initBackgroundMusic } from './background-music.js';
import { authClient } from './auth-client.js';

document.addEventListener('DOMContentLoaded', () => {
  initBackgroundMusic();
  const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const header = document.getElementById('header');
  const toggle = document.getElementById('mobile-toggle');
  const menu = document.getElementById('nav-menu');
  const dropdown = document.getElementById('contact-sport');
  const progress = document.querySelector('.scroll-progress');
  initHomepageMotion();
  const sections = [...document.querySelectorAll('section[id]')];
  const navLinks = [...document.querySelectorAll('.nav-link')];
  const closeMenu = () => {
    menu.classList.remove('open');
    toggle.classList.remove('active');
    toggle.setAttribute('aria-expanded', 'false');
  };
  toggle.addEventListener('click', () => {
    const open = menu.classList.toggle('open');
    toggle.classList.toggle('active', open);
    toggle.setAttribute('aria-expanded', String(open));
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && menu.classList.contains('open')) {
      closeMenu();
      toggle.focus();
    }
  });
  document.addEventListener('click', event => {
    if (!header.contains(event.target)) closeMenu();
  });
  menu.querySelectorAll('a').forEach(link => link.addEventListener('click', closeMenu));
  window.matchMedia('(min-width: 851px)').addEventListener('change', closeMenu);

  // A single scheduled frame handles all scroll effects; no animation loop at rest.
  let scheduled = false;
  function updateScroll() {
    const y = window.scrollY;
    const maxScroll = document.documentElement.scrollHeight - window.innerHeight;
    progress.style.transform = `scaleX(${maxScroll > 0 ? y / maxScroll : 0})`;
    let current = 'home';
    sections.forEach(section => {
      if (section.getBoundingClientRect().top <= header.offsetHeight + 110) current = section.id;
    });
    navLinks.forEach(link => {
      const active = link.hash === `#${current}`;
      link.classList.toggle('active', active);
      if (active) link.setAttribute('aria-current', 'location');
      else link.removeAttribute('aria-current');
    });
    scheduled = false;
  }
  function scheduleScroll() {
    if (!scheduled) { scheduled = true; requestAnimationFrame(updateScroll); }
  }
  window.addEventListener('scroll', scheduleScroll, { passive: true });
  window.addEventListener('resize', scheduleScroll);
  motion.addEventListener('change', scheduleScroll);
  updateScroll();

  function chooseSport(sport) {
    dropdown.value = sport;
    dropdown.dispatchEvent(new Event('change'));
    document.getElementById('contact').scrollIntoView({ behavior: motion.matches ? 'instant' : 'smooth' });
    dropdown.focus({ preventScroll: true });
  }
  document.querySelectorAll('.select-sport-btn').forEach(button => {
    button.addEventListener('click', () => chooseSport(button.dataset.sport));
  });
  const specs = {
    Basketball: ['Full and half court layouts with shock-absorbing flooring, breakaway rims, and LED lighting for evening games.', '₱350 / hour'],
    Badminton: ['One regulation vinyl court with anti-glare lighting. Rackets and shuttlecocks are available to rent.', '₱240 / hour'],
    Volleyball: ['Indoor court with adjustable net heights for men, women, and mixed tournaments, plus safety boundary margins.', '₱300 / hour'],
    Pickleball: ['Non-slip playing surface, regulation net, and marked kitchen zone. Rental paddles and balls available.', '₱200 / hour']
  };
  const gallery = [...document.querySelectorAll('.gallery-item')];
  const info = document.getElementById('sport-info-box');
  let selectedCard = null;
  function openSpecs(card) {
    selectedCard = card;
    gallery.forEach(item => {
      item.classList.toggle('selected', item === card);
      item.setAttribute('aria-expanded', String(item === card));
    });
    const sport = card.dataset.sport;
    document.getElementById('info-box-title').textContent = `${sport} Court`;
    document.getElementById('info-box-desc').textContent = specs[sport][0];
    document.getElementById('info-box-rate').textContent = specs[sport][1];
    info.style.display = 'block';
  }
  gallery.forEach(card => {
    card.addEventListener('click', () => openSpecs(card));
    card.addEventListener('keydown', event => {
      if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); openSpecs(card); }
    });
  });
  document.getElementById('info-box-close').addEventListener('click', () => {
    info.style.display = 'none';
    gallery.forEach(card => { card.classList.remove('selected'); card.setAttribute('aria-expanded', 'false'); });
    selectedCard?.focus({ preventScroll: true });
  });
  document.getElementById('info-box-book-btn').addEventListener('click', () => {
    if (selectedCard) chooseSport(selectedCard.dataset.sport);
  });

  const form = document.getElementById('contact-form');
  const phoneInput = document.getElementById('contact-phone');
  const duration = document.getElementById('contact-duration');
  const time = document.getElementById('contact-time');
  const phoneLength = phoneInput.maxLength;
  // Keep phone numbers as text so leading zeroes survive. Sanitize typing,
  // pasting and autofill without blocking navigation keys or keyboard shortcuts.
  phoneInput.addEventListener('input', () => {
    const value = phoneInput.value;
    const digits = value.replace(/[^0-9]/g, '').slice(0, phoneLength);
    if (digits === value) return;
    const start = value.slice(0, phoneInput.selectionStart ?? value.length).replace(/[^0-9]/g, '').length;
    const end = value.slice(0, phoneInput.selectionEnd ?? value.length).replace(/[^0-9]/g, '').length;
    phoneInput.value = digits;
    phoneInput.setSelectionRange(Math.min(start, phoneLength), Math.min(end, phoneLength));
  });
  // Strip formatting before maxlength applies, so a pasted local number
  // such as 0917 123 4567 keeps all eleven digits.
  phoneInput.addEventListener('paste', event => {
    if (!event.clipboardData) return;
    event.preventDefault();
    const start = phoneInput.selectionStart ?? phoneInput.value.length;
    const end = phoneInput.selectionEnd ?? start;
    const available = phoneLength - (phoneInput.value.length - (end - start));
    const digits = event.clipboardData.getData('text').replace(/[^0-9]/g, '').slice(0, Math.max(0, available));
    phoneInput.setRangeText(digits, start, end, 'end');
    phoneInput.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const feedback = document.getElementById('form-feedback');
  const tracker = createReceiptTracker();
  const dateInput = document.getElementById('contact-date');
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date());
  dateInput.min = ['year', 'month', 'day'].map(type => today.find(part => part.type === type).value).join('-');
  if (!dateInput.value) dateInput.value = dateInput.min;
  time.step = 1800;
  const updateTimeRange = () => {
    const weekend = [0, 6].includes(new Date(`${dateInput.value}T00:00:00Z`).getUTCDay());
    time.min = weekend ? '05:30' : '06:00';
    time.max = weekend ? '22:30' : '22:00';
  };
  updateTimeRange();
  dateInput.addEventListener('change', updateTimeRange);
  const updateBookingFields = () => {
    const scheduled = ['Basketball', 'Badminton', 'Volleyball', 'Pickleball'].includes(dropdown.value);
    dateInput.required = scheduled;
    time.required = scheduled;
    duration.required = scheduled;
    document.querySelectorAll('[data-schedule-required]').forEach(marker => { marker.hidden = !scheduled; });
  };
  dropdown.addEventListener('change', updateBookingFields);
  updateBookingFields();
  const availabilityList = document.getElementById('availability-list');
  const availabilityNext = document.getElementById('availability-next');
  let availabilityBookings = [];
  const sports = ['Basketball', 'Badminton', 'Volleyball', 'Pickleball'];
  const toMinutes = value => { const [h, m] = value.split(':').map(Number); return h * 60 + m; };
  const clockLabel = mins => new Date(`2000-01-01T${String(Math.floor(mins / 60) % 24).padStart(2, '0')}:${String(mins % 60).padStart(2, '0')}:00`).toLocaleTimeString('en-PH', { hour: 'numeric', minute: '2-digit' });
  const openingWindow = () => [0, 6].includes(new Date(`${dateInput.value}T00:00:00Z`).getUTCDay()) ? [330, 1350] : [360, 1320];
  const clashes = (sport, at, length) => availabilityBookings.some(b => b.sport === sport && b.time && at < toMinutes(b.time) + Number(b.duration) * 60 && at + length > toMinutes(b.time));
  const hasOneHourSlot = (sport, bookings) => {
    const [opens, closes] = openingWindow();
    for (let at = opens; at + 60 <= closes; at += 30) {
      if (!clashes(sport, at, 60)) return true;
    }
    return false;
  };
  function drawAvailability() {
    const chosen = dropdown.value, start = time.value ? toMinutes(time.value) : null, length = Number(duration.value) * 60;
    document.querySelectorAll('[data-court-status]').forEach(el => {
      const sport = el.dataset.courtStatus, bookings = availabilityBookings.filter(b => b.sport === sport);
      const busy = chosen === sport && start !== null ? clashes(sport, start, length) : !hasOneHourSlot(sport, bookings);
      const label = busy ? 'Fully reserved' : bookings.length ? 'Available · some times reserved' : 'Available';
      el.classList.remove('is-unavailable');
      el.classList.toggle('is-booked', busy);
      el.innerHTML = `<span class="availability-dot" aria-hidden="true"></span>${busy ? (chosen === sport && start !== null ? 'Reserved at selected time' : label) : label}${bookings.length && !(chosen === sport && start !== null) ? ` · ${bookings.map(b => `${clockLabel(toMinutes(b.time))}–${clockLabel(toMinutes(b.time)+Number(b.duration)*60)}`).join(', ')}` : ''}`;
    });
    availabilityList.innerHTML = sports.map(sport => {
      const bookings = availabilityBookings.filter(b => b.sport === sport).sort((a,b) => a.time.localeCompare(b.time));
      const busy = chosen === sport && start !== null ? clashes(sport, start, length) : !hasOneHourSlot(sport, bookings);
      const [opens, closes] = openingWindow();
      let next = null;
      if (chosen === sport && start !== null && busy) for (let n = Math.max(opens, Math.ceil(start/30)*30); n+length<=closes; n+=30) {
        if (!clashes(sport, n, length)) { next=n; break; }
      }
      const booked = bookings.map(b => `<li><span class="availability-dot is-booked"></span>${clockLabel(toMinutes(b.time))}–${clockLabel(toMinutes(b.time)+Number(b.duration)*60)} <small>Reserved</small></li>`).join('') || '<li class="schedule-empty">No reservations for this date.</li>';
      const state = busy ? (chosen === sport && start !== null ? 'Reserved at selected time' : 'Fully reserved') : bookings.length ? 'Available · some times reserved' : 'Available';
      return `<article class="schedule-sport"><p class="schedule-status ${busy?'is-booked':''}"><span class="availability-dot ${busy?'is-booked':''}"></span><strong>${sport} Court</strong> · ${state}</p><ul>${booked}</ul>${next === null ? '' : `<button class="suggested-slot" type="button" data-start="${String(Math.floor(next/60)).padStart(2,'0')}:${String(next%60).padStart(2,'0')}">Reserve next available · ${clockLabel(next)}</button>`}</article>`;
    }).join('');
    if (availabilityNext && !(chosen && start !== null && clashes(chosen,start))) availabilityNext.textContent = '';
  }
  async function loadAvailability() {
    if (!dateInput.value) return;
    try { const r = await fetch(`/api/availability?date=${encodeURIComponent(dateInput.value)}`, {cache:'no-store'}); if (!r.ok) throw Error(); availabilityBookings = (await r.json()).bookings || []; drawAvailability(); }
    catch {
      availabilityList.textContent = 'Availability is temporarily unavailable. Please try again.';
      document.querySelectorAll('[data-court-status]').forEach(el => {
        el.classList.remove('is-booked');
        el.classList.add('is-unavailable');
        el.textContent = 'Availability unavailable';
      });
    }
  }
  availabilityList.addEventListener('click', event => { const button=event.target.closest('.suggested-slot'); if(button){time.value=button.dataset.start;time.dispatchEvent(new Event('change',{bubbles:true}));} });
  loadAvailability();
  setInterval(() => { if (!document.hidden) loadAvailability(); }, 15000);
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (!form.reportValidity()) return;
    const values = Object.fromEntries(new FormData(form));
    const submitBtn = form.querySelector('button[type="submit"]');
    if (submitBtn.disabled) return;
    submitBtn.disabled = true;
    submitBtn.textContent = 'Sending…';
    feedback.replaceChildren();
    try {
      const { data: authData } = authClient ? await authClient.auth.getSession() : { data: { session: null } };
      const accessToken = authData.session?.access_token;
      const response = await fetch('/api/requests', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}) },
        body: JSON.stringify(values),
        signal: AbortSignal.timeout(20000),
      });
      const result = await response.json();
      if (response.status === 409 && result.conflict) {
        const next = result.next_available;
        const display = value => new Date(`2000-01-01T${value}:00`).toLocaleTimeString('en-PH', { hour: 'numeric', minute: '2-digit' });
        const nextDateLabel = next ? new Date(`${next.date}T12:00:00`).toLocaleDateString('en-PH', { dateStyle: 'medium' }) : '';
        feedback.textContent = `${result.message} ${next ? `Next available: ${nextDateLabel}, ${display(next.time)} for ${next.duration} hour${next.duration === 1 ? '' : 's'}.` : result.availability_lookup_failed ? 'The next opening could not be loaded. Refresh the schedule to try again.' : 'No opening was found in the next 90 days.'}`;
        feedback.className = 'form-feedback is-conflict';
        if (next) {
          availabilityNext.textContent = `Next ${dropdown.value} opening: ${nextDateLabel} at ${display(next.time)}.`;
          const chooseNext = document.createElement('button');
          chooseNext.type = 'button';
          chooseNext.className = 'suggested-slot';
          chooseNext.textContent = 'Use this date and time';
          chooseNext.addEventListener('click', () => {
            dateInput.value = next.date;
            time.value = next.time;
            dateInput.dispatchEvent(new Event('change', { bubbles: true }));
          });
          feedback.append(chooseNext);
        }
        await loadAvailability();
        return;
      }
      if (response.status === 422) {
        const errors = result.errors && typeof result.errors === 'object' ? result.errors : {};
        const messages = Object.values(errors).flat().filter(message => typeof message === 'string');
        feedback.textContent = messages.join(' ') || 'Please check your inquiry details and try again.';
        const field = form.elements.namedItem(Object.keys(errors)[0] || '');
        if (field instanceof HTMLElement) field.focus();
        return;
      }
      if (!response.ok || !result.success || !result.data || !result.tracking_token) {
        throw new Error('Submission failed');
      }
      tracker.add(result.data, result.tracking_token);
      const submittedDate = values.date;
      form.reset();
      if (submittedDate) dateInput.value = submittedDate;
      updateBookingFields();
      updateSession();
      await loadAvailability();
    } catch {
      feedback.textContent = 'Unable to confirm submission. Please contact us before trying again.';
      feedback.className = 'form-feedback';
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = 'Send inquiry ↗';
    }
  });
  // Filters retain ordinary buttons and expose the selected state to assistive tech.
  const filters = [...document.querySelectorAll('[data-filter]')];
  const courts = [...document.querySelectorAll('.sport-card')];
  filters.forEach(button => button.addEventListener('click', () => {
    filters.forEach(item => {
      const selected = item === button;
      item.classList.toggle('active', selected);
      item.setAttribute('aria-pressed', String(selected));
    });
    courts.forEach(card => {
      card.hidden = button.dataset.filter !== 'All courts' && card.querySelector('h3').textContent !== button.dataset.filter;
      if (!card.hidden) card.classList.add('visible');
    });
    document.getElementById('filter-status').textContent = button.dataset.filter === 'All courts' ? 'Showing all four courts.' : `Showing ${button.dataset.filter}.`;
  }));

  const rates = { Basketball: 350, Badminton: 240, Volleyball: 300, Pickleball: 200 };
  function updateSession() {
    const sport = dropdown.value;
    const hours = Number(duration.value);
    const hourlyRate = rates[sport];
    document.getElementById('session-sport').textContent = sport || 'Choose your court';
    const parts = [`${hours} ${hours === 1 ? 'hour' : 'hours'}`];
    if (dateInput.value) {
      const date = new Date(`${dateInput.value}T12:00:00`);
      parts.push(date.toLocaleDateString('en-PH', { month: 'short', day: 'numeric', year: 'numeric' }));
    }
    if (time.value) {
      const [hour, minute] = time.value.split(':').map(Number);
      const end = ((hour * 60 + minute + hours * 60) % 1440);
      parts.push(`${time.value}–${String(Math.floor(end / 60)).padStart(2, '0')}:${String(end % 60).padStart(2, '0')}`);
    }
    document.getElementById('session-detail').textContent = sport ? parts.join(' · ') : 'Select a sport and duration to see an estimate.';
    document.getElementById('session-price').textContent = hourlyRate ? `₱${(hourlyRate * hours).toLocaleString('en-PH')}` : 'Let’s make time to play.';
  }
  [dropdown, duration, dateInput, time].forEach(input => input.addEventListener('change', () => {
    updateSession();
    if (dateInput.value) loadAvailability();
  }));
  updateSession();
  // Stale prepared messages are removed as soon as the visitor edits their inquiry.
  form.addEventListener('input', () => {
    feedback.replaceChildren();
    feedback.className = 'form-feedback';
  });
});

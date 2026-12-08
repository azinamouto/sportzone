const rules = [
  { label: 'At least 12 characters', test: value => value.length >= 12 },
  { label: 'At least 1 uppercase letter (A–Z)', test: value => /[A-Z]/.test(value) },
  { label: 'At least 1 lowercase letter (a–z)', test: value => /[a-z]/.test(value) },
  { label: 'At least 1 number (0–9)', test: value => /[0-9]/.test(value) },
  { label: 'At least 1 symbol, such as !, @, or #', test: value => /[^\p{L}\p{N}\s]/u.test(value) },
];

export function meetsPasswordRules(value) { return rules.every(rule => rule.test(value)); }

export function attachPasswordControls(form) {
  const input = form.querySelector('[data-password]') || form.querySelector('input[type="password"]');
  if (!input) return;
  const checks = [...form.querySelectorAll('[data-password-rule]')];
  const show = form.querySelector('[data-password-show]');
  const suggest = form.querySelector('[data-password-suggest]');
  const update = () => checks.forEach((item, index) => {
    const valid = rules[index].test(input.value);
    item.classList.toggle('is-valid', valid);
    item.querySelector('[data-check]').textContent = valid ? '✓' : '○';
    item.setAttribute('aria-label', `${rules[index].label}: ${valid ? 'met' : 'not met'}`);
  });
  input.addEventListener('input', update);
  show?.addEventListener('click', () => {
    const visible = input.type === 'password';
    input.type = visible ? 'text' : 'password';
    show.textContent = visible ? 'Hide' : 'Show';
    show.setAttribute('aria-pressed', String(visible));
  });
  suggest?.addEventListener('click', () => {
    const groups = ['ABCDEFGHJKLMNPQRSTUVWXYZ', 'abcdefghijkmnopqrstuvwxyz', '23456789', '!@#$%^&*()-_=+'];
    const all = groups.join('');
    const random = max => {
      const range = 0x100000000 - (0x100000000 % max);
      let number;
      do { number = crypto.getRandomValues(new Uint32Array(1))[0]; } while (number >= range);
      return number % max;
    };
    const chars = groups.map(group => group[random(group.length)]);
    while (chars.length < 20) chars.push(all[random(all.length)]);
    for (let index = chars.length - 1; index > 0; index--) {
      const swap = random(index + 1);
      [chars[index], chars[swap]] = [chars[swap], chars[index]];
    }
    input.value = chars.join('');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.focus();
  });
  update();
}

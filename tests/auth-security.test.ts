import assert from 'node:assert/strict';
import { test } from 'node:test';

process.env.DOTENV_CONFIG_PATH = '__auth_security_test_no_env__';
process.env.NODE_ENV = 'test';
for (const key of ['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'SUPABASE_ANON_KEY', 'VERCEL']) delete process.env[key];
const { isStrongPassword } = await import('../server/services/passwordPolicy.ts');
const { authTestHelpers } = await import('../server/controllers/AuthController.ts');

const request = (ip: string) => ({ ip, socket: { remoteAddress: ip } }) as any;

test('server password validation requires every rule', () => {
  for (const password of ['Short1!', 'alllowercase123!', 'ALLUPPER123!', 'NoDigits!aaaaaa', 'NoSymbol123456']) {
    assert.equal(isStrongPassword(password), false, password);
  }
  for (const password of ['LongPassword1!', '🌟Abcdefghij1']) {
    assert.equal(isStrongPassword(password), true, password);
  }
});

test('repeated login attempts are limited per account and per IP without storing email', () => {
  authTestHelpers.clearLoginFailures();
  const ip = request('192.0.2.40');
  for (let attempt = 0; attempt < 8; attempt++) authTestHelpers.recordLoginFailure(ip, 'person@example.invalid');
  assert.equal(authTestHelpers.loginBlocked(ip, 'person@example.invalid'), true);
  assert.equal(authTestHelpers.loginBlocked(request('192.0.2.41'), 'person@example.invalid'), true);
  assert.equal(authTestHelpers.loginBlocked(ip, 'different@example.invalid'), false);
  const storedKeys = [...authTestHelpers.loginFailures.keys()];
  assert.equal(storedKeys.some(key => key.includes('person@example.invalid')), false);
  authTestHelpers.clearLoginFailures();
  for (let email = 0; email < 5; email++) {
    for (let attempt = 0; attempt < 8; attempt++) authTestHelpers.recordLoginFailure(ip, `person${email}@example.invalid`);
  }
  assert.equal(authTestHelpers.loginBlocked(ip, 'other@example.invalid'), true);
  authTestHelpers.clearLoginFailures();
});

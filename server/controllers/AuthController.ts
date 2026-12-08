import { createHash } from 'node:crypto';
import type { Request, Response, NextFunction } from 'express';
import { supabaseAuthClient, supabaseClient } from '../services/supabase.ts';
import { isStrongPassword } from '../services/passwordPolicy.ts';
import { Sessions } from '../services/sessions.ts';
import { AdminConfigurationError, getAdminAccounts, passwordMatches, publicAdmin, sessionAccount } from '../services/adminAccounts.ts';

const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const MAX_LOGIN_FAILURES = 8;
const MAX_LOGIN_FAILURES_PER_IP = 40;
const loginFailures = new Map<string, { count: number; resetAt: number }>();
type AuthContext = { user: any; claims: Record<string, any>; testAccount?: boolean };
const legacyTestAuth = () => process.env.NODE_ENV === 'test' && !supabaseAuthClient;

function adminEmails() {
  const configured = [process.env.ADMIN_EMAIL || '', ...(process.env.ADMIN_EMAILS || '').split(',')];
  return new Set(configured.map(email => email.trim().toLowerCase()).filter(Boolean));
}

function safeClaims(token: string): Record<string, any> {
  try {
    const payload = token.split('.')[1];
    return payload ? JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) : {};
  } catch { return {}; }
}

function authToken(req: Request) {
  const header = req.get('Authorization') || '';
  return header.startsWith('Bearer ') ? header.slice(7).trim() : '';
}

async function getAuthContext(req: Request): Promise<AuthContext | null> {
  const token = authToken(req);
  if (legacyTestAuth()) {
    if (!token || !await Sessions.has(token)) return null;
    const account = sessionAccount(token);
    return account ? { user: account, claims: { aal: 'aal2' }, testAccount: true } : null;
  }
  if (!token || !supabaseClient) return null;
  // getUser verifies the signed token against Supabase Auth before we trust its claims.
  const { data, error } = await supabaseClient.auth.getUser(token);
  if (error || !data.user || !data.user.email_confirmed_at) return null;
  return { user: data.user, claims: safeClaims(token) };
}

function limiterKeys(req: Request, email: string) {
  const address = req.ip || req.socket.remoteAddress || 'unknown';
  return {
    ip: createHash('sha256').update(address).digest('hex'),
    account: createHash('sha256').update(email).digest('hex'),
  };
}

function loginBlocked(req: Request, email: string) {
  const keys = limiterKeys(req, email);
  const now = Date.now();
  const ipEntry = loginFailures.get(keys.ip);
  const accountEntry = loginFailures.get(keys.account);
  if (ipEntry?.resetAt && ipEntry.resetAt <= now) loginFailures.delete(keys.ip);
  if (accountEntry?.resetAt && accountEntry.resetAt <= now) loginFailures.delete(keys.account);
  return Boolean((ipEntry && ipEntry.resetAt > now && ipEntry.count >= MAX_LOGIN_FAILURES_PER_IP)
    || (accountEntry && accountEntry.resetAt > now && accountEntry.count >= MAX_LOGIN_FAILURES));
}

function recordLoginFailure(req: Request, email: string) {
  const now = Date.now();
  const keys = limiterKeys(req, email);
  for (const key of [keys.ip, keys.account]) {
    const current = loginFailures.get(key);
    const entry = !current || current.resetAt <= now ? { count: 0, resetAt: now + LOGIN_WINDOW_MS } : current;
    entry.count += 1;
    loginFailures.set(key, entry);
  }
  if (loginFailures.size > 1000) {
    for (const [key, entry] of loginFailures) if (entry.resetAt <= now) loginFailures.delete(key);
  }
}

function clearLoginFailures(req: Request, email: string) {
  loginFailures.delete(limiterKeys(req, email).account);
}

function accountRedirect(mode: string) {
  const configured = process.env.APP_URL?.trim().replace(/\/$/, '');
  const origin = configured || (process.env.NODE_ENV === 'production' ? '' : 'http://localhost:3006');
  if (!origin) throw new Error('APP_URL is required for Supabase Auth redirects.');
  return `${origin}/account?mode=${encodeURIComponent(mode)}`;
}

export class AuthController {
  /** Supabase Auth sign-in with per-IP/email throttling and a generic failure. */
  static async login(req: Request, res: Response) {
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    if (legacyTestAuth()) {
      try {
        const accounts = getAdminAccounts();
        if (!accounts.length) return res.status(503).json({ success: false, message: 'Admin credentials are not configured.' });
        if (!email || !password) return res.status(400).json({ success: false, message: 'Email and password are required' });
        const account = accounts.find(item => item.email === email);
        if (!account || !passwordMatches(password, account.password)) return res.status(401).json({ success: false, message: 'Invalid credentials. Please check your admin email and password.' });
        try {
          const token = await Sessions.create(account.email);
          return res.json({ success: true, message: 'Admin login successful', token, user: publicAdmin(account) });
        } catch {
          return res.status(503).json({ success: false, message: 'Unable to create an admin session. Please try again later.' });
        }
      } catch (error) {
        if (error instanceof AdminConfigurationError) return res.status(503).json({ success: false, message: 'Admin credentials are not configured correctly.' });
        return res.status(503).json({ success: false, message: 'Admin login is temporarily unavailable.' });
      }
    }
    if (!email || !password) return res.status(401).json({ success: false, message: 'Email or password is incorrect.' });
    if (loginBlocked(req, email)) {
      res.setHeader('Retry-After', String(Math.ceil(LOGIN_WINDOW_MS / 1000)));
      return res.status(429).json({ success: false, message: 'Email or password is incorrect.' });
    }
    if (!supabaseAuthClient) return res.status(503).json({ success: false, message: 'Sign-in is temporarily unavailable.' });

    try {
      const { data, error } = await supabaseAuthClient.auth.signInWithPassword({ email, password });
      if (error || !data.user || !data.session || !data.user.email_confirmed_at) {
        recordLoginFailure(req, email);
        return res.status(401).json({ success: false, message: 'Email or password is incorrect.' });
      }
      clearLoginFailures(req, email);
      return res.json({
        success: true,
        session: data.session,
        user: { id: data.user.id, email: data.user.email, is_admin: adminEmails().has(email) },
      });
    } catch {
      return res.status(503).json({ success: false, message: 'Sign-in is temporarily unavailable.' });
    }
  }

  static async signUp(req: Request, res: Response) {
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const password = req.body?.password;
    if (!/^\S+@\S+\.\S+$/.test(email)) return res.status(422).json({ success: false, message: 'Enter a valid email address.' });
    if (!isStrongPassword(password)) return res.status(422).json({ success: false, message: 'Choose a password that meets every requirement.' });
    if (!supabaseAuthClient) return res.status(503).json({ success: false, message: 'Account creation is temporarily unavailable.' });
    try {
      const { error } = await supabaseAuthClient.auth.signUp({
        email, password,
        options: { emailRedirectTo: accountRedirect('login') },
      });
      if (error) return res.status(422).json({ success: false, message: 'Unable to create this account. Check the email and try again.' });
      return res.status(202).json({ success: true, message: 'Check your email for a verification link.' });
    } catch {
      return res.status(503).json({ success: false, message: 'Account creation is temporarily unavailable.' });
    }
  }

  static async requestPasswordReset(req: Request, res: Response) {
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    if (!/^\S+@\S+\.\S+$/.test(email)) return res.status(422).json({ success: false, message: 'Enter a valid email address.' });
    if (!supabaseAuthClient) return res.status(503).json({ success: false, message: 'Password reset is temporarily unavailable.' });
    try {
      await supabaseAuthClient.auth.resetPasswordForEmail(email, { redirectTo: accountRedirect('reset') });
      return res.json({ success: true, message: 'If an account exists for that email, a reset link is on its way.' });
    } catch {
      return res.status(503).json({ success: false, message: 'Password reset is temporarily unavailable.' });
    }
  }

  static async updatePassword(req: Request, res: Response) {
    const password = req.body?.password;
    if (!isStrongPassword(password)) return res.status(422).json({ success: false, message: 'Choose a password that meets every requirement.' });
    const context = await getAuthContext(req);
    if (!context) return res.status(401).json({ success: false, message: 'This reset link has expired. Request a new one.' });
    if (!supabaseClient) return res.status(503).json({ success: false, message: 'Password reset is temporarily unavailable.' });
    const { error } = await supabaseClient.auth.admin.updateUserById(context.user.id, { password });
    if (error) return res.status(503).json({ success: false, message: 'Password reset is temporarily unavailable.' });
    return res.json({ success: true, message: 'Password updated. Sign in with your new password.' });
  }

  static async me(req: Request, res: Response, next: NextFunction) {
    try {
      const context = await getAuthContext(req);
      if (!context) return res.status(401).json({ success: false, authenticated: false });
      if (context.testAccount) return res.json({ success: true, authenticated: true, user: publicAdmin(context.user) });
      const isAdmin = adminEmails().has(String(context.user.email || '').toLowerCase());
      return res.json({ success: true, authenticated: true, user: {
        id: context.user.id, email: context.user.email, is_admin: isAdmin,
        aal: context.claims.aal || 'aal1',
      } });
    } catch (error) { next(error); }
  }

  static async logout(req: Request, res: Response) {
    if (legacyTestAuth()) {
      const token = authToken(req);
      if (token) await Sessions.delete(token);
    }
    return res.json({ success: true });
  }

  static async optionalUser(req: Request, res: Response, next: NextFunction) {
    if (!authToken(req)) return next();
    try {
      const context = await getAuthContext(req);
      if (!context) return res.status(401).json({ success: false, message: 'Sign in again to continue.' });
      res.locals.authUser = context.user;
      return next();
    } catch { return res.status(401).json({ success: false, message: 'Sign in again to continue.' }); }
  }

  static async requireUser(req: Request, res: Response, next: NextFunction) {
    try {
      const context = await getAuthContext(req);
      if (!context) return res.status(401).json({ success: false, message: 'Sign in to view your inquiries.' });
      res.locals.authUser = context.user;
      return next();
    } catch { return res.status(401).json({ success: false, message: 'Sign in to view your inquiries.' }); }
  }

  static async requireAdmin(req: Request, res: Response, next: NextFunction) {
    try {
      const context = await getAuthContext(req);
      if (!context) return res.status(401).json({ success: false, message: 'Sign in with a verified admin account.' });
      const email = String(context.user.email || '').toLowerCase();
      if (!context.testAccount && !adminEmails().has(email)) return res.status(403).json({ success: false, message: 'Admin access is required.' });
      if (context.claims.aal !== 'aal2') return res.status(403).json({ success: false, mfa_required: true, message: 'Complete admin two-factor verification to continue.' });
      res.locals.authUser = context.user;
      return next();
    } catch { return res.status(401).json({ success: false, message: 'Sign in again to continue.' }); }
  }
}

export const authTestHelpers = { loginFailures, loginBlocked, recordLoginFailure, limiterKeys, clearLoginFailures: () => loginFailures.clear() };

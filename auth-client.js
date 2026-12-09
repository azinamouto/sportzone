import { createClient } from '@supabase/supabase-js';
import { normalizeSupabaseUrl } from './supabase-url.js';

const url = normalizeSupabaseUrl(import.meta.env.VITE_SUPABASE_URL);
const key = import.meta.env.VITE_SUPABASE_ANON_KEY || '';

export const authClient = url && key ? createClient(url, key, {
  auth: { autoRefreshToken: true, persistSession: true, detectSessionInUrl: true, flowType: 'pkce' },
}) : null;

export async function setAuthSession(session) {
  if (!authClient || !session?.access_token || !session?.refresh_token) throw new Error('Supabase Auth is not configured.');
  const { error } = await authClient.auth.setSession({ access_token: session.access_token, refresh_token: session.refresh_token });
  if (error) throw error;
}

export async function accountHeaders() {
  if (!authClient) return { 'Content-Type': 'application/json' };
  const { data } = await authClient.auth.getSession();
  return { 'Content-Type': 'application/json', ...(data.session?.access_token ? { Authorization: `Bearer ${data.session.access_token}` } : {}) };
}

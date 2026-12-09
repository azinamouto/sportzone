/**
 * Accept either a Supabase project URL or its REST endpoint URL and return the
 * project root expected by supabase-js.
 */
export function normalizeSupabaseUrl(value) {
  return String(value || '')
    .trim()
    .replace(/\/rest\/v1\/?$/i, '')
    .replace(/\/+$/, '');
}

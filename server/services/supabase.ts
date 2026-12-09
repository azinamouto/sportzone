import 'dotenv/config';
import { createClient, SupabaseClient } from '@supabase/supabase-js';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { BookingRequest, CreateBookingDTO, UpdateBookingDTO } from '../types/booking.ts';
import { normalizeSupabaseUrl } from '../../supabase-url.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.resolve(__dirname, '../../data');
const DATA_FILE = path.join(DATA_DIR, 'booking_requests.json');

const supabaseUrl = normalizeSupabaseUrl(process.env.SUPABASE_URL);
const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const supabaseAnonKey = process.env.SUPABASE_ANON_KEY || '';

function paymentConflict(error: any) {
  if (error?.code === '23503' && String(error.message).includes('payments')) {
    throw Object.assign(new Error('Bookings with payment history cannot be deleted.'), { code: 'PAYMENT_CONFLICT' });
  }
  if (error?.code === 'P0001' && /payment|checkout/i.test(error.message || '')) {
    throw Object.assign(new Error('Resolve the payment first: cancel unpaid checkout or refund a paid transaction before changing this booking.'), { code: 'PAYMENT_CONFLICT' });
  }
}

export let supabaseClient: SupabaseClient | null = null;
export let supabaseAuthClient: SupabaseClient | null = null;
const SPORT_COURTS = ['Basketball', 'Badminton', 'Volleyball', 'Pickleball'] as const;
if (supabaseUrl && supabaseKey) {
  try {
    supabaseClient = createClient(supabaseUrl, supabaseKey);
    console.log('[Sports Zone] Supabase client initialized with URL:', supabaseUrl);
  } catch (err) {
    console.warn('[Sports Zone] Failed to initialize Supabase client:', err);
  }
} else if (supabaseUrl) {
  console.error('[Sports Zone] SUPABASE_URL is set but SUPABASE_SERVICE_ROLE_KEY is missing; database operations will fail closed.');
}
if (supabaseUrl && supabaseAnonKey) {
  try {
    supabaseAuthClient = createClient(supabaseUrl, supabaseAnonKey, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    });
  } catch {
    console.warn('[Sports Zone] Supabase Auth client could not be initialized.');
  }
}

// Ensure local persistence data file exists
function ensureLocalStore(): BookingRequest[] {
  if (supabaseUrl && !supabaseClient) {
    throw new Error('Supabase is configured without a valid server service role key. Set SUPABASE_SERVICE_ROLE_KEY.');
  }
  if (process.env.PAYMENTS_ENABLED === 'true') {
    throw new Error('Payments require Supabase. Local booking fallback is disabled to keep financial records consistent.');
  }
  if (process.env.VERCEL) {
    throw new Error('Booking storage unavailable. Configure Supabase and run supabase-schema.sql.');
  }
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    if (!fs.existsSync(DATA_FILE)) {
      fs.writeFileSync(DATA_FILE, '[]', 'utf-8');
      return [];
    }
    const raw = fs.readFileSync(DATA_FILE, 'utf-8');
    return JSON.parse(raw);
  } catch (error) {
    console.error('[Sports Zone] Error reading local store:', error);
    throw error;
  }
}

function writeLocalStore(items: BookingRequest[]) {
  if (process.env.VERCEL) {
    throw new Error('Local booking storage is not supported on Vercel.');
  }
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    fs.writeFileSync(DATA_FILE, JSON.stringify(items, null, 2), 'utf-8');
  } catch (error) {
    console.error('[Sports Zone] Error writing local store:', error);
    throw error;
  }
}

function calculateEstimatedPrice(sport: string, duration: number): number {
  const hourlyRates: Record<string, number> = {
    Basketball: 350,
    Badminton: 240,
    Volleyball: 300,
    Pickleball: 200,
    'General Inquiry': 0,
  };
  const rate = hourlyRates[sport] ?? 250;
  return Math.round(rate * (duration || 1));
}

export const StorageService = {
  isSupabaseConfigured(): boolean {
    return !!supabaseClient;
  },

  async getAll(): Promise<BookingRequest[]> {
    if (supabaseClient) {
      try {
        const { data, error } = await supabaseClient
          .from('booking_requests')
          .select('*')
          .order('created_at', { ascending: false });

        if (!error && data) {
          return data as BookingRequest[];
        }
        throw error || new Error('Supabase did not return booking requests.');
      } catch (err) {
        console.warn('[Sports Zone] Supabase select error:', err);
        throw err;
      }
    }
    const items = ensureLocalStore();
    return items.sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
  },

  async getById(id: string): Promise<BookingRequest | null> {
    if (supabaseClient) {
      try {
        const { data, error } = await supabaseClient
          .from('booking_requests')
          .select('*')
          .eq('id', id)
          .maybeSingle();

        if (error) throw error;
        return data as BookingRequest | null;
      } catch (err) {
        console.warn('[Sports Zone] Supabase getById error:', err);
        throw err;
      }
    }
    const items = ensureLocalStore();
    return items.find(item => item.id === id) || null;
  },

  async getOwnedByUser(userId: string): Promise<Partial<BookingRequest>[]> {
    if (supabaseClient) {
      const { data, error } = await supabaseClient.from('booking_requests')
        .select('id,name,phone,email,sport,date,time,duration,message,status,court_assigned,estimated_price,created_at,updated_at,payment_method,decline_reason')
        .eq('user_id', userId).order('created_at', { ascending: false });
      if (error) throw error;
      return (data || []) as Partial<BookingRequest>[];
    }
    if (process.env.VERCEL || process.env.PAYMENTS_ENABLED === 'true') throw new Error('Supabase is required for account inquiries.');
    return ensureLocalStore().filter(item => item.user_id === userId).map(({ admin_notes: _admin, tracking_token_hash: _token, ...item }) => item);
  },

  async getAccountInquiries(userId: string, inquiryId?: string) {
    if (!supabaseClient && (process.env.VERCEL || process.env.PAYMENTS_ENABLED === 'true')) {
      throw new Error('Supabase is required for account inquiries.');
    }
    const bookings = await this.getOwnedByUser(userId);
    const selected = inquiryId ? bookings.filter(booking => booking.id === inquiryId) : bookings;
    if (inquiryId && !selected.length) return null;
    if (!supabaseClient) return selected.map(booking => ({ ...booking, receipts: [] }));
    const ids = selected.map(booking => booking.id!).filter(Boolean);
    if (!ids.length) return [];
    const { data, error } = await supabaseClient.from('booking_notification_receipts')
      .select('id,booking_id,updated_status,court_assigned,message_to_enquirer,body,sms_status,email_status,created_at,updated_at')
      .in('booking_id', ids).order('created_at', { ascending: false });
    if (error) throw error;
    return selected.map(booking => ({ ...booking, receipts: (data || []).filter(receipt => receipt.booking_id === booking.id) }));
  },

  async getAvailability(date: string) {
    if (supabaseClient) {
      const { data, error } = await supabaseClient.from('booking_requests').select('sport,date,time,duration,status')
        .in('sport', [...SPORT_COURTS]).eq('date', date).not('time', 'is', null).in('status', ['confirmed', 'completed']);
      if (error) throw error;
      return (data || []) as Pick<BookingRequest, 'sport' | 'date' | 'time' | 'duration' | 'status'>[];
    }
    return ensureLocalStore().filter(b => b.date === date && !!b.time && SPORT_COURTS.includes(b.sport as any) && ['confirmed', 'completed'].includes(b.status));
  },

  async getAvailabilityRange(fromDate: string, throughDate: string) {
    if (supabaseClient) {
      const { data, error } = await supabaseClient.from('booking_requests').select('sport,date,time,duration,status')
        .in('sport', [...SPORT_COURTS]).gte('date', fromDate).lte('date', throughDate).not('time', 'is', null).in('status', ['confirmed', 'completed']);
      if (error) throw error;
      return (data || []) as Pick<BookingRequest, 'sport' | 'date' | 'time' | 'duration' | 'status'>[];
    }
    return ensureLocalStore().filter(b => !!b.date && b.date >= fromDate && b.date <= throughDate && !!b.time && SPORT_COURTS.includes(b.sport as any) && ['confirmed', 'completed'].includes(b.status));
  },

  async createCourtBooking(dto: CreateBookingDTO): Promise<{ booking?: BookingRequest; conflict?: boolean }> {
    const duration = Number(dto.duration);
    const base = {
      id: `SZ-${Date.now().toString(36).toUpperCase()}-${Math.floor(100 + Math.random() * 900)}`,
      tracking_token_hash: dto.tracking_token_hash, name: dto.name.trim(), phone: dto.phone.trim(),
      user_id: dto.user_id || null,
      email: dto.email?.trim() || undefined, sport: dto.sport, date: dto.date, time: dto.time,
      duration, message: dto.message?.trim() || undefined, status: 'confirmed' as const, admin_notes: '', decline_reason: '',
      court_assigned: `Main ${dto.sport} Court`, estimated_price: calculateEstimatedPrice(dto.sport, duration),
      created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
    } satisfies BookingRequest;
    if (supabaseClient) {
      const { data, error } = await supabaseClient.rpc('create_court_booking', { p_booking: base });
      if (error) throw error;
      if (!data?.success) return { conflict: true };
      return { booking: data.booking as BookingRequest };
    }
    // Serialize local-file bookings within this server process.
    return withLocalBookingLock(async () => {
      const items = ensureLocalStore();
      const start = minutes(dto.time!);
      const end = start + duration * 60;
      const conflict = items.some(b => b.sport === dto.sport && b.date === dto.date &&
        ['confirmed', 'completed'].includes(b.status) && b.time &&
        start < minutes(b.time) + Number(b.duration) * 60 && end > minutes(b.time));
      if (conflict) return { conflict: true };
      items.unshift(base); writeLocalStore(items); return { booking: base };
    });
  },

  async create(dto: CreateBookingDTO): Promise<BookingRequest> {
    const durationNum = parseFloat(String(dto.duration || 1)) || 1;
    const now = new Date().toISOString();
    const id = `SZ-${Date.now().toString(36).toUpperCase()}-${Math.floor(100 + Math.random() * 900)}`;

    const newRequest: BookingRequest = {
      id,
      tracking_token_hash: dto.tracking_token_hash,
      user_id: dto.user_id || null,
      name: dto.name.trim(),
      phone: dto.phone.trim(),
      email: dto.email ? dto.email.trim() : undefined,
      sport: dto.sport,
      date: dto.date || undefined,
      time: dto.time || undefined,
      duration: durationNum,
      message: dto.message ? dto.message.trim() : undefined,
      status: 'pending',
      admin_notes: '',
      court_assigned: '',
      estimated_price: calculateEstimatedPrice(dto.sport, durationNum),
      created_at: now,
      updated_at: now,
    };

    if (supabaseClient) {
      try {
        const { data, error } = await supabaseClient
          .from('booking_requests')
          .insert([newRequest])
          .select()
          .single();

        if (!error && data) {
          return data as BookingRequest;
        }
        // When Supabase is configured, never report a local-only inquiry as saved.
        // Local storage remains available only for explicitly unconfigured development.
        throw error || new Error('Supabase did not return the saved inquiry.');
      } catch (err) {
        console.warn('[Sports Zone] Supabase insert error:', err);
        if (supabaseClient) throw err;
      }
    }

    const items = ensureLocalStore();
    items.unshift(newRequest);
    writeLocalStore(items);
    return newRequest;
  },

  async update(id: string, updates: UpdateBookingDTO): Promise<BookingRequest | null> {
    const now = new Date().toISOString();

    if (supabaseClient) {
      try {
        const { data, error } = await supabaseClient
          .from('booking_requests')
          .update({
            ...updates,
            updated_at: now,
          })
          .eq('id', id)
          .select()
          .maybeSingle();

        if (!error && !data) return null;
        if (error) paymentConflict(error);
        if (!error && data) {
          return data as BookingRequest;
        }
      } catch (err) {
        console.warn('[Sports Zone] Supabase update error:', err);
        throw err;
      }
    }

    return withLocalBookingLock(async () => {
      const items = ensureLocalStore();
      const idx = items.findIndex(item => item.id === id);
      if (idx === -1) return null;
      const updated = { ...items[idx], ...updates, updated_at: now };
      if (['confirmed', 'completed'].includes(updated.status) && updated.time && updated.date && SPORT_COURTS.includes(updated.sport as any)) {
        const start = minutes(updated.time), end = start + Number(updated.duration) * 60;
        const conflict = items.some((booking, index) => index !== idx && booking.sport === updated.sport && booking.date === updated.date &&
          ['confirmed', 'completed'].includes(booking.status) && booking.time &&
          start < minutes(booking.time) + Number(booking.duration) * 60 && end > minutes(booking.time));
        if (conflict) throw Object.assign(new Error('Court is already reserved for this time.'), { code: 'COURT_CONFLICT' });
      }
      items[idx] = updated;
      writeLocalStore(items);
      return items[idx];
    });
  },

  async delete(id: string): Promise<boolean> {
    if (supabaseClient) {
      try {
        const { data, error } = await supabaseClient
          .from('booking_requests')
          .delete()
          .eq('id', id)
          .select('id');

        if (error) paymentConflict(error);

        if (!error) return !!data?.length;
      } catch (err) {
        console.warn('[Sports Zone] Supabase delete error:', err);
        throw err;
      }
    }

    const items = ensureLocalStore();
    const filtered = items.filter(item => item.id !== id);
    if (filtered.length === items.length) return false;
    writeLocalStore(filtered);
    return true;
  },
};

function minutes(value: string) { const [h, m] = value.split(':').map(Number); return h * 60 + m; }
let localBookingQueue = Promise.resolve();
async function withLocalBookingLock<T>(work: () => Promise<T>): Promise<T> {
  let release!: () => void;
  const previous = localBookingQueue;
  localBookingQueue = new Promise<void>(resolve => { release = resolve; });
  await previous;
  try { return await work(); } finally { release(); }
}

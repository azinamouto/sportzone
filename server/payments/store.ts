import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { PaymentError, type CheckoutMethod, type Payment } from './types.ts';
import type { BookingRequest } from '../types/booking.ts';
import { normalizeSupabaseUrl } from '../../supabase-url.js';

export class PaymentStore {
  private client?: SupabaseClient;
  db() {
    const supabaseUrl = normalizeSupabaseUrl(process.env.SUPABASE_URL);
    if (process.env.PAYMENTS_ENABLED !== 'true' || !supabaseUrl || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
      throw new PaymentError(503, 'Checkout is not available yet. Please contact the venue.');
    }
    return this.client ||= createClient(supabaseUrl, process.env.SUPABASE_SERVICE_ROLE_KEY, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }
  async result(query: any): Promise<any> {
    const { data, error } = await query;
    if (error) {
      // Supabase errors can contain SQL fragments or provider details. Keep
      // diagnostics useful while logging only stable, non-sensitive metadata.
      console.error('[Payments] Supabase operation failed.', {
        code: typeof error.code === 'string' ? error.code : 'unknown',
      });
      const reasons: Record<string, string> = {
        booking_unconfirmed: 'The venue must confirm your booking before payment.',
        invalid_price: 'This inquiry needs a price from the venue before payment.',
        price_changed: 'The price changed. Refresh your booking summary and review the new total before paying.',
        cash_ineligible: 'Cash can only be confirmed for a confirmed or completed booking.',
        cash_only: 'Only cash payments can be confirmed manually.',
        payment_closed: 'This payment is already closed.',
      };
      if (reasons[error.message]) throw new PaymentError(409, reasons[error.message]);
      // Do not expose SQL, provider errors, or credentials to callers/logs.
      throw new PaymentError(503, 'Payment storage is unavailable. Please refresh or contact the venue.');
    }
    return data;
  }
  booking(id: string): Promise<BookingRequest | null> {
    return this.result(this.db().from('booking_requests').select('*').eq('id', id).maybeSingle());
  }
  async rate(sport: string): Promise<number | null> {
    const row = await this.result(this.db().from('booking_rates').select('hourly_amount').eq('sport', sport).maybeSingle());
    return row?.hourly_amount ?? null;
  }
  forBooking(id: string): Promise<Payment[]> {
    return this.result(this.db().from('payments').select('*').eq('booking_id', id).order('created_at', { ascending: false }));
  }
  find(id: string): Promise<Payment | null> {
    return this.result(this.db().from('payments').select('*').eq('id', id).maybeSingle());
  }
  byProvider(id: string): Promise<Payment | null> {
    return this.result(this.db().from('payments').select('*').eq('provider_payment_id', id).maybeSingle());
  }
  reserve(booking: string, method: CheckoutMethod, live: boolean, expected: number | null = null): Promise<{ payment: Payment; created: boolean }> {
    return this.result(this.db().rpc('reserve_booking_payment', { p_booking: booking, p_method: method, p_live: live, p_expected: expected }));
  }
  apply(id: string, proof: any, event: string | null = null, kind = 'reconcile'): Promise<Payment> {
    return this.result(this.db().rpc('apply_payment_verification', {
      p_id: id, p_status: proof.status, p_session: proof.sessionId, p_provider_payment: proof.providerPayment,
      p_checkout: proof.checkoutUrl, p_refunded: proof.refunded, p_event: event, p_kind: kind,
    }));
  }
  cash(id: string, action: 'cancel' | 'confirm', admin: string | null = null): Promise<Payment> {
    return this.result(this.db().rpc('change_cash_payment', { p_id: id, p_action: action, p_admin: admin }));
  }
  async hasEvent(id: string) {
    return !!await this.result(this.db().from('payment_events').select('event_id').eq('event_id', id).maybeSingle());
  }
  async list(status: string, page: number) {
    const start = (page - 1) * 50;
    let query = this.db().from('payments')
      .select('*, booking:booking_requests(id,name,phone,email,sport,date,time,duration,status,court_assigned)', { count: 'exact' })
      .order('created_at', { ascending: false }).order('id').range(start, start + 49);
    if (status !== 'all') query = query.eq('status', status);
    const result = await query;
    await this.result(result);
    return { payments: result.data, count: result.count, page };
  }
  // Include bookings without a checkout; an empty transaction list is not proof
  // that every booking has been paid. Page independently from transactions.
  async unpaid(page: number) {
    return this.result(this.db().rpc('unpaid_booking_payments', { p_offset: (page - 1) * 50 }));
  }
}

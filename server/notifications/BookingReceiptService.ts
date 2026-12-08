import { supabaseClient } from '../services/supabase.ts';
import type { BookingRequest } from '../types/booking.ts';

type Channel = 'sms' | 'email';
type DeliveryState = 'pending' | 'sending' | 'sent' | 'failed' | 'skipped' | 'unknown';
type Receipt = Record<string, any>;

function db() {
  if (!supabaseClient) throw new Error('Receipt storage is unavailable. Configure Supabase before sending enquirer receipts.');
  return supabaseClient;
}

function firstName(name: string) { return name.trim().split(/\s+/)[0] || 'there'; }

export function receiptText(booking: Pick<BookingRequest, 'id' | 'name' | 'status' | 'court_assigned'>, message: string) {
  const person = firstName(booking.name);
  const court = booking.court_assigned?.trim();
  const status = booking.status;
  let opening: string;
  if (status === 'confirmed') opening = court
    ? `Hi ${person}, you’re booked for the ${court}!`
    : `Hi ${person}, your booking is Confirmed!`;
  else {
    const label = ({ pending: 'Pending review', rejected: 'Declined', completed: 'Completed', cancelled: 'Cancelled' } as const)[status];
    opening = `Hi ${person}, your booking status is ${label}${court ? `, with the ${court} assigned` : ''}.`;
  }
  return `${opening} Your reference is ${booking.id}.${message ? ` ${message}` : ''} — Team SportZone.`;
}

function publicReceipt(row: Receipt) {
  const canRetry = (channel: Channel) => row[`${channel}_status`] === 'failed'
    && (channel === 'sms' || Date.now() - new Date(row.created_at).getTime() < 23 * 60 * 60 * 1000);
  return {
    id: row.id,
    message_to_enquirer: row.message_to_enquirer,
    created_at: row.created_at,
    sms: { status: row.sms_status, error: row.sms_error, can_retry: canRetry('sms') },
    email: { status: row.email_status, error: row.email_error, can_retry: canRetry('email') },
  };
}

export class BookingReceiptService {
  async create(booking: BookingRequest, id: string, message: string) {
    const body = receiptText(booking, message);
    const row = {
      id,
      booking_id: booking.id,
      recipient_name: booking.name,
      recipient_phone: booking.phone,
      recipient_email: booking.email || null,
      updated_status: booking.status,
      court_assigned: booking.court_assigned || null,
      message_to_enquirer: message,
      body,
      sms_status: booking.phone ? 'pending' : 'skipped',
      sms_error: booking.phone ? null : 'No mobile number is registered for this inquiry.',
      email_status: booking.email ? 'pending' : 'skipped',
      email_error: booking.email ? null : 'No email address is registered for this inquiry.',
    };
    const { data, error } = await db().from('booking_notification_receipts').insert(row).select('*').single();
    if (!error) return data as Receipt;
    if (error.code !== '23505') throw new Error('Receipt delivery could not be recorded. Apply the enquirer receipt migration and try again.');

    const existing = await this.find(id, booking.id);
    if (!existing || existing.body !== row.body || existing.message_to_enquirer !== message
      || existing.recipient_phone !== row.recipient_phone || existing.recipient_email !== row.recipient_email) {
      throw Object.assign(new Error('This update has a different receipt already attached.'), { status: 409 });
    }
    return existing;
  }

  async find(id: string, bookingId: string): Promise<Receipt | null> {
    const { data, error } = await db().from('booking_notification_receipts').select('*')
      .eq('id', id).eq('booking_id', bookingId).maybeSingle();
    if (error) throw new Error('Receipt delivery status is unavailable.');
    return data as Receipt | null;
  }

  async latest(bookingId: string) {
    const { data, error } = await db().from('booking_notification_receipts').select('*')
      .eq('booking_id', bookingId).order('created_at', { ascending: false }).limit(1).maybeSingle();
    if (error) throw new Error('Receipt delivery status is unavailable.');
    return data ? publicReceipt(data) : null;
  }

  async sendPending(id: string, bookingId: string) {
    await Promise.all((['sms', 'email'] as const).map(channel => this.sendChannel(id, bookingId, channel, false)));
    const receipt = await this.find(id, bookingId);
    if (!receipt) throw new Error('Receipt delivery status is unavailable.');
    return publicReceipt(receipt);
  }

  async retry(id: string, bookingId: string, channel: Channel) {
    const receipt = await this.find(id, bookingId);
    if (!receipt) throw Object.assign(new Error('Receipt not found.'), { status: 404 });
    if (receipt[`${channel}_status`] !== 'failed') {
      throw Object.assign(new Error('Only a failed message can be retried. Check the provider if its status is still sending or uncertain.'), { status: 409 });
    }
    if (channel === 'email' && Date.now() - new Date(receipt.created_at).getTime() >= 23 * 60 * 60 * 1000) {
      throw Object.assign(new Error('The safe retry window has passed. Create a new receipt from Court Assignment.'), { status: 409 });
    }
    await this.sendChannel(id, bookingId, channel, true);
    const updated = await this.find(id, bookingId);
    if (!updated) throw new Error('Receipt delivery status is unavailable.');
    return publicReceipt(updated);
  }

  private async sendChannel(id: string, bookingId: string, channel: Channel, retry: boolean) {
    const statusColumn = `${channel}_status`;
    const errorColumn = `${channel}_error`;
    const { data: claimed, error: claimError } = await db().from('booking_notification_receipts')
      .update({ [statusColumn]: 'sending', [errorColumn]: null, updated_at: new Date().toISOString() })
      .eq('id', id).eq('booking_id', bookingId).eq(statusColumn, retry ? 'failed' : 'pending')
      .select('*').maybeSingle();
    if (claimError) throw new Error('Receipt delivery status is unavailable.');
    if (!claimed) return;

    let result: { status: DeliveryState; error?: string; providerId?: string };
    try {
      result = channel === 'sms' ? await this.sendSms(claimed) : await this.sendEmail(claimed);
    } catch {
      result = { status: channel === 'sms' ? 'unknown' : 'failed', error: channel === 'sms'
        ? 'The SMS provider response was uncertain. Check its message log before retrying.'
        : 'The email could not be confirmed. Retry is safe for this receipt.' };
    }
    const updates: Record<string, unknown> = {
      [statusColumn]: result.status,
      [errorColumn]: result.error || null,
      updated_at: new Date().toISOString(),
    };
    if (result.providerId) updates[`${channel}_provider_id`] = result.providerId;
    const { error } = await db().from('booking_notification_receipts').update(updates)
      .eq('id', id).eq('booking_id', bookingId).eq(statusColumn, 'sending');
    if (error) throw new Error('Receipt result could not be saved. Check the provider before retrying.');
  }

  private async sendEmail(row: Receipt) {
    const apiKey = process.env.RESEND_API_KEY || '';
    const from = process.env.RECEIPT_EMAIL_FROM || '';
    if (!apiKey || !from || !row.recipient_email) return { status: 'failed' as const,
      error: !row.recipient_email ? 'No email address is registered for this inquiry.' : 'Email delivery is not configured.' };
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json', 'Idempotency-Key': `${row.id}-email` },
      body: JSON.stringify({ from, to: [row.recipient_email], subject: `Sports Zone booking ${row.updated_status}: ${row.booking_id}`, text: row.body }),
      signal: AbortSignal.timeout(12000),
    });
    if (!response.ok) return { status: 'failed' as const, error: `Email provider did not accept the message (HTTP ${response.status}).` };
    const result = await response.json() as { id?: string };
    return { status: 'sent' as const, providerId: result.id };
  }

  private async sendSms(row: Receipt) {
    const account = process.env.TWILIO_ACCOUNT_SID || '';
    const token = process.env.TWILIO_AUTH_TOKEN || '';
    const service = process.env.TWILIO_MESSAGING_SERVICE_SID || '';
    const from = process.env.TWILIO_FROM_NUMBER || '';
    if (!row.recipient_phone) return { status: 'skipped' as const, error: 'No mobile number is registered for this inquiry.' };
    if (!account || !token || (!service && !from)) return { status: 'failed' as const, error: 'Text delivery is not configured.' };
    const to = normalizePhilippinePhone(row.recipient_phone);
    if (!to) return { status: 'failed' as const, error: 'The registered mobile number is not in a supported Philippine format.' };
    const form = new URLSearchParams({ To: to, Body: row.body });
    if (service) form.set('MessagingServiceSid', service); else form.set('From', from);
    let response: Response;
    try {
      response = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(account)}/Messages.json`, {
        method: 'POST',
        headers: { Authorization: `Basic ${Buffer.from(`${account}:${token}`).toString('base64')}`, 'Content-Type': 'application/x-www-form-urlencoded' },
        body: form,
        signal: AbortSignal.timeout(12000),
      });
    } catch {
      return { status: 'unknown' as const, error: 'The SMS provider response was uncertain. Check its message log before retrying.' };
    }
    if (!response.ok) return { status: response.status >= 500 ? 'unknown' as const : 'failed' as const,
      error: response.status >= 500 ? 'The SMS provider response was uncertain. Check its message log before retrying.'
        : `Text provider did not accept the message (HTTP ${response.status}).` };
    const result = await response.json() as { sid?: string };
    return { status: 'sent' as const, providerId: result.sid };
  }
}

function normalizePhilippinePhone(value: string) {
  const phone = value.trim().replace(/[\s()-]/g, '');
  if (/^09\d{9}$/.test(phone)) return `+63${phone.slice(1)}`;
  if (/^\+639\d{9}$/.test(phone)) return phone;
  if (/^639\d{9}$/.test(phone)) return `+${phone}`;
  return null;
}

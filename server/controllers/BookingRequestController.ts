import { Request, Response } from 'express';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { BookingRequestModel } from '../models/BookingRequest.ts';
import { CreateBookingDTO, UpdateBookingDTO, BookingStatus } from '../types/booking.ts';
import type { PaymentMethod } from '../types/booking.ts';
import { PAYMENT_METHODS } from '../../payment-methods.js';
import { BookingReceiptService } from '../notifications/BookingReceiptService.ts';

const bookingReceipts = new BookingReceiptService();
const RECEIPT_ID = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;

async function findPrivateReceipt(req: Request, userId?: string) {
  const token = req.get('X-Receipt-Token') || '';
  if (!/^[a-f0-9]{64}$/.test(token) || token.length !== 64) return null;
  const request = await BookingRequestModel.find(req.params.id);
  const hash = createHash('sha256').update(token).digest();
  const stored = Buffer.from(request?.tracking_token_hash || '', 'hex');
  if (request && userId && request.user_id !== userId) return null;
  return request && stored.length === hash.length && timingSafeEqual(stored, hash) ? request : null;
}

/**
 * Controller handling customer court inquiries & Admin operations
 * Formatted cleanly according to Laravel Resource Controller conventions
 */
export class BookingRequestController {
  static async availability(req: Request, res: Response) {
    const date = String(req.query.date || '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`)) || new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) !== date)
      return res.status(422).json({ success: false, message: 'Choose a valid date.' });
    try {
      const bookings = await BookingRequestModel.availability(date);
      return res.json({ success: true, date, bookings: bookings.map(({ sport, time, duration }) => ({ sport, time, duration })) });
    } catch (error: any) {
      console.error('[BookingRequestController.availability] error:', error);
      return res.status(503).json({ success: false, message: 'Availability is temporarily unavailable.' });
    }
  }
  /**
   * GET /api/requests
   * Display a listing of booking requests
   */
  static async index(req: Request, res: Response) {
    try {
      const { status, sport, search } = req.query;
      const requests = await BookingRequestModel.all({
        status: typeof status === 'string' ? status : undefined,
        sport: typeof sport === 'string' ? sport : undefined,
        search: typeof search === 'string' ? search : undefined,
      });

      return res.status(200).json({
        success: true,
        data: requests,
        count: requests.length,
      });
    } catch (error: any) {
      console.error('[BookingRequestController.index] error:', error);
      return res.status(500).json({
        success: false,
        message: 'Failed to retrieve booking requests',
        error: error?.message || 'Server error',
      });
    }
  }

  /**
   * POST /api/requests
   * Store a newly created booking request from customer
   */
  static async store(req: Request, res: Response) {
    try {
      const { name, phone, email, sport, date, time, duration, message } = req.body;

      // Basic validation matching Laravel FormRequest
      if (!name || typeof name !== 'string' || !name.trim()) {
        return res.status(422).json({
          success: false,
          errors: { name: ['The customer name is required.'] },
        });
      }

      if (typeof phone !== 'string' || phone.length !== 11 || !/^[0-9]{11}$/.test(phone)) {
        return res.status(422).json({
          success: false,
          errors: { phone: ['The contact number must contain exactly 11 digits.'] },
        });
      }

      if (!sport || typeof sport !== 'string') {
        return res.status(422).json({
          success: false,
          errors: { sport: ['Please select a sport or facility.'] },
        });
      }
      if (!['Basketball', 'Badminton', 'Volleyball', 'Pickleball', 'General Inquiry'].includes(sport)) {
        return res.status(422).json({ success: false, errors: { sport: ['Choose a valid court or general inquiry.'] } });
      }

      const courtSports = ['Basketball', 'Badminton', 'Volleyball', 'Pickleball'];
      const isCourtBooking = courtSports.includes(sport);
      const durationNum = Number(duration || 1);
      const dateIsValid = typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) && !Number.isNaN(Date.parse(`${date}T00:00:00Z`)) && new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) === date;
      const timeIsValid = typeof time === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(time);
      const startMinutes = timeIsValid ? Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5)) : 0;
      const weekend = dateIsValid && [0, 6].includes(new Date(`${date}T00:00:00Z`).getUTCDay());
      const opensAt = weekend ? 330 : 360;
      const closesAt = weekend ? 1350 : 1320;
      const withinBusinessHours = timeIsValid && startMinutes >= opensAt && startMinutes + durationNum * 60 <= closesAt;
      const todayManila = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
      if (isCourtBooking && (!dateIsValid || date < todayManila || !timeIsValid || !['00', '30'].includes(time.slice(3, 5)) || !Number.isFinite(durationNum) || durationNum <= 0 || durationNum > 3 || !withinBusinessHours)) {
        return res.status(422).json({ success: false, errors: { date: ['Choose a future date and a 30-minute start time within opening hours. Court bookings may last up to 3 hours.'] } });
      }

      const dto: CreateBookingDTO = {
        name,
        phone,
        email,
        sport,
        date,
        time,
        duration: duration || 1,
        message,
        user_id: res.locals.authUser?.id,
      };

      const trackingToken = randomBytes(32).toString('hex');
      dto.tracking_token_hash = createHash('sha256').update(trackingToken).digest('hex');
      const result = isCourtBooking ? await BookingRequestModel.createCourtBooking(dto) : { booking: await BookingRequestModel.create(dto) };
      if (result.conflict) {
        const startDate = new Date(`${date}T00:00:00Z`);
        const lastDate = new Date(startDate.getTime() + 90 * 86400000).toISOString().slice(0, 10);
        let schedule: Awaited<ReturnType<typeof BookingRequestModel.availabilityRange>> = [];
        let availabilityLookupFailed = false;
        try { schedule = await BookingRequestModel.availabilityRange(date, lastDate); }
        catch (availabilityError) { availabilityLookupFailed = true; console.error('[BookingRequestController.store] next-slot lookup failed:', availabilityError); }
        let nextAvailable: { date: string; time: string; duration: number } | null = null;
        for (let offset = 0; !availabilityLookupFailed && offset <= 90 && !nextAvailable; offset++) {
          const slotDate = new Date(startDate.getTime() + offset * 86400000).toISOString().slice(0, 10);
          const booked = schedule.filter(b => b.sport === sport && b.date === slotDate);
          const after = offset === 0 ? time : '05:30';
          const free = nextFreeSlot(booked, after, durationNum, slotDate);
          if (free) nextAvailable = { date: slotDate, time: free.time, duration: durationNum };
        }
        return res.status(409).json({ success: false, conflict: true, message: 'That court is already reserved for the selected time.', next_available: nextAvailable, availability_lookup_failed: availabilityLookupFailed });
      }
      const created = result.booking!;
      const { tracking_token_hash, user_id: _userId, ...customerRequest } = created;

      return res.status(201).json({
        success: true,
        message: isCourtBooking ? 'Your court booking is approved.' : 'Your inquiry was submitted successfully.',
        data: customerRequest,
        tracking_token: trackingToken,
      });
    } catch (error: any) {
      console.error('[BookingRequestController.store] error:', error);
      return res.status(500).json({
        success: false,
        message: 'Failed to save booking request',
        error: error?.message || 'Server error',
      });
    }
  }

  /** Customer receipt: the reference alone never grants access to a booking. */
  static async receipt(req: Request, res: Response) {
    try {
      const request = await findPrivateReceipt(req, res.locals.authUser?.id);
      if (!request) {
        return res.status(404).json({ success: false, message: 'Receipt not found.' });
      }
      const { id, sport, date, time, duration, status, court_assigned, created_at, updated_at, payment_method } = request;
      return res.json({ success: true, data: {
        id, sport, date, time, duration, status, court_assigned, created_at, updated_at,
        payment_method: payment_method || null,
        decline_reason: ['rejected', 'cancelled'].includes(status) ? request.decline_reason || (status === 'cancelled' ? 'The booking was cancelled.' : 'The venue could not accommodate the requested booking.') : null,
      } });
    } catch {
      return res.status(503).json({ success: false, message: 'Status unavailable. Please try again.' });
    }
  }

  /** Customers can release an active reservation using their private receipt token. */
  static async cancel(req: Request, res: Response) {
    try {
      const request = await findPrivateReceipt(req, res.locals.authUser?.id);
      if (!request) return res.status(404).json({ success: false, message: 'Receipt not found.' });
      if (request.status === 'completed' || request.status === 'rejected' || request.status === 'cancelled') {
        return res.status(409).json({ success: false, message: 'This inquiry is already closed.' });
      }
      const updated = await BookingRequestModel.update(request.id, {
        status: 'cancelled', decline_reason: 'Cancelled by customer.',
      });
      if (!updated) return res.status(404).json({ success: false, message: 'Receipt not found.' });
      return res.json({ success: true, data: { id: updated.id, status: updated.status, decline_reason: updated.decline_reason } });
    } catch (error: any) {
      if (error?.code === 'PAYMENT_CONFLICT') return res.status(409).json({ success: false, message: error.message });
      console.error('[BookingRequestController.cancel] error:', error);
      return res.status(503).json({ success: false, message: 'Unable to cancel this booking. Please contact the venue.' });
    }
  }

  /** Records a preference only. The private token cannot change admin fields. */
  static async paymentMethod(req: Request, res: Response) {
    try {
      const request = await findPrivateReceipt(req, res.locals.authUser?.id);
      if (!request) return res.status(404).json({ success: false, message: 'Receipt not found.' });
      const method = req.body?.payment_method;
      if (typeof method !== 'string' || !Object.hasOwn(PAYMENT_METHODS, method)) {
        return res.status(422).json({ success: false, message: 'Choose Cash, Card, GCash, or Other.' });
      }
      if (request.status === 'completed' || request.status === 'rejected' || request.status === 'cancelled') {
        return res.status(409).json({ success: false, message: 'Payment preferences are closed for this inquiry.' });
      }
      const updated = await BookingRequestModel.update(request.id, { payment_method: method as PaymentMethod });
      if (!updated) return res.status(404).json({ success: false, message: 'Receipt not found.' });
      return res.json({ success: true, data: {
        id: updated.id, payment_method: updated.payment_method, updated_at: updated.updated_at,
      } });
    } catch (error) {
      console.error('[BookingRequestController.paymentMethod] error:', error);
      return res.status(503).json({ success: false, message: 'Unable to save your payment method. Please try again.' });
    }
  }

  static async myInquiries(_req: Request, res: Response) {
    try {
      const data = await BookingRequestModel.accountInquiries(res.locals.authUser.id);
      return res.json({ success: true, data });
    } catch {
      return res.status(503).json({ success: false, message: 'Your inquiries are temporarily unavailable.' });
    }
  }

  static async myInquiry(req: Request, res: Response) {
    try {
      const data = await BookingRequestModel.accountInquiries(res.locals.authUser.id, req.params.id);
      if (!data || !data.length) return res.status(404).json({ success: false, message: 'Inquiry not found.' });
      return res.json({ success: true, data: data[0] });
    } catch {
      return res.status(503).json({ success: false, message: 'Your inquiry is temporarily unavailable.' });
    }
  }

  /**
   * GET /api/requests/:id
   * Display the specified booking request
   */
  static async show(req: Request, res: Response) {
    try {
      const { id } = req.params;
      const request = await BookingRequestModel.find(id);

      if (!request) {
        return res.status(404).json({
          success: false,
          message: `Booking request with ID ${id} not found`,
        });
      }

      return res.status(200).json({
        success: true,
        data: request,
      });
    } catch (error: any) {
      // Do not log database error messages: PostgREST can include query details.
      console.error('[BookingRequestController.show] lookup failed.', {
        code: typeof error?.code === 'string' ? error.code : 'unknown',
      });
      if (error?.code === '42501' || error?.status === 401 || error?.status === 403) {
        return res.status(403).json({ success: false, message: 'You do not have permission to view this booking.' });
      }
      return res.status(503).json({
        success: false,
        message: 'Booking storage is temporarily unavailable. Please try again.',
      });
    }
  }

  /**
   * PATCH /api/requests/:id
   * Update booking status, assigned court, or admin notes
   */
  static async update(req: Request, res: Response) {
    let current: Awaited<ReturnType<typeof BookingRequestModel.find>> = null;
    try {
      const { id } = req.params;
      const { status, admin_notes, court_assigned, decline_reason, notification_id, message_to_enquirer } = req.body;

      if (notification_id !== undefined && (typeof notification_id !== 'string' || !RECEIPT_ID.test(notification_id))) {
        return res.status(422).json({ success: false, message: 'Refresh the assignment form and try again.' });
      }
      if (notification_id !== undefined && (typeof message_to_enquirer !== 'string' || message_to_enquirer.length > 1200)) {
        return res.status(422).json({ success: false, message: 'Message to Enquirer must be 1,200 characters or fewer.' });
      }

      const validStatuses: BookingStatus[] = ['pending', 'confirmed', 'rejected', 'completed', 'cancelled'];
      if (status !== undefined && (typeof status !== 'string' || !validStatuses.includes(status as BookingStatus))) {
        return res.status(422).json({
          success: false,
          errors: { status: [`Status must be one of: ${validStatuses.join(', ')}`] },
        });
      }

      current = await BookingRequestModel.find(id);
      if (!current) return res.status(404).json({ success: false, message: 'Booking record not found.' });

      const updates: UpdateBookingDTO = {};
      if (status !== undefined) updates.status = status as BookingStatus;
      if (admin_notes !== undefined) {
        if (typeof admin_notes !== 'string' || admin_notes.length > 5000)
          return res.status(422).json({ success: false, message: 'Admin notes must be text up to 5,000 characters.' });
        updates.admin_notes = admin_notes.trim();
      }
      if (court_assigned !== undefined) {
        if (typeof court_assigned !== 'string' || court_assigned.length > 120)
          return res.status(422).json({ success: false, message: 'Assigned court must be text up to 120 characters.' });
        const assignedCourt = court_assigned.trim();
        const expectedCourt = ['Basketball', 'Badminton', 'Volleyball', 'Pickleball'].includes(current.sport)
          ? `Main ${current.sport} Court` : '';
        if (assignedCourt && assignedCourt !== expectedCourt)
          return res.status(422).json({ success: false, message: expectedCourt ? `Assigned court must be ${expectedCourt}.` : 'This inquiry has no court to assign.' });
        updates.court_assigned = assignedCourt;
      }
      if (decline_reason !== undefined && (typeof decline_reason !== 'string' || decline_reason.trim().length > 500)) {
        return res.status(422).json({ success: false, errors: { decline_reason: ['The customer-facing reason must be 500 characters or fewer.'] } });
      }
      if (status === 'rejected') updates.decline_reason = typeof decline_reason === 'string' && decline_reason.trim()
        ? decline_reason.trim() : 'The venue could not accommodate the requested booking.';
      else if (status === 'cancelled') updates.decline_reason = typeof decline_reason === 'string' && decline_reason.trim()
        ? decline_reason.trim() : 'The booking was cancelled by the venue.';

      if (!Object.keys(updates).length) return res.status(422).json({ success: false, message: 'Choose a status, court, or note to update.' });

      const updated = await BookingRequestModel.update(id, updates);

      if (!updated) {
        return res.status(404).json({
          success: false,
          message: `Booking request with ID ${id} not found`,
        });
      }

      let notification = null;
      let notification_error: string | undefined;
      if (notification_id) {
        try {
          await bookingReceipts.create(updated, notification_id, message_to_enquirer);
          notification = await bookingReceipts.sendPending(notification_id, id);
        } catch (receiptError: any) {
          notification_error = receiptError?.status === 409 ? receiptError.message
            : receiptError?.message === 'Receipt delivery status is unavailable.' ? receiptError.message
            : 'The booking was saved, but its receipt could not be queued. Check the notification setup and try again.';
        }
      }

      return res.status(200).json({
        success: true,
        message: `Booking request marked as ${updated.status}`,
        data: updated,
        ...(notification ? { notification } : {}),
        ...(notification_error ? { notification_error } : {}),
      });
    } catch (error: any) {
      if (error?.code === 'PAYMENT_CONFLICT') return res.status(409).json({ success: false, message: error.message });
      if (error?.code === 'COURT_CONFLICT' || (error?.code === 'P0001' && /Court is already reserved/i.test(error.message || ''))) {
        let nextAvailable = null;
        if (current?.date && current.time) {
          try { nextAvailable = await findNextBookingSlot(current.sport, current.date, current.time, Number(current.duration)); }
          catch (availabilityError) { console.error('[BookingRequestController.update] next-slot lookup failed:', availabilityError); }
        }
        return res.status(409).json({ success: false, conflict: true, message: 'This court is already reserved for the selected time.', next_available: nextAvailable });
      }
      if (error?.code === '42501' || error?.status === 401 || error?.status === 403)
        return res.status(403).json({ success: false, message: 'You do not have permission to update this booking.' });
      if (error?.code === '42703' || error?.code === 'PGRST204')
        return res.status(503).json({ success: false, message: 'The booking database schema is missing a required field. Apply the latest SportZone migration, then try again.' });
      if (/SUPABASE_SERVICE_ROLE_KEY|service role key/i.test(error?.message || ''))
        return res.status(503).json({ success: false, message: 'The server is missing its Supabase service role key. Contact the site administrator.' });
      if (error?.code === '23514')
        return res.status(422).json({ success: false, message: 'The booking status or schedule is not valid.' });
      if (error?.code === 'P0001' && /opening hours|date and time/i.test(error.message || ''))
        return res.status(422).json({ success: false, message: 'This booking needs a valid date and time within opening hours before it can be approved.' });
      console.error('[BookingRequestController.update] error:', error);
      return res.status(500).json({
        success: false,
        message: 'Database update failed. Please try again.',
      });
    }
  }

  static async latestNotification(req: Request, res: Response) {
    try {
      const booking = await BookingRequestModel.find(req.params.id);
      if (!booking) return res.status(404).json({ success: false, message: 'Booking record not found.' });
      return res.json({ success: true, data: await bookingReceipts.latest(req.params.id) });
    } catch {
      return res.status(503).json({ success: false, message: 'Receipt delivery status is unavailable.' });
    }
  }

  static async retryNotification(req: Request, res: Response) {
    const channel = req.params.channel;
    if (channel !== 'sms' && channel !== 'email') {
      return res.status(422).json({ success: false, message: 'Choose text or email delivery to retry.' });
    }
    try {
      const booking = await BookingRequestModel.find(req.params.id);
      if (!booking) return res.status(404).json({ success: false, message: 'Booking record not found.' });
      const notification = await bookingReceipts.retry(req.params.receiptId, req.params.id, channel);
      return res.json({ success: true, data: notification });
    } catch (error: any) {
      return res.status(error?.status || 503).json({ success: false,
        message: error?.status ? error.message : 'Receipt retry could not be completed. Check its status before trying again.' });
    }
  }

  /**
   * DELETE /api/requests/:id
   * Remove the specified booking request
   */
  static async destroy(req: Request, res: Response) {
    try {
      const { id } = req.params;
      const success = await BookingRequestModel.destroy(id);

      if (!success) {
        return res.status(404).json({
          success: false,
          message: `Booking request with ID ${id} not found`,
        });
      }

      return res.status(200).json({
        success: true,
        message: 'Booking request deleted successfully',
      });
    } catch (error: any) {
      if (error?.code === 'PAYMENT_CONFLICT') return res.status(409).json({ success: false, message: error.message });
      console.error('[BookingRequestController.destroy] error:', error);
      return res.status(500).json({
        success: false,
        message: 'Failed to delete booking request',
      });
    }
  }

  /**
   * GET /api/stats
   * Dashboard key performance indicators & metrics
   */
  static async stats(req: Request, res: Response) {
    try {
      const stats = await BookingRequestModel.stats();
      return res.status(200).json({
        success: true,
        data: stats,
      });
    } catch (error: any) {
      console.error('[BookingRequestController.stats] error:', error);
      return res.status(500).json({
        success: false,
        message: 'Failed to retrieve stats',
      });
    }
  }
}

function nextFreeSlot(bookings: Array<{ time?: string; duration: number }>, after: string, duration: number, date: string) {
  const toMinutes = (v: string) => { const [h, m] = v.split(':').map(Number); return h * 60 + m; };
  const conflicts = (start: number) => bookings.some(b => b.time && start < toMinutes(b.time) + Number(b.duration) * 60 && start + duration * 60 > toMinutes(b.time));
  const weekend = [0, 6].includes(new Date(`${date}T00:00:00Z`).getUTCDay());
  const opening = weekend ? 5 * 60 + 30 : 6 * 60;
  const closing = weekend ? 22 * 60 + 30 : 22 * 60;
  let start = Math.max(opening, Math.ceil(toMinutes(after) / 30) * 30);
  while (start + duration * 60 <= closing) {
    if (!conflicts(start)) return { time: `${String(Math.floor(start / 60)).padStart(2, '0')}:${String(start % 60).padStart(2, '0')}`, duration };
    start += 30;
  }
  return null;
}

async function findNextBookingSlot(sport: string, date: string, after: string, duration: number) {
  const firstDay = new Date(`${date}T00:00:00Z`);
  const lastDate = new Date(firstDay.getTime() + 90 * 86400000).toISOString().slice(0, 10);
  const schedule = await BookingRequestModel.availabilityRange(date, lastDate);
  for (let offset = 0; offset <= 90; offset++) {
    const candidateDate = new Date(firstDay.getTime() + offset * 86400000).toISOString().slice(0, 10);
    const reserved = schedule.filter(booking => booking.sport === sport && booking.date === candidateDate);
    const slot = nextFreeSlot(reserved, offset === 0 ? after : '05:30', duration, candidateDate);
    if (slot) return { date: candidateDate, ...slot };
  }
  return null;
}

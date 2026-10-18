import { Router, type Request, type Response, type NextFunction } from 'express';
import { PaymentService, publicPayment } from './service.ts';
import { PaymentError } from './types.ts';
import { paymentConfig, requireGateway, verifyWebhook } from './paymongo.ts';
import { AuthController } from '../controllers/AuthController.ts';
import { sessionAccount } from '../services/adminAccounts.ts';

type Handler = (req: Request, res: Response) => Promise<unknown>;
export const paymentHandler = (fn: Handler) => (req: Request, res: Response, _next: NextFunction) => {
  res.setHeader('Cache-Control', 'no-store');
  Promise.resolve(fn(req, res)).catch(error => {
    const known = error instanceof PaymentError;
    if (!known) console.error('[Payments] Unexpected payment operation failure.');
    res.status(known ? error.status : 503).json({ success: false,
      message: known ? error.message : 'Payment service unavailable. Refresh the status or contact the venue.' });
  });
};

export function webhookHandler(service: PaymentService) {
  return paymentHandler(async (req, res) => {
    const config = requireGateway();
    if (!Buffer.isBuffer(req.body) || !verifyWebhook(req.body, req.get('Paymongo-Signature') || '', config.webhookSecret, config.live)) {
      throw new PaymentError(401, 'Invalid webhook signature.');
    }
    let event;
    try { event = JSON.parse(req.body.toString('utf8')).data; }
    catch { throw new PaymentError(400, 'Invalid event.'); }
    await service.webhook(event);
    res.json({ received: true });
  });
}

export function paymentRoutes(service: PaymentService) {
  const router = Router();
  const token = (req: Request) => req.get('X-Receipt-Token') || '';
  router.get('/requests/:id/checkout', paymentHandler(async (req, res) => {
    res.json({ success: true, data: await service.summary(req.params.id, token(req)) });
  }));
  router.post('/requests/:id/checkout', paymentHandler(async (req, res) => {
    res.json({ success: true, data: await service.start(req.params.id, token(req), req.body?.method, req.body?.expected_amount ?? null) });
  }));
  router.post('/requests/:id/payments/:payment/refresh', paymentHandler(async (req, res) => {
    const payment = await service.owned(req.params.id, token(req), req.params.payment);
    res.json({ success: true, data: publicPayment(await service.reconcile(payment)) });
  }));
  router.post('/requests/:id/payments/:payment/cancel', paymentHandler(async (req, res) => {
    const payment = await service.owned(req.params.id, token(req), req.params.payment);
    res.json({ success: true, data: publicPayment(await service.cancel(payment)) });
  }));
  router.get('/payments', AuthController.requireAdmin, paymentHandler(async (req, res) => {
    const status = String(req.query.status || 'all');
    if (!['all','pending','paid','failed','cancelled','refunded'].includes(status)) throw new PaymentError(422, 'Invalid payment status.');
    const page = Math.min(100000, Math.max(1, Number(req.query.page) || 1));
    if (!Number.isInteger(page)) throw new PaymentError(422, 'Invalid page.');
    res.json({ success: true, data: await service.store.list(status, page) });
  }));
  router.get('/payments/unpaid', AuthController.requireAdmin, paymentHandler(async (req, res) => {
    const page = Math.min(100000, Math.max(1, Number(req.query.page) || 1));
    if (!Number.isInteger(page)) throw new PaymentError(422, 'Invalid page.');
    res.json({ success: true, data: await service.store.unpaid(page) });
  }));
  for (const action of ['confirm-cash', 'refresh', 'cancel']) {
    router.post(`/payments/:payment/${action}`, AuthController.requireAdmin, paymentHandler(async (req, res) => {
      if (!/^[a-f0-9-]{36}$/.test(req.params.payment)) throw new PaymentError(404, 'Payment not found.');
      const payment = await service.store.find(req.params.payment);
      if (!payment) throw new PaymentError(404, 'Payment not found.');
      let updated;
      if (action === 'confirm-cash') {
        if (payment.livemode !== paymentConfig().live) throw new PaymentError(409, 'This transaction belongs to a different payment environment.');
        const account = sessionAccount((req.get('Authorization') || '').slice(7).trim());
        if (!account) throw new PaymentError(401, 'Authentication required.');
        updated = await service.store.cash(payment.id, 'confirm', account.email);
      } else if (action === 'cancel') updated = await service.cancel(payment);
      else {
        const sessionId = req.body?.session_id;
        if (sessionId !== undefined && (typeof sessionId !== 'string' || !/^cs_[a-zA-Z0-9]+$/.test(sessionId))) {
          throw new PaymentError(422, 'Enter the PayMongo checkout session ID.');
        }
        const session = sessionId ? await service.gateway.session(sessionId) : undefined;
        updated = await service.reconcile(payment, session);
      }
      res.json({ success: true, data: publicPayment(updated) });
    }));
  }
  return router;
}

export const payments = new PaymentService();

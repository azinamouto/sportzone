import { Router } from 'express';
import { BookingRequestController } from '../controllers/BookingRequestController.ts';
import { AuthController } from '../controllers/AuthController.ts';

const router = Router();

/**
 * Authentication Endpoints
 */
router.post('/auth/login', AuthController.login);
router.post('/auth/signup', AuthController.signUp);
router.post('/auth/password-reset', AuthController.requestPasswordReset);
router.post('/auth/password', AuthController.updatePassword);
router.get('/auth/me', AuthController.me);
router.post('/auth/logout', AuthController.logout);

/**
 * Customer Endpoint: Public court reservation inquiry
 */
router.post('/requests', AuthController.optionalUser, BookingRequestController.store);
router.get('/account/inquiries', AuthController.requireUser, BookingRequestController.myInquiries);
router.get('/account/inquiries/:id', AuthController.requireUser, BookingRequestController.myInquiry);
router.get('/availability', BookingRequestController.availability);
router.get('/requests/:id/receipt', AuthController.optionalUser, BookingRequestController.receipt);
router.post('/requests/:id/cancel', AuthController.optionalUser, BookingRequestController.cancel);
router.patch('/requests/:id/payment-method', AuthController.optionalUser, BookingRequestController.paymentMethod);

/**
 * Admin Dashboard Protected Endpoints
 */
router.get('/requests', AuthController.requireAdmin, BookingRequestController.index);
router.get('/requests/:id', AuthController.requireAdmin, BookingRequestController.show);
router.get('/requests/:id/notifications/latest', AuthController.requireAdmin, BookingRequestController.latestNotification);
router.post('/requests/:id/notifications/:receiptId/:channel/retry', AuthController.requireAdmin, BookingRequestController.retryNotification);
router.patch('/requests/:id', AuthController.requireAdmin, BookingRequestController.update);
router.delete('/requests/:id', AuthController.requireAdmin, BookingRequestController.destroy);
router.get('/stats', AuthController.requireAdmin, BookingRequestController.stats);

export default router;

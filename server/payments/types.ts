export type PaymentStatus = 'pending' | 'paid' | 'failed' | 'cancelled' | 'refunded';
export type CheckoutMethod = 'gcash' | 'maya' | 'card' | 'cash';
export interface Payment {
  id: string;
  booking_id: string;
  method: CheckoutMethod;
  status: PaymentStatus;
  amount: number;
  currency: 'PHP';
  description: string;
  livemode: boolean;
  provider_session_id: string | null;
  provider_payment_id: string | null;
  checkout_url: string | null;
  refunded_amount: number;
  created_at: string;
  updated_at: string;
  paid_at: string | null;
  cash_confirmed_by: string | null;
}
export class PaymentError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

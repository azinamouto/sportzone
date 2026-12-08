export type BookingStatus = 'pending' | 'confirmed' | 'rejected' | 'completed' | 'cancelled';
export type PaymentMethod = 'cash' | 'card' | 'gcash' | 'other';

export interface BookingRequest {
  id: string;
  name: string;
  phone: string;
  email?: string;
  sport: string;
  date?: string;
  time?: string;
  duration: number;
  message?: string;
  status: BookingStatus;
  admin_notes?: string;
  court_assigned?: string;
  estimated_price?: number;
  created_at: string;
  updated_at: string;
  tracking_token_hash?: string;
  user_id?: string | null;
  payment_method?: PaymentMethod | null;
  decline_reason?: string;
}

export interface CreateBookingDTO {
  tracking_token_hash?: string;
  user_id?: string;
  name: string;
  phone: string;
  email?: string;
  sport: string;
  date?: string;
  time?: string;
  duration?: number | string;
  message?: string;
}

export interface UpdateBookingDTO {
  payment_method?: PaymentMethod;
  status?: BookingStatus;
  admin_notes?: string;
  court_assigned?: string;
  decline_reason?: string;
}

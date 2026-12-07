alter table public.booking_requests
  add column if not exists decline_reason text not null default '';

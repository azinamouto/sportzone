begin;

create table if not exists public.booking_notification_receipts (
  id uuid primary key,
  booking_id text not null references public.booking_requests(id) on delete cascade,
  recipient_name text not null,
  recipient_phone text not null default '',
  recipient_email text,
  updated_status text not null check (updated_status in ('pending','confirmed','rejected','completed','cancelled')),
  court_assigned text,
  message_to_enquirer text not null default '',
  body text not null,
  sms_status text not null check (sms_status in ('pending','sending','sent','failed','skipped','unknown')),
  sms_error text,
  sms_provider_id text,
  email_status text not null check (email_status in ('pending','sending','sent','failed','skipped','unknown')),
  email_error text,
  email_provider_id text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists booking_notification_receipts_booking_idx
  on public.booking_notification_receipts (booking_id, created_at desc);
alter table public.booking_notification_receipts enable row level security;
revoke all on public.booking_notification_receipts from anon, authenticated;
grant all on public.booking_notification_receipts to service_role;

commit;

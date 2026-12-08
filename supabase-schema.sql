-- Sports Zone: Supabase Schema for Booking Requests & Customer Inquiries
-- Run this script in your Supabase SQL Editor (https://supabase.com/dashboard)
-- Then run migrations/20261018_checkout.sql to enable payment storage and RPCs.

create table if not exists public.booking_requests (
  id text primary key,
  name text not null,
  phone text not null,
  email text,
  sport text not null,
  date text,
  time text,
  duration numeric default 1,
  message text,
  status text not null default 'pending' check (status in ('pending', 'confirmed', 'rejected', 'completed', 'cancelled')),
  admin_notes text default '',
  court_assigned text default '',
  estimated_price numeric default 0,
  created_at timestamp with time zone default timezone('utc'::text, now()) not null,
  updated_at timestamp with time zone default timezone('utc'::text, now()) not null
);

-- Enable Row Level Security (RLS)
-- Existing inquiries remain admin-only; new receipts use an unguessable token.
alter table public.booking_requests add column if not exists tracking_token_hash text;
alter table public.booking_requests add column if not exists payment_method text
  check (payment_method in ('cash', 'card', 'gcash', 'other'));
alter table public.booking_requests add column if not exists decline_reason text not null default '';
alter table public.booking_requests drop constraint if exists booking_requests_status_check;
alter table public.booking_requests add constraint booking_requests_status_check
  check (status in ('pending', 'confirmed', 'rejected', 'completed', 'cancelled'));

-- Private provider delivery state for admin-written customer receipts.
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

alter table public.booking_requests enable row level security;

-- All access goes through the Express API using its server-only service role.
-- Remove legacy policies that allowed public access to admin data.
drop policy if exists "Allow public submissions" on public.booking_requests;
drop policy if exists "Allow read access" on public.booking_requests;
drop policy if exists "Allow update access" on public.booking_requests;
drop policy if exists "Allow delete access" on public.booking_requests;

-- Shared sessions survive function restarts and work across Vercel instances.
-- Store only token hashes; no public policies grant access to this table.
create table if not exists public.admin_sessions (
  token_hash text primary key,
  expires_at timestamp with time zone not null
);
alter table public.admin_sessions enable row level security;
create index if not exists admin_sessions_expires_at_idx
  on public.admin_sessions (expires_at);

-- Atomic one-court-per-sport reservations. Re-run this schema to install updates.
create or replace function public.create_court_booking(p_booking jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare b public.booking_requests; start_min integer; finish_min integer; opening_min integer; closing_min integer; day_of_week integer;
begin
  if p_booking->>'sport' not in ('Basketball','Badminton','Volleyball','Pickleball') then raise exception 'Invalid court sport'; end if;
  if (p_booking->>'duration')::numeric <= 0 or (p_booking->>'duration')::numeric > 3 then raise exception 'Booking duration must be no more than 3 hours'; end if;
  start_min := split_part(p_booking->>'time', ':', 1)::integer * 60 + split_part(p_booking->>'time', ':', 2)::integer;
  finish_min := start_min + ceil((p_booking->>'duration')::numeric * 60)::integer;
  day_of_week := extract(dow from (p_booking->>'date')::date)::integer;
  opening_min := case when day_of_week in (0,6) then 330 else 360 end;
  closing_min := case when day_of_week in (0,6) then 1350 else 1320 end;
  if start_min < opening_min or finish_min > closing_min then raise exception 'Booking must fit within opening hours'; end if;
  perform pg_advisory_xact_lock(hashtext(p_booking->>'sport'), hashtext(p_booking->>'date'));
  if exists (select 1 from public.booking_requests r where r.sport=p_booking->>'sport' and r.date=p_booking->>'date'
    and r.status in ('confirmed','completed')
    and start_min < split_part(r.time, ':', 1)::integer * 60 + split_part(r.time, ':', 2)::integer + ceil(r.duration * 60)::integer
    and finish_min > split_part(r.time, ':', 1)::integer * 60 + split_part(r.time, ':', 2)::integer)
  then return jsonb_build_object('success', false); end if;
  insert into public.booking_requests select (jsonb_populate_record(null::public.booking_requests, p_booking)).* returning * into b;
  return jsonb_build_object('success', true, 'booking', to_jsonb(b));
end $$;
revoke all on function public.create_court_booking(jsonb) from public, anon, authenticated;
grant execute on function public.create_court_booking(jsonb) to service_role;
create index if not exists booking_requests_court_schedule_idx on public.booking_requests (sport, date, status);

create or replace function public.guard_court_schedule() returns trigger language plpgsql as $$
declare start_min integer; finish_min integer; opening_min integer; closing_min integer; day_of_week integer;
begin
  if new.sport not in ('Basketball','Badminton','Volleyball','Pickleball') then return new; end if;
  if new.duration is null or new.duration <= 0 or new.duration > 3 then raise exception 'Booking duration must be no more than 3 hours'; end if;
  -- Pending scheduled bookings also need valid schedule fields and duration.
  if new.date is null or new.time is null then
    if new.status in ('confirmed','completed') then raise exception 'Scheduled court bookings require a date and time'; end if;
    return new;
  end if;
  if new.time !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' then raise exception 'Invalid court booking start time'; end if;
  perform pg_advisory_xact_lock(hashtext(new.sport), hashtext(new.date));
  start_min := split_part(new.time, ':', 1)::integer * 60 + split_part(new.time, ':', 2)::integer;
  finish_min := start_min + ceil(new.duration * 60)::integer;
  day_of_week := extract(dow from new.date::date)::integer;
  opening_min := case when day_of_week in (0,6) then 330 else 360 end;
  closing_min := case when day_of_week in (0,6) then 1350 else 1320 end;
  if start_min < opening_min or finish_min > closing_min then raise exception 'Booking must fit within opening hours'; end if;
  if new.status not in ('confirmed','completed') then return new; end if;
  if exists (select 1 from public.booking_requests r where r.id <> new.id and r.sport=new.sport and r.date=new.date
    and r.status in ('confirmed','completed')
    and start_min < split_part(r.time, ':', 1)::integer * 60 + split_part(r.time, ':', 2)::integer + ceil(r.duration * 60)::integer
    and finish_min > split_part(r.time, ':', 1)::integer * 60 + split_part(r.time, ':', 2)::integer)
  then raise exception 'Court is already reserved for this time'; end if;
  return new;
end $$;
drop trigger if exists guard_court_schedule on public.booking_requests;
create trigger guard_court_schedule before insert or update of sport,date,time,duration,status on public.booking_requests
for each row execute function public.guard_court_schedule();

-- Customer accounts. Existing bookings attach only to an email-verified Auth user.
alter table public.booking_requests
  add column if not exists user_id uuid references auth.users(id) on delete set null;
create index if not exists booking_requests_user_created_idx
  on public.booking_requests (user_id, created_at desc) where user_id is not null;
update public.booking_requests as booking
set user_id = account.id
from auth.users as account
where booking.user_id is null and account.email_confirmed_at is not null
  and lower(btrim(booking.email)) = lower(btrim(account.email));
create or replace function public.link_verified_account_inquiries()
returns trigger language plpgsql security definer set search_path = public, auth as $$
begin
  if new.email_confirmed_at is not null and new.email is not null then
    update public.booking_requests set user_id = new.id
      where user_id is null and lower(btrim(email)) = lower(btrim(new.email));
  end if;
  return new;
end;
$$;
revoke all on function public.link_verified_account_inquiries() from public, anon, authenticated;
drop trigger if exists link_verified_account_inquiries on auth.users;
create trigger link_verified_account_inquiries after insert or update of email, email_confirmed_at on auth.users
  for each row execute function public.link_verified_account_inquiries();

alter table public.booking_requests enable row level security;
drop policy if exists "Customers can read their own booking requests" on public.booking_requests;
create policy "Customers can read their own booking requests" on public.booking_requests
  for select to authenticated using (user_id = (select auth.uid()));
revoke all on public.booking_requests from anon, authenticated;
grant select (id,name,phone,email,sport,date,time,duration,message,status,court_assigned,estimated_price,created_at,updated_at,payment_method,decline_reason)
  on public.booking_requests to authenticated;
grant all on public.booking_requests to service_role;

create or replace function public.customer_owns_booking(p_booking_id text)
returns boolean language sql stable security definer set search_path = public, auth as $$
  select exists (select 1 from public.booking_requests as booking
    where booking.id = p_booking_id and booking.user_id = (select auth.uid()));
$$;
revoke all on function public.customer_owns_booking(text) from public, anon;
grant execute on function public.customer_owns_booking(text) to authenticated;

alter table public.booking_notification_receipts enable row level security;
drop policy if exists "Customers can read receipts for their own inquiries" on public.booking_notification_receipts;
create policy "Customers can read receipts for their own inquiries" on public.booking_notification_receipts
  for select to authenticated using (public.customer_owns_booking(booking_id));
revoke all on public.booking_notification_receipts from anon, authenticated;
grant select (id,booking_id,updated_status,court_assigned,message_to_enquirer,body,sms_status,email_status,created_at,updated_at)
  on public.booking_notification_receipts to authenticated;
grant all on public.booking_notification_receipts to service_role;

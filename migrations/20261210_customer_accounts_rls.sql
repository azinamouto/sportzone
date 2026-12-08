begin;

-- Keep existing inquiries and attach them only after the matching email is verified.
alter table public.booking_requests
  add column if not exists user_id uuid references auth.users(id) on delete set null;

create index if not exists booking_requests_user_created_idx
  on public.booking_requests (user_id, created_at desc)
  where user_id is not null;

update public.booking_requests as booking
set user_id = account.id
from auth.users as account
where booking.user_id is null
  and account.email_confirmed_at is not null
  and lower(btrim(booking.email)) = lower(btrim(account.email));

create or replace function public.link_verified_account_inquiries()
returns trigger
language plpgsql
security definer
set search_path = public, auth
as $$
begin
  if new.email_confirmed_at is not null and new.email is not null then
    update public.booking_requests
      set user_id = new.id
      where user_id is null
        and lower(btrim(email)) = lower(btrim(new.email));
  end if;
  return new;
end;
$$;

revoke all on function public.link_verified_account_inquiries() from public, anon, authenticated;
drop trigger if exists link_verified_account_inquiries on auth.users;
create trigger link_verified_account_inquiries
  after insert or update of email, email_confirmed_at on auth.users
  for each row execute function public.link_verified_account_inquiries();

alter table public.booking_requests enable row level security;
drop policy if exists "Customers can read their own booking requests" on public.booking_requests;
create policy "Customers can read their own booking requests"
  on public.booking_requests for select to authenticated
  using (user_id = (select auth.uid()));

-- An inquiry is writable only through the server API. Customers can read only
-- customer-safe fields; admin_notes and tracking_token_hash are not selectable.
revoke all on public.booking_requests from anon, authenticated;
grant select (
  id, name, phone, email, sport, date, time, duration, message, status,
  court_assigned, estimated_price, created_at, updated_at, payment_method,
  decline_reason
) on public.booking_requests to authenticated;
grant all on public.booking_requests to service_role;

create or replace function public.customer_owns_booking(p_booking_id text)
returns boolean
language sql
stable
security definer
set search_path = public, auth
as $$
  select exists (
    select 1 from public.booking_requests as booking
    where booking.id = p_booking_id and booking.user_id = (select auth.uid())
  );
$$;
revoke all on function public.customer_owns_booking(text) from public, anon;
grant execute on function public.customer_owns_booking(text) to authenticated;

alter table public.booking_notification_receipts enable row level security;
drop policy if exists "Customers can read receipts for their own inquiries" on public.booking_notification_receipts;
create policy "Customers can read receipts for their own inquiries"
  on public.booking_notification_receipts for select to authenticated
  using (public.customer_owns_booking(booking_id));

revoke all on public.booking_notification_receipts from anon, authenticated;
grant select (
  id, booking_id, updated_status, court_assigned, message_to_enquirer, body,
  sms_status, email_status, created_at, updated_at
) on public.booking_notification_receipts to authenticated;
grant all on public.booking_notification_receipts to service_role;

commit;

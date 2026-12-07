-- Run after supabase-schema.sql. All amounts below are integer centavos.
begin;
create table if not exists public.booking_rates (
  sport text primary key,
  hourly_amount integer not null check (hourly_amount >= 10000)
);
insert into public.booking_rates (sport, hourly_amount) values
  ('Basketball',35000), ('Badminton',24000), ('Volleyball',30000), ('Pickleball',20000)
on conflict (sport) do nothing;
alter table public.booking_rates enable row level security;

create table if not exists public.payments (
  id uuid primary key default gen_random_uuid(),
  booking_id text not null references public.booking_requests(id) on delete restrict,
  method text not null check (method in ('cash','card','gcash','maya')),
  status text not null default 'pending' check (status in ('pending','paid','failed','cancelled','refunded')),
  amount integer not null check (amount > 0),
  currency text not null default 'PHP' check (currency = 'PHP'),
  description text not null,
  livemode boolean not null,
  provider_session_id text unique,
  provider_payment_id text unique,
  checkout_url text,
  refunded_amount integer not null default 0 check (refunded_amount >= 0 and refunded_amount <= amount),
  cash_confirmed_by text,
  paid_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
-- Failed attempts still reserve the booking: their session can be retried.
-- Only a verified, expired checkout (or cancelled cash choice) releases it.
create unique index if not exists payments_one_open_booking on public.payments(booking_id) where status <> 'cancelled';
create index if not exists payments_created_idx on public.payments(created_at desc);
alter table public.payments enable row level security;

create table if not exists public.payment_events (
  event_id text primary key,
  payment_id uuid not null references public.payments(id),
  kind text not null,
  status text not null,
  created_at timestamptz not null default now()
);
alter table public.payment_events enable row level security;
revoke all on public.payments, public.payment_events, public.booking_rates from anon, authenticated;
grant all on public.payments, public.payment_events, public.booking_rates to service_role;

-- Price and eligibility are checked again INSIDE the reservation transaction.
create or replace function public.reserve_booking_payment(p_booking text, p_method text, p_live boolean, p_expected integer default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare b public.booking_requests; p public.payments; rate integer;
begin
  select * into b from public.booking_requests where id = p_booking for update;
  if not found then raise exception 'booking_missing'; end if;
  select * into p from public.payments where booking_id = p_booking and status <> 'cancelled';
  if found then
    if p_expected is not null and p_expected<>p.amount then raise exception 'price_changed'; end if;
    return jsonb_build_object('payment',to_jsonb(p),'created',false);
  end if;
  if b.status <> 'confirmed' then raise exception 'booking_unconfirmed'; end if;
  if p_method not in ('cash','card','gcash','maya') then raise exception 'invalid_method'; end if;
  select hourly_amount into rate from public.booking_rates where sport = b.sport;
  if rate is null or b.duration is null or b.duration not in (1,1.5,2,3) then raise exception 'invalid_price'; end if;
  if p_expected is not null and p_expected<>(rate*b.duration)::integer then raise exception 'price_changed'; end if;
  insert into public.payments(booking_id,method,amount,description,livemode)
  values (b.id,p_method,(rate*b.duration)::integer,b.sport || ' court · ' || b.duration || ' hour(s)',p_live)
  returning * into p;
  return jsonb_build_object('payment',to_jsonb(p),'created',true);
end $$;

-- Called only after server-to-server verification; event receipt + transition
-- commit together. Older/duplicate notifications cannot downgrade a payment.
create or replace function public.apply_payment_verification(
  p_id uuid, p_status text, p_session text, p_provider_payment text,
  p_checkout text, p_refunded integer, p_event text, p_kind text
) returns public.payments language plpgsql security definer set search_path = public as $$
declare p public.payments; booking text;
begin
  select booking_id into booking from public.payments where id=p_id;
  perform 1 from public.booking_requests where id=booking for update;
  select * into p from public.payments where id=p_id for update;
  if not found or p.method='cash' then raise exception 'invalid_payment'; end if;
  if p_status not in ('pending','paid','failed','cancelled','refunded') then raise exception 'invalid_status'; end if;
  if p.provider_session_id is not null and p.provider_session_id is distinct from p_session then raise exception 'session_mismatch'; end if;
  if p.provider_payment_id is not null and p_provider_payment is not null and p.provider_payment_id <> p_provider_payment then raise exception 'payment_mismatch'; end if;
  if p_status in ('paid','refunded') and p_provider_payment is null then raise exception 'missing_payment'; end if;
  if p_refunded < 0 or p_refunded > p.amount then raise exception 'invalid_refund'; end if;
  if p_event is not null then
    insert into public.payment_events(event_id,payment_id,kind,status) values(p_event,p_id,p_kind,p_status)
    on conflict do nothing;
    if not found then return p; end if;
  end if;
  if p.status='refunded' or (p.status='paid' and p_status not in ('paid','refunded'))
     or (p.status='cancelled' and p_status not in ('paid','refunded')) then
    p_status := p.status;
  end if;
  update public.payments set status=p_status,
    provider_session_id=coalesce(provider_session_id,p_session),
    provider_payment_id=coalesce(provider_payment_id,p_provider_payment),
    checkout_url=coalesce(p_checkout,checkout_url),
    refunded_amount=greatest(refunded_amount,p_refunded),
    paid_at=case when p_status in ('paid','refunded') then coalesce(paid_at,now()) else paid_at end,
    updated_at=now()
  where id=p_id returning * into p;
  return p;
end $$;

create or replace function public.change_cash_payment(p_id uuid,p_action text,p_admin text default null)
returns public.payments language plpgsql security definer set search_path = public as $$
declare p public.payments; b public.booking_requests; booking text;
begin
  select booking_id into booking from public.payments where id=p_id;
  select * into b from public.booking_requests where id=booking for update;
  select * into p from public.payments where id=p_id for update;
  if not found or p.method<>'cash' then raise exception 'cash_only'; end if;
  if p_action='confirm' and p.status='paid' then return p; end if;
  if p_action='cancel' and p.status='cancelled' then return p; end if;
  if p.status<>'pending' then raise exception 'payment_closed'; end if;
  if p_action='confirm' then
    if p_admin is null or length(p_admin)=0 or b.status not in ('confirmed','completed') then raise exception 'cash_ineligible'; end if;
    update public.payments set status='paid',paid_at=now(),cash_confirmed_by=p_admin,updated_at=now() where id=p_id returning * into p;
  elsif p_action='cancel' then
    update public.payments set status='cancelled',updated_at=now() where id=p_id returning * into p;
  else raise exception 'invalid_action'; end if;
  insert into public.payment_events(event_id,payment_id,kind,status)
    values('cash:'||p_id||':'||p_action,p_id,'cash.'||p_action,p.status) on conflict do nothing;
  return p;
end $$;

revoke all on function public.reserve_booking_payment(text,text,boolean,integer) from public,anon,authenticated;
revoke all on function public.apply_payment_verification(uuid,text,text,text,text,integer,text,text) from public,anon,authenticated;
revoke all on function public.change_cash_payment(uuid,text,text) from public,anon,authenticated;
grant execute on function public.reserve_booking_payment(text,text,boolean,integer) to service_role;
grant execute on function public.apply_payment_verification(uuid,text,text,text,text,integer,text,text) to service_role;
grant execute on function public.change_cash_payment(uuid,text,text) to service_role;

create or replace function public.unpaid_booking_payments(p_offset integer default 0)
returns jsonb language sql security definer set search_path = public as $$
  select jsonb_build_object('count', (select count(*) from public.booking_requests b
    where b.status in ('confirmed','completed') and not exists
      (select 1 from public.payments p where p.booking_id=b.id and p.status in ('paid','refunded'))),
    'bookings', coalesce((select jsonb_agg(to_jsonb(rows)) from (
      select b.id,b.name,b.sport,b.date,b.time,b.duration,b.status,
        (select p.status from public.payments p where p.booking_id=b.id and p.status<>'cancelled') as payment_status
      from public.booking_requests b where b.status in ('confirmed','completed') and not exists
        (select 1 from public.payments p where p.booking_id=b.id and p.status in ('paid','refunded'))
      order by b.created_at desc,b.id limit 50 offset greatest(0,p_offset)
    ) rows),'[]'::jsonb));
$$;
revoke all on function public.unpaid_booking_payments(integer) from public,anon,authenticated;
grant execute on function public.unpaid_booking_payments(integer) to service_role;

-- Do not alter billable details or decline a booking while it can still be paid.
create or replace function public.guard_booking_checkout()
returns trigger language plpgsql set search_path = public as $$
begin
  if exists(select 1 from public.payments where booking_id=old.id and status<>'cancelled') then
    if (new.sport,new.duration,new.date,new.time) is distinct from (old.sport,old.duration,old.date,old.time) then
      raise exception 'Cancel or resolve the payment before changing the booked service';
    end if;
    if new.status in ('pending','rejected','cancelled') and new.status<>old.status and exists
       (select 1 from public.payments where booking_id=old.id and status in ('pending','failed','paid')) then
      raise exception 'Cancel unpaid checkout or refund payment before declining the booking';
    end if;
  end if;
  return new;
end $$;
drop trigger if exists guard_booking_checkout on public.booking_requests;
create trigger guard_booking_checkout before update on public.booking_requests
for each row execute function public.guard_booking_checkout();
commit;

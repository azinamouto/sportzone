begin;

alter table public.booking_requests
  add column if not exists decline_reason text not null default '';

alter table public.booking_requests
  drop constraint if exists booking_requests_status_check;
alter table public.booking_requests
  add constraint booking_requests_status_check
  check (status in ('pending', 'confirmed', 'rejected', 'completed', 'cancelled'));

create or replace function public.guard_booking_checkout()
returns trigger language plpgsql set search_path = public as $$
begin
  if exists(select 1 from public.payments where booking_id=old.id and status<>'cancelled') then
    if (new.sport,new.duration,new.date,new.time) is distinct from (old.sport,old.duration,old.date,old.time) then
      raise exception 'Cancel or resolve the payment before changing the booked service';
    end if;
    if new.status in ('pending','rejected','cancelled') and new.status<>old.status and exists
       (select 1 from public.payments where booking_id=old.id and status in ('pending','failed','paid')) then
      raise exception 'Cancel unpaid checkout or refund payment before cancelling the booking';
    end if;
  end if;
  return new;
end $$;

drop trigger if exists guard_booking_checkout on public.booking_requests;
create trigger guard_booking_checkout before update on public.booking_requests
for each row execute function public.guard_booking_checkout();

commit;

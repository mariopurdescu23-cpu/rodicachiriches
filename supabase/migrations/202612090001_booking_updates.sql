-- Apply once to the existing Supabase project before using the updated booking flow.
alter table public.bookings add column if not exists email text;
alter table public.bookings add column if not exists manage_token_hash text;
grant insert (manage_token_hash) on public.bookings to anon;

create unique index if not exists bookings_manage_token_hash_unique
  on public.bookings (manage_token_hash)
  where manage_token_hash is not null;

-- Realtime subscriptions in the public calendar and admin dashboard need these tables
-- to be part of Supabase's realtime publication.
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'bookings'
  ) then
    alter publication supabase_realtime add table public.bookings;
  end if;
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'availability_blocks'
  ) then
    alter publication supabase_realtime add table public.availability_blocks;
  end if;
end $$;

create or replace function public.booking_by_manage_token(p_manage_token_hash text)
returns table(name text, date date, time text, status text)
language sql
security definer
set search_path = public
as $$
  select b.name, b.date, b.time, b.status
  from public.bookings b
  where p_manage_token_hash ~ '^[a-f0-9]{64}$'
    and b.manage_token_hash = lower(p_manage_token_hash)
  limit 1;
$$;

create or replace function public.cancel_booking_by_manage_token(p_manage_token_hash text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  b public.bookings%rowtype;
begin
  update public.bookings
  set status = 'cancelled'
  where manage_token_hash = lower(p_manage_token_hash)
    and p_manage_token_hash ~ '^[a-f0-9]{64}$'
    and status in ('new', 'confirmed')
  returning * into b;
  if not found then return jsonb_build_object('error', 'not_manageable'); end if;
  return jsonb_build_object('booking', jsonb_build_object('name', b.name, 'date', b.date, 'time', b.time, 'status', b.status), 'notificationSent', false);
end;
$$;

create or replace function public.reschedule_booking_by_manage_token(
  p_manage_token_hash text,
  p_new_date date,
  p_new_time text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  b public.bookings%rowtype;
  local_now timestamp := now() at time zone 'Europe/Bucharest';
begin
  select * into b
  from public.bookings
  where manage_token_hash = lower(p_manage_token_hash)
    and p_manage_token_hash ~ '^[a-f0-9]{64}$'
    and status in ('new', 'confirmed')
  for update;
  if not found then return jsonb_build_object('error', 'not_manageable'); end if;

  if p_new_date is null or p_new_time is null
    or p_new_date < local_now::date
    or p_new_date > (local_now::date + interval '1 year')::date
    or p_new_time not in ('08:00','09:00','10:00','11:00','12:00','13:00','14:00','15:00','16:00','17:00','18:00','19:00','20:00','21:00')
    or (p_new_date = local_now::date and p_new_time <= to_char(local_now, 'HH24:MI'))
  then
    return jsonb_build_object('error', 'invalid');
  end if;

  if exists (
    select 1 from public.availability_blocks ab
    where ab.date = p_new_date and (ab.time is null or ab.time = p_new_time)
  ) or exists (
    select 1 from public.bookings other
    where other.date = p_new_date and other.time = p_new_time
      and other.status <> 'cancelled' and other.id <> b.id
  ) then
    return jsonb_build_object('error', 'unavailable');
  end if;

  begin
    update public.bookings set date = p_new_date, time = p_new_time
    where id = b.id returning * into b;
  exception when unique_violation then
    return jsonb_build_object('error', 'unavailable');
  end;
  return jsonb_build_object('booking', jsonb_build_object('name', b.name, 'date', b.date, 'time', b.time, 'status', b.status), 'notificationSent', false);
end;
$$;

revoke all on function public.booking_by_manage_token(text) from public;
revoke all on function public.cancel_booking_by_manage_token(text) from public;
revoke all on function public.reschedule_booking_by_manage_token(text, date, text) from public;
grant execute on function public.booking_by_manage_token(text) to anon, authenticated;
grant execute on function public.cancel_booking_by_manage_token(text) to anon, authenticated;
grant execute on function public.reschedule_booking_by_manage_token(text, date, text) to anon, authenticated;

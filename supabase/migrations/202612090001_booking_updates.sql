-- Apply once to the existing Supabase project before using the updated booking flow.
alter table public.bookings add column if not exists email text;
alter table public.bookings add column if not exists manage_token_hash text;
grant insert (email) on public.bookings to anon;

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

-- Email addresses are written by the Edge Function using its service role key.
-- Public clients do not receive permission to read these addresses.

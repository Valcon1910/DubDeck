-- Maintenance switches: the owner turns a service off; everyone signed in sees it.
create table if not exists public.maintenance (
  service text primary key check (service in ('render', 'rapidapi', 'chat', 'multiplayer')),
  off boolean not null default false,
  updated_at timestamptz not null default now()
);
alter table public.maintenance enable row level security;
drop policy if exists maintenance_read on public.maintenance;
create policy maintenance_read on public.maintenance for select to authenticated using (true);
drop policy if exists maintenance_owner on public.maintenance;
create policy maintenance_owner on public.maintenance for all to authenticated
  using (public.is_chat_owner()) with check (public.is_chat_owner());
revoke all on public.maintenance from anon;
grant select, insert, update on public.maintenance to authenticated;
do $$ begin
  alter publication supabase_realtime add table public.maintenance;
exception when duplicate_object then null; end $$;

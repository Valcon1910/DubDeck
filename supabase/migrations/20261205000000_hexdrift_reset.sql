-- One-time Hexdrift records reset (5 December 2026). Every sync re-runs all
-- migrations, so a marker makes sure the records are only cleared once.
create table if not exists public.hexdrift_resets (id text primary key, at timestamptz not null default now());
alter table public.hexdrift_resets enable row level security;
revoke all on public.hexdrift_resets from anon, authenticated;
do $$
begin
  if not exists (select 1 from public.hexdrift_resets where id = '2026-12-05') then
    delete from public.hexdrift_records;
    insert into public.hexdrift_resets (id) values ('2026-12-05');
  end if;
end $$;

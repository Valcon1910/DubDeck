-- RapidAPI quota as last seen by any member's browser (from the API's rate-limit headers).
create table if not exists public.rapid_usage (
  api text primary key check (api in ('lookup', 'download')),
  remaining integer not null,
  quota integer,
  updated_at timestamptz not null default now()
);
alter table public.rapid_usage enable row level security;
drop policy if exists rapid_usage_read on public.rapid_usage;
create policy rapid_usage_read on public.rapid_usage for select to authenticated using (true);
revoke all on public.rapid_usage from anon, authenticated;
grant select on public.rapid_usage to authenticated;

create or replace function public.report_rapid_usage(p_api text, p_remaining integer, p_quota integer)
returns void language sql security definer set search_path = public as $$
  insert into public.rapid_usage (api, remaining, quota, updated_at)
  select p_api, greatest(p_remaining, 0), nullif(greatest(coalesce(p_quota, 0), 0), 0), now()
  where p_api in ('lookup', 'download') and public.me() is not null
  on conflict (api) do update set remaining = excluded.remaining, quota = coalesce(excluded.quota, rapid_usage.quota), updated_at = now();
$$;
revoke all on function public.report_rapid_usage(text, integer, integer) from public, anon;
grant execute on function public.report_rapid_usage(text, integer, integer) to authenticated;

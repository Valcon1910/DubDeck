-- Video calls stop at 95% of Cloudflare Realtime's free monthly data.
-- egress_mb: our own estimate from who watched whom; real_mb: what Cloudflare
-- reports (when an analytics token is set), checked every few minutes.
alter table public.call_usage add column if not exists egress_mb bigint not null default 0;
alter table public.call_usage add column if not exists real_mb bigint;
alter table public.call_usage add column if not exists checked_at timestamptz;

create or replace function public.add_call_usage(p_month text, p_minutes integer, p_mb bigint) returns void
language sql security definer set search_path = public as $$
  insert into public.call_usage (month, minutes, egress_mb) values (p_month, p_minutes, p_mb)
  on conflict (month) do update set minutes = call_usage.minutes + excluded.minutes,
    egress_mb = call_usage.egress_mb + excluded.egress_mb;
$$;
revoke all on function public.add_call_usage(text, integer, bigint) from public, anon, authenticated;

-- Each person's chosen camera quality (kbit/s), for the data estimate.
alter table public.call_members add column if not exists kbps integer;

-- Video calls in Chat (up to 10 people, through Cloudflare Realtime's SFU).
create table if not exists public.calls (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.conversations(id) on delete cascade,
  started_by text not null,
  started_at timestamptz not null default now(),
  ended_at timestamptz
);
create index if not exists calls_open on public.calls (conversation_id) where ended_at is null;

create table if not exists public.call_members (
  call_id uuid not null references public.calls(id) on delete cascade,
  email text not null,
  joined_at timestamptz not null default now(),
  left_at timestamptz,
  seen_at timestamptz not null default now(),
  -- Cloudflare session and the names of the tracks this member sends.
  session_id text,
  tracks jsonb not null default '[]',
  muted boolean not null default false,
  camera boolean not null default true,
  primary key (call_id, email)
);

-- Monthly use (participant-minutes), so calls stop before costing money.
create table if not exists public.call_usage (
  month text primary key,
  minutes integer not null default 0
);

alter table public.calls enable row level security;
alter table public.call_members enable row level security;
alter table public.call_usage enable row level security;

drop policy if exists calls_read on public.calls;
create policy calls_read on public.calls for select to authenticated
  using (public.is_participant(conversation_id) or public.is_chat_owner());
drop policy if exists call_members_read on public.call_members;
create policy call_members_read on public.call_members for select to authenticated
  using (exists (select 1 from public.calls c where c.id = call_id and (public.is_participant(c.conversation_id) or public.is_chat_owner())));
drop policy if exists call_usage_read on public.call_usage;
create policy call_usage_read on public.call_usage for select to authenticated using (public.is_chat_owner());

-- Writes go through the vortex-call function (service role) only.
revoke all on public.calls, public.call_members, public.call_usage from anon, authenticated;
grant select on public.calls, public.call_members, public.call_usage to authenticated;

do $$ begin alter publication supabase_realtime add table public.calls; exception when duplicate_object then null; end $$;
do $$ begin alter publication supabase_realtime add table public.call_members; exception when duplicate_object then null; end $$;

-- Maintenance switch for calls.
alter table public.maintenance drop constraint if exists maintenance_service_check;
alter table public.maintenance add constraint maintenance_service_check
  check (service in ('downloader', 'render', 'rapidapi', 'chat', 'multiplayer', 'calls'));

create or replace function public.add_call_minutes(p_month text, p_minutes integer) returns void
language sql security definer set search_path = public as $$
  insert into public.call_usage (month, minutes) values (p_month, p_minutes)
  on conflict (month) do update set minutes = call_usage.minutes + excluded.minutes;
$$;
revoke all on function public.add_call_minutes(text, integer) from public, anon, authenticated;

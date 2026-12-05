-- Personal email: each member can link one personal (non-school) address,
-- verified with a 6-digit code. Vortex sends messages and announcements there.
-- Only the vortex-email function writes this table (with the service key).
create table if not exists public.personal_emails (
  email text primary key references public.profiles (email) on delete cascade,
  personal text not null default '',
  verified boolean not null default false,
  notify boolean not null default true,
  pending text not null default '',
  code_hash text not null default '',
  code_expires timestamptz,
  tries int not null default 0,
  sends jsonb not null default '[]',
  updated_at timestamptz not null default now()
);
alter table public.personal_emails enable row level security;
drop policy if exists personal_emails_read on public.personal_emails;
-- You see your own; site owners see everyone's.
create policy personal_emails_read on public.personal_emails for select
  using (email = public.me() or public.is_chat_owner());
-- The code hash and send log stay server-side: only these columns are readable.
revoke all on public.personal_emails from anon, authenticated;
grant select (email, personal, verified, notify, pending, updated_at) on public.personal_emails to authenticated;

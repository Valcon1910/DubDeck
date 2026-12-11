-- A switch for the whole Downloader page (admins can still use it).
alter table public.maintenance drop constraint if exists maintenance_service_check;
alter table public.maintenance add constraint maintenance_service_check
  check (service in ('downloader', 'render', 'rapidapi', 'chat', 'multiplayer', 'calls'));
-- Starts in maintenance; only the first time (later changes come from Admin → Maintenance).
insert into public.maintenance (service, off, updated_at) values ('downloader', true, now())
  on conflict (service) do nothing;

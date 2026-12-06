-- Audit trail for the VPN / hidden-location check (edge function check-location-integrity).
--
-- One row each time a connection was blocked (VPN, Tor, hosting network) or flagged as a plain proxy. The raw IP is
-- never stored: only a salted hash (so repeat offenders can be recognised), the country that IP is in, and why.
-- Only the service role (the edge function) and admins reading through the SQL editor can see it.
--
-- NOT APPLIED. Apply together with deploying the function; the function works without this table (the audit insert is
-- best effort), the table just gives you a list of who was stopped and how often.

create table if not exists public.location_checks (
  id          bigint generated always as identity primary key,
  user_id     uuid references public.profiles(id) on delete set null,
  ip_hash     text not null,
  ip_country  text,
  blocked     boolean not null,
  reason      text,
  created_at  timestamptz not null default now()
);
create index if not exists location_checks_created_idx on public.location_checks (created_at desc);
create index if not exists location_checks_iphash_idx  on public.location_checks (ip_hash, created_at desc);
create index if not exists location_checks_user_idx    on public.location_checks (user_id, created_at desc) where user_id is not null;

alter table public.location_checks enable row level security;
revoke all on public.location_checks from anon, authenticated;

-- Keep 90 days.
-- (run from your existing cleanup cron:  delete from public.location_checks where created_at < now() - interval '90 days';)

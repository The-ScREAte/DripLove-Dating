-- NOT APPLIED. Written with the webhook hardening of 2026-12-11; apply when you are ready (the webhooks work without it).
--
-- "The same notification twice changes nothing": apple-app-store-webhook (notificationUUID) and google-play-webhook (Pub/Sub
-- messageId) write the id of every notification they have fully processed here, and acknowledge a redelivery without applying
-- it again. Until this table exists both webhooks skip the check and behave as before (their updates were already repeatable).
--
-- Only the service role (the edge functions) touches it: row level security is on and there is no policy.

create table if not exists public.iap_notification_log (
  provider        text        not null check (provider in ('apple', 'google')),
  notification_id text        not null,
  processed_at    timestamptz not null default now(),
  primary key (provider, notification_id)
);

alter table public.iap_notification_log enable row level security;
revoke all on public.iap_notification_log from public, anon, authenticated;

create index if not exists iap_notification_log_processed_at_idx on public.iap_notification_log (processed_at);

comment on table public.iap_notification_log is
  'Store notifications already processed (Apple notificationUUID, Google Pub/Sub messageId). Rows older than ~90 days can be deleted.';

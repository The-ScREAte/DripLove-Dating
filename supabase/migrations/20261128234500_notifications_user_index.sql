-- public.notifications (~1.1 million rows, ~480 MB) had no index except its primary key, so every app launch's
-- "my unread notifications" query (user_id = me AND is_read = false ORDER BY created_at DESC) read the whole table.
-- It only stayed fast while the table happened to sit in memory; once it didn't, the query hit the 8 s statement
-- timeout for everyone and the waiting requests exhausted the database's connection slots (2026-11-28).
--
-- CONCURRENTLY: built without locking the table (the app keeps working). It cannot run inside a transaction block,
-- so apply this file on its own.
create index concurrently if not exists notifications_user_created_idx
  on public.notifications (user_id, created_at desc);

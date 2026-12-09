-- =====================================================================================
-- "Break the ice": a REPLY to a hello is a MATCH  (owner, 2026-12-09: "when the other user sees the hello and replies
-- back it should be a match - it didn't when I did it").
--
-- WHAT WAS WRONG
--   Since 20261128150000_icebreakers_as_chats.sql a hello opens the conversation at once, and the other person "answers
--   simply by replying in the chat". The reply trigger (icebreaker_on_reply) only flipped the hello to 'accepted', which
--   stops the 24h clock. Unlike the ORIGINAL accept flow (respond_icebreaker in 20261128120000_icebreakers_weekly_24h.sql,
--   which inserted both likes and let the normal match push go out), it
--     - recorded NO like from the person who replied, so the pair was never a real mutual like, and
--     - sent NO "It's a match" notification, so nobody was told.
--   (Checked on the live database 2026-12-09: every 'accepted' hello had like_sender_to_recipient = true and
--   like_recipient_to_sender = false.)
--
-- WHAT THIS CHANGES  (only the reply trigger function + copy; the tables, RPCs and the 24h expiry are untouched)
--   When the recipient replies to a hello that is still pending:
--     1. the hello becomes 'accepted'                                   (as before)
--     2. the replier's like is recorded, so it is a REAL MUTUAL LIKE    (the hello already recorded the sender's)
--          - not charged to the replier's daily like limit and no "someone liked you" push: the same guards the hello
--            itself uses (app.icebreaker_send / app.icebreaker_accept, already honoured by the live triggers)
--          - the match row already exists since the hello, so create_match_on_mutual_like is a no-op (no duplicate)
--     3. the person who said hi first gets the "It's a match" push (type 'match', opens the chat). It has its own copy
--        ("X replied to your hello"): the generic match copy says "Say hello", wrong for someone who already did.
--   Every step is guarded: a failure is only logged as a warning and NEVER blocks or fails the reply itself.
--   Only the FIRST reply does this (status must still be 'pending'), so later messages are untouched.
--
-- Builds on 20261128150000_icebreakers_as_chats.sql, 20261128160000_icebreaker_counts_as_like.sql.
-- Kept out of supabase/migrations/ until approved. To apply: move it into supabase/migrations/ (same name without
-- _for_review) and run it, then run the verification SQL at the bottom.
-- Run the WHOLE file in one go (SQL editor "Run", `supabase db push`, or apply_migration).
-- Tested 2026-12-09 on a replica holding the byte-identical live function bodies (PostgreSQL 17.4): the reply saves even if
-- every step inside the trigger fails; a second reply sends nothing; the tidy-up would add exactly 2 likes on production.
-- =====================================================================================

-- ---------- push copy for this moment ------------------------------------------------------------------
insert into public.push_copy_variants (kind, title, body)
select v.kind, v.title, v.body
from (values
  ('icebreaker_match', '{name} replied to your hello', 'It''s a match.'),
  ('icebreaker_match', 'It''s a match with {name}',    'Your hello got an answer.'),
  ('icebreaker_match', '{name} said hi back',          'You two matched.'),
  ('icebreaker_match', 'Your hello worked',            '{name} wrote back. It''s a match.'),
  ('icebreaker_match', 'You and {name} matched',       '{name} answered your hello.')
) as v(kind, title, body)
where not exists (select 1 from public.push_copy_variants c where c.kind = v.kind and c.title = v.title);

-- ---------- the reply = the match --------------------------------------------------------------------------
create or replace function public.icebreaker_on_reply()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  r       public.icebreakers%rowtype;
  v_name  text;
  v_title text;
  v_body  text;
begin
  -- the first reply of the person a hello was sent to (a later message finds nothing pending and does nothing)
  select * into r from public.icebreakers
   where match_id = new.match_id and status = 'pending' and recipient_id = new.sender_id
   order by created_at desc
   limit 1
   for update;
  if not found then
    return new;
  end if;

  -- 1. answered: the 24h clock stops
  update public.icebreakers set status = 'accepted', responded_at = now() where id = r.id;

  -- 2. their yes: a real mutual like. Same guards as the hello's own like: not charged to their daily limit, and no
  --    "someone liked you" push. The match row already exists, so no second match is made.
  begin
    perform set_config('app.icebreaker_accept', '1', true);
    perform set_config('app.icebreaker_send', '1', true);
    insert into public.likes (liker_id, liked_id) values (new.sender_id, r.sender_id) on conflict do nothing;
    perform set_config('app.icebreaker_accept', '', true);
    perform set_config('app.icebreaker_send', '', true);
  exception when others then
    perform set_config('app.icebreaker_accept', '', true);
    perform set_config('app.icebreaker_send', '', true);
    raise warning 'icebreaker_on_reply: recording the like failed: %', sqlerrm;
  end;

  -- 3. tell the person who said hi first: "It's a match" (same push + tap target as every other new match)
  begin
    select public.push_name(p.first_name) into v_name from public.profiles p where p.id = new.sender_id;
    v_title := null; v_body := null;
    select c.title, c.body into v_title, v_body
    from public.pick_push_copy(r.sender_id, 'icebreaker_match',
                               jsonb_build_object('name', coalesce(nullif(v_name, ''), 'someone new'))) c;

    perform net.http_post(
      url := 'https://tgjsyyihabsovironesw.supabase.co/functions/v1/send-push-notification',
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'x-cron-secret', (select value from public.internal_secrets where key = 'worker_cron_secret'),
        'Authorization', 'Bearer ' || (select s.value from public.internal_secrets s where s.key = 'notification_cron_anon_key')
      ),
      body := jsonb_build_object(
        'title', coalesce(v_title, 'It''s a match'),
        'body', coalesce(nullif(v_body, ''), coalesce(nullif(v_name, ''), 'Someone new') || ' replied to your hello.'),
        'userId', r.sender_id,
        'type', 'match',
        'category', 'event',
        'kind', 'match',
        'dedupeKey', 'match:' || new.sender_id,
        'data', jsonb_build_object('matchId', new.match_id, 'senderId', new.sender_id)
      )
    );
  exception when others then
    raise warning 'icebreaker_on_reply: the match push failed: %', sqlerrm;
  end;

  return new;
exception when others then
  raise warning 'icebreaker_on_reply failed: %', sqlerrm;
  return new;
end;
$$;

-- (the trigger trg_icebreaker_on_reply on public.chats already points at this function; nothing to re-create)

-- ---------- one-time tidy-up: hellos answered BEFORE this fix get the replier's like too (silent: no push) ----
-- Only where the conversation still exists, nobody is blocked, and the like is really missing.
do $$
begin
  perform set_config('app.icebreaker_accept', '1', true);
  perform set_config('app.icebreaker_send', '1', true);
  insert into public.likes (liker_id, liked_id)
  select i.recipient_id, i.sender_id
  from public.icebreakers i
  where i.status = 'accepted'
    and exists (select 1 from public.matches m where m.id = i.match_id)
    and not exists (select 1 from public.likes l where l.liker_id = i.recipient_id and l.liked_id = i.sender_id)
    and not exists (select 1 from public.blocks b
                    where (b.blocker_id = i.recipient_id and b.blocked_id = i.sender_id)
                       or (b.blocker_id = i.sender_id and b.blocked_id = i.recipient_id))
  on conflict do nothing;
  perform set_config('app.icebreaker_accept', '', true);
  perform set_config('app.icebreaker_send', '', true);
end;
$$;

-- =====================================================================================
-- VERIFY (after applying)
--   -- no answered hello is missing the replier's like any more (expect 0; blocked pairs are skipped on purpose,
--   -- exactly as the tidy-up skips them):
--   select count(*) from public.icebreakers i
--   where i.status = 'accepted' and exists (select 1 from public.matches m where m.id = i.match_id)
--     and not exists (select 1 from public.likes l where l.liker_id = i.recipient_id and l.liked_id = i.sender_id)
--     and not exists (select 1 from public.blocks b
--                     where (b.blocker_id = i.recipient_id and b.blocked_id = i.sender_id)
--                        or (b.blocker_id = i.sender_id and b.blocked_id = i.recipient_id));
--   -- the copy is there (expect 5):
--   select count(*) from public.push_copy_variants where kind = 'icebreaker_match' and active;
--   -- then do a real test with two TEST accounts: A says hi to B; B replies; A receives "X replied to your hello" and the
--   -- like row B -> A exists. A second reply from B must send nothing more.
--
-- UNDO (restores the previous behaviour: reply only flips the status)
--   create or replace function public.icebreaker_on_reply() returns trigger language plpgsql security definer
--   set search_path = public, pg_temp as $f$
--   begin
--     update public.icebreakers set status = 'accepted', responded_at = now()
--      where match_id = new.match_id and status = 'pending' and recipient_id = new.sender_id;
--     return new;
--   exception when others then raise warning 'icebreaker_on_reply failed: %', sqlerrm; return new;
--   end; $f$;
--   update public.push_copy_variants set active = false where kind = 'icebreaker_match';
--   (the likes added by the tidy-up/replies are real mutual likes and are left in place)
-- =====================================================================================

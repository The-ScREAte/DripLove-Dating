-- =====================================================================================
-- OPTIONAL: tell the person who said hi first when the other person LIKES THEM BACK.
--
-- WHY (found while testing 20261209010000_queue_rules_one_source_of_truth_for_review.sql on a replica, 2026-12-09)
--   A hello can be answered two ways: by replying in the chat, or by liking back (Discover, Circle, Liked Me).
--   The reply path now sends "X replied to your hello - it's a match" (20261209000000_icebreaker_reply_is_a_match).
--   A like-back stops the 24 h clock (20261209010000) but sends nothing, because the match row already exists from the
--   hello, so the normal "new match" push never fires. The person who said hi never learns that it worked.
--
-- WHAT THIS DOES
--   - adds three push copy variants of their own (kind 'icebreaker_liked_back'): the reply wording ("replied to your
--     hello") would be wrong for a like;
--   - replaces icebreaker_on_like_back so that, when a pending hello is answered by a like-back, the sender gets ONE
--     "It's a match" push (same type, tap target and dedupe key as every other match push, so a reply and a like-back
--     together can never notify twice). A failure in the push is only logged and NEVER blocks the like.
--   Nothing else changes: the lock-down (EXECUTE) of the function stays as 20261209010000 set it.
--
-- This is a product choice (one more notification type), so it is its own file. Skip it and everything else still works.
-- Apply AFTER 20261209010000_queue_rules_one_source_of_truth_for_review.sql, as ONE batch.
-- Tested 2026-12-09 on a replica holding the byte-identical live function bodies (PostgreSQL 17.4): one push, none on
-- unrelated likes, none for a hello that is not pending, no double push with a reply, and the like always saves.
-- Kept out of supabase/migrations/ until approved.
-- =====================================================================================

insert into public.push_copy_variants (kind, title, body)
select v.kind, v.title, v.body
from (values
  ('icebreaker_liked_back', '{name} liked you back',       'It''s a match.'),
  ('icebreaker_liked_back', 'It''s a match with {name}',   'Your hello got a like back.'),
  ('icebreaker_liked_back', 'You and {name} matched',      '{name} liked you back.')
) as v(kind, title, body)
where not exists (select 1 from public.push_copy_variants c where c.kind = v.kind and c.title = v.title);

create or replace function public.icebreaker_on_like_back()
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
  -- the person a hello was sent to liked the sender back (Discover, Circle or Liked Me): that is the answer
  update public.icebreakers
     set status = 'accepted', responded_at = now()
   where recipient_id = new.liker_id and sender_id = new.liked_id and status = 'pending'
  returning * into r;
  if not found then
    return new;
  end if;

  -- tell the person who said hi first (same push + tap target as every other new match)
  begin
    select public.push_name(p.first_name) into v_name from public.profiles p where p.id = new.liker_id;
    v_title := null; v_body := null;
    select c.title, c.body into v_title, v_body
    from public.pick_push_copy(r.sender_id, 'icebreaker_liked_back',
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
        'body', coalesce(nullif(v_body, ''), coalesce(nullif(v_name, ''), 'Someone new') || ' liked you back.'),
        'userId', r.sender_id,
        'type', 'match',
        'category', 'event',
        'kind', 'match',
        'dedupeKey', 'match:' || new.liker_id,
        'data', jsonb_build_object('matchId', r.match_id, 'senderId', new.liker_id)
      )
    );
  exception when others then
    raise warning 'icebreaker_on_like_back: the match push failed: %', sqlerrm;
  end;
  return new;
exception when others then
  raise warning 'icebreaker_on_like_back failed: %', sqlerrm;
  return new;
end;
$$;

-- =====================================================================================
-- VERIFY (after applying)
--   -- the copy is there (expect 3):
--   select count(*) from public.push_copy_variants where kind = 'icebreaker_liked_back' and active;
--   -- the function is the new one and still locked down (expect: true, false):
--   select pg_get_functiondef('public.icebreaker_on_like_back()'::regprocedure) like '%icebreaker_liked_back%' as is_new,
--          has_function_privilege('authenticated', 'public.icebreaker_on_like_back()', 'execute') as authenticated_can_run;
--   -- then a real test with two TEST accounts: A says hi to B; B opens Liked Me / Discover and likes A back; A receives
--   -- "B liked you back". A reply from B afterwards sends nothing more.
--
-- UNDO (back to: a like-back only stops the 24 h clock, no push)
--   update public.push_copy_variants set active = false where kind = 'icebreaker_liked_back';
--   create or replace function public.icebreaker_on_like_back() returns trigger language plpgsql security definer
--   set search_path = public, pg_temp as $f$
--   begin
--     update public.icebreakers set status = 'accepted', responded_at = now()
--      where recipient_id = new.liker_id and sender_id = new.liked_id and status = 'pending';
--     return new;
--   exception when others then raise warning 'icebreaker_on_like_back failed: %', sqlerrm; return new;
--   end; $f$;
-- =====================================================================================

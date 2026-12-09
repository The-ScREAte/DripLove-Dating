-- =====================================================================================
-- QUEUE RULES: ONE definition of "who must never be shown to this member", used by every list that picks people
-- for them (owner, 2026-12-09: "apply the best practice of who should show in the queue and who shouldn't - the rules
-- need to be clean").
--
-- WHAT WAS WRONG (checked on the live database, 2026-12-09)
--   Every queue had its OWN, different idea of who to leave out, and the main ones trusted the phone:
--     DripCheck deck  get_random_discover_profiles  only "active, not admin, archived flag" + whatever id list the app sent.
--     Circle pools    get_circle_category_profiles  same: only the list the app sent.
--     Sign / Energy   get_sign_match_pool, get_energy_match_pool   nothing at all (the app subtracted afterwards).
--     Daily picks     recommendation_excluded_ids   the complete set (likes, recent passes, matches, blocks, cooldowns,
--                                                   pending hellos) - but only the picks used it.
--   The app does build the right list itself (about 7 queries on every deck load), so normally it works. But if that
--   list is stale, empty (new phone, cleared storage), or a request fails, someone you already liked, matched, blocked or
--   said hi to can come back into the queue. And a hello that was DECLINED was not on any server-side list.
--
-- WHAT THIS CHANGES
--   1. public.queue_hidden_ids(viewer)  - the ONE canonical set. Never shown to a member:
--        themself; everyone they liked; everyone they passed in the last 30 days; everyone they are matched with
--        (this includes an open "say hi first" conversation); anyone blocked either way; an active unmatch cool-down;
--        a hello in either direction that is still waiting (not past its 24 h) or was declined (for good).
--      Internal only (same lock-down as recommendation_excluded_ids): members cannot ask about someone else.
--   2. recommendation_excluded_ids now just returns that set (one definition, nothing to drift).
--   3. The queue builders subtract it ON THE SERVER, on top of whatever list the app sends (which stays as a speed-up
--      for swipes that are not saved yet): the DripCheck deck, both Circle pool overloads, the Sign and Energy pools.
--      The patches are exact text replacements of the LIVE function bodies and abort loudly if the live text is not what
--      was reviewed, so nothing else in them can change by accident.
--   4. A hello is also answered when the other person LIKES BACK (Discover, Circle or Liked Me), not only when they
--      reply in the chat: the 24 h clock stops and the conversation stays. (Before, the hello kept counting down and the
--      chat showed a timer even though they had matched.)
--
-- NOT CHANGED: count_circle_profiles (a plain invoker count for the category tiles; the app passes its list), Liked Me
-- (get_likers_*; separate rules), the rank/score maths, the 30-day pass memory, reciprocal orientation (the app applies it
-- through one shared function), country entitlement.
--
-- Builds on 20261128150000_icebreakers_as_chats.sql and 20261209000000_icebreaker_reply_is_a_match_for_review.sql.
-- Kept out of supabase/migrations/ until approved. Apply AFTER the reply-is-a-match file.
-- Run the WHOLE file in one go (SQL editor "Run", `supabase db push`, or apply_migration), not statement by statement: if a
-- later statement failed half-way, the earlier patches would stay applied (harmless, and a re-run finishes the job).
-- Tested 2026-12-09 on a replica holding the byte-identical live function bodies (PostgreSQL 17.4): every check passed,
-- the patches are idempotent, and a wrong anchor aborts with nothing changed.
-- =====================================================================================

-- ---------- 1. the canonical hidden set ------------------------------------------------------------------------
create or replace function public.queue_hidden_ids(p_viewer uuid)
returns uuid[]
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(array_agg(distinct x) filter (where x is not null), '{}'::uuid[])
  from (
    select p_viewer as x
    -- I already said yes
    union all select l.liked_id from public.likes l where l.liker_id = p_viewer
    -- I said no recently (a pass is remembered for 30 days)
    union all select ps.passed_id from public.passes ps
      where ps.passer_id = p_viewer and ps.passed_at >= now() - interval '30 days'
    -- already matched, which includes a conversation opened by a hello
    union all select case when m.user1_id = p_viewer then m.user2_id else m.user1_id end
      from public.matches m where m.user1_id = p_viewer or m.user2_id = p_viewer
    -- blocked, either way (never reveals who blocked whom)
    union all select b.blocked_id from public.blocks b where b.blocker_id = p_viewer
    union all select b.blocker_id from public.blocks b where b.blocked_id = p_viewer
    -- unmatched recently: both stay out of each other's queue for the cool-down
    union all select case when c.user1_id = p_viewer then c.user2_id else c.user1_id end
      from public.match_cooldowns c
      where (c.user1_id = p_viewer or c.user2_id = p_viewer) and c.expires_at > now()
    -- a hello between us, either direction: while it waits for its answer, and for good if it was declined
    union all select case when i.sender_id = p_viewer then i.recipient_id else i.sender_id end
      from public.icebreakers i
      where (i.sender_id = p_viewer or i.recipient_id = p_viewer)
        and ((i.status = 'pending' and i.expires_at > now()) or i.status = 'declined')
  ) s;
$$;

-- Same lock-down as recommendation_excluded_ids: only the server-side queue builders (SECURITY DEFINER) call it.
revoke all on function public.queue_hidden_ids(uuid) from public, anon, authenticated;
grant execute on function public.queue_hidden_ids(uuid) to service_role;

-- ---------- 2. one definition: the picks use the same set -------------------------------------------------------
create or replace function public.recommendation_excluded_ids(p_user_id uuid)
returns uuid[]
language sql
stable
security definer
set search_path = ''
as $$
  select public.queue_hidden_ids(p_user_id);
$$;

-- ---------- 3. every queue builder subtracts it on the server ---------------------------------------------------
-- Exact-text patches of the live bodies. Each anchor must be found exactly once, or the whole migration aborts.
create or replace function pg_temp.patch_queue_fn(p_sig text, p_anchor text, p_replacement text)
returns void
language plpgsql
as $$
declare
  v_def  text;
  v_new  text;
  v_hits int;
begin
  select pg_get_functiondef(p_sig::regprocedure) into v_def;
  if position(p_replacement in v_def) > 0 then
    return;  -- already applied: running this file twice is harmless
  end if;
  v_hits := (length(v_def) - length(replace(v_def, p_anchor, ''))) / length(p_anchor);
  if v_hits <> 1 then
    raise exception 'queue rules: expected exactly 1 anchor in %, found % - the live function is not what was reviewed', p_sig, v_hits;
  end if;
  v_new := replace(v_def, p_anchor, p_replacement);
  if position('queue_hidden_ids' in v_new) = 0 then
    raise exception 'queue rules: patch of % did not apply', p_sig;
  end if;
  execute v_new;
end;
$$;

-- DripCheck deck: the exclusion CTE
select pg_temp.patch_queue_fn(
  'public.get_random_discover_profiles(text[],text[],boolean,uuid[],integer,double precision,double precision,double precision,uuid[])',
  $a$select distinct x as id from unnest(coalesce(p_excluded_ids, '{}'::uuid[])) x$a$,
  $b$select distinct x as id from unnest(coalesce(p_excluded_ids, '{}'::uuid[]) || public.queue_hidden_ids(auth.uid())) x$b$
);

-- Circle pools (both overloads). The scalar sub-select makes it ONE evaluation per call, not one per row.
select pg_temp.patch_queue_fn(
  'public.get_circle_category_profiles(text[],text[],text,uuid[],integer,text,text[],boolean,text,boolean,boolean,boolean)',
  $a$AND NOT (p.id = ANY(COALESCE(p_excluded_ids, ARRAY[]::uuid[])))$a$,
  $b$AND NOT (p.id = ANY(COALESCE(p_excluded_ids, ARRAY[]::uuid[]) || (SELECT public.queue_hidden_ids(auth.uid()))))$b$
);
select pg_temp.patch_queue_fn(
  'public.get_circle_category_profiles(text[],text[],text,uuid[],integer,text,text[],boolean,text,boolean,boolean,boolean,boolean,double precision,double precision,double precision)',
  $a$AND NOT (p.id = ANY(COALESCE(p_excluded_ids, ARRAY[]::uuid[])))$a$,
  $b$AND NOT (p.id = ANY(COALESCE(p_excluded_ids, ARRAY[]::uuid[]) || (SELECT public.queue_hidden_ids(auth.uid()))))$b$
);

-- Sign + Energy pools: a "hidden" CTE, computed once, and one extra condition on the candidates
select pg_temp.patch_queue_fn(
  'public.get_energy_match_pool(text[],integer)',
  $a$codes AS MATERIALIZED ($a$,
  $b$hidden AS MATERIALIZED (SELECT unnest(public.queue_hidden_ids(auth.uid())) AS id),
  codes AS MATERIALIZED ($b$
);
select pg_temp.patch_queue_fn(
  'public.get_energy_match_pool(text[],integer)',
  $a$WHERE p.id <> vw.id$a$,
  $b$WHERE p.id <> vw.id
      AND NOT EXISTS (SELECT 1 FROM hidden h WHERE h.id = p.id)$b$
);
select pg_temp.patch_queue_fn(
  'public.get_sign_match_pool(text[],integer[],text[],integer,integer,integer)',
  $a$codes AS MATERIALIZED ($a$,
  $b$hidden AS MATERIALIZED (SELECT unnest(public.queue_hidden_ids(auth.uid())) AS id),
  codes AS MATERIALIZED ($b$
);
select pg_temp.patch_queue_fn(
  'public.get_sign_match_pool(text[],integer[],text[],integer,integer,integer)',
  $a$WHERE p.id <> vw.id$a$,
  $b$WHERE p.id <> vw.id
      AND NOT EXISTS (SELECT 1 FROM hidden h WHERE h.id = p.id)$b$
);

-- ---------- 4. a like-back also answers a waiting hello ---------------------------------------------------------
create or replace function public.icebreaker_on_like_back()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  -- the person a hello was sent to liked the sender back (Discover, Circle or Liked Me): that is the answer
  update public.icebreakers
     set status = 'accepted', responded_at = now()
   where recipient_id = new.liker_id and sender_id = new.liked_id and status = 'pending';
  return new;
exception when others then
  raise warning 'icebreaker_on_like_back failed: %', sqlerrm;
  return new;
end;
$$;

-- Trigger functions are never called directly; keep them as locked down as the other icebreaker triggers.
revoke all on function public.icebreaker_on_like_back() from public, anon, authenticated;
grant execute on function public.icebreaker_on_like_back() to service_role;

drop trigger if exists trg_icebreaker_on_like_back on public.likes;
create trigger trg_icebreaker_on_like_back
  after insert on public.likes
  for each row execute function public.icebreaker_on_like_back();

-- =====================================================================================
-- VERIFY (after applying)
--   -- the canonical function exists and is locked down (expect: authenticated_can_run = false):
--   select has_function_privilege('authenticated', 'public.queue_hidden_ids(uuid)', 'execute');
--   -- every patched builder now mentions it (expect 5 rows: the deck, both Circle overloads, Energy, Sign):
--   select p.oid::regprocedure from pg_proc p
--   where p.proname in ('get_random_discover_profiles','get_circle_category_profiles','get_energy_match_pool','get_sign_match_pool')
--     and pg_get_functiondef(p.oid) like '%queue_hidden_ids%';
--   -- the trigger is there:
--   select tgname from pg_trigger where tgname = 'trg_icebreaker_on_like_back';
--
-- UNDO (restores the previous behaviour)
--   drop trigger if exists trg_icebreaker_on_like_back on public.likes;
--   drop function if exists public.icebreaker_on_like_back();
--   -- put the builders back by running their previous definitions (20261128233000_fair_nearby_deck_order.sql for the
--   -- deck, the Circle/pool migrations for the others), or remove the " || public.queue_hidden_ids(auth.uid())" /
--   -- "hidden" additions; then:
--   create or replace function public.recommendation_excluded_ids(p_user_id uuid) returns uuid[] language sql stable
--   security definer set search_path = '' as $f$ <the 8-line union from 20261128180000_daily_five_picks.sql> $f$;
--   drop function if exists public.queue_hidden_ids(uuid);
-- =====================================================================================

-- Streak rewards: the daily login streak now pays.
--
--   day 3  -> 1 free Boost      day 7  -> 1 free Boost      day 30 -> 3 free Boosts
--
-- A reward is a CREDIT: one redeemable Boost. It is spent by the existing Boost button when today's free Boost is already
-- used (the free daily Boost always goes first), as a normal boost of kind 'reward' (15 minutes, same placement, same
-- "Your Boost is on" / "has ended" pushes, same win badges).
--
-- Rules (all server side - the app only shows them):
--   * one reward per milestone per streak run (unique user + milestone + the date the run started);
--   * day 3 can repeat only once the last day-3 reward is 6 days old, so restarting 3-day runs cannot be farmed;
--   * Silver / Gold members already Boost any time: their milestones are celebrated (the streak card) but hand out no
--     credits. Credits earned while free stay on the account (they are used again if the member drops back to free);
--   * credits do not expire;
--   * old app versions keep working: record_daily_login keeps its signature and result, get_my_boost only ADDS a key,
--     and a 'reward' boost looks like a free one to them.
--
-- Functions REPLACED here (CREATE OR REPLACE, bodies identical to the live ones except the lines marked STREAK REWARDS):
--   public.record_daily_login(uuid)   public.activate_boost()   public.get_my_boost()
-- Functions ADDED: grant_streak_reward(uuid,int) and consume_streak_credit(uuid) (internal: not callable by clients),
--   take_streak_reward() (the app asks once after the daily login for the reward to announce).
-- Table ADDED: public.streak_rewards (RLS on, no client access; every read/write goes through the functions above).
-- Constraint CHANGED: profile_boosts_kind_check now also allows 'reward'.
--
-- Everything not listed (get_boosted_profiles_for_me, get_random_discover_profiles, send_boost_end_pushes,
-- send_boost_nudges, get_boost_wins, boost_next_free_at, trim_feed_boosts, boost_unseen_profiles) was audited and needs no
-- change: they only special-case kind = 'premium' (cross-country reach) and treat every other kind like a free boost,
-- and boost_next_free_at counts kind = 'free' only, so a reward boost never shortens or lengthens the free window.
--
-- ROLLBACK (only if needed; credits already earned would be lost):
--   1. re-create the three replaced functions from the previous migrations (record_daily_login: 20260920180000 + ownership
--      guard from 20261127120000; activate_boost / get_my_boost: 20261128200000 + 20261210040000);
--   2. delete from public.profile_boosts where kind = 'reward';
--   3. alter table public.profile_boosts drop constraint profile_boosts_kind_check,
--        add constraint profile_boosts_kind_check check (kind = any (array['free'::text, 'premium'::text]));
--   4. drop function public.take_streak_reward(); drop function public.consume_streak_credit(uuid);
--      drop function public.grant_streak_reward(uuid, integer); drop table public.streak_rewards;

-- 1) A boost may now be of kind 'reward'.
alter table public.profile_boosts drop constraint if exists profile_boosts_kind_check;
alter table public.profile_boosts
  add constraint profile_boosts_kind_check check (kind = any (array['free'::text, 'premium'::text, 'reward'::text]));

-- 2) The ledger.
create table if not exists public.streak_rewards (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references public.profiles(id) on delete cascade,
  milestone    integer not null check (milestone in (3, 7, 30)),
  -- the UTC date the streak run began (today - current_streak + 1): one reward per milestone per run
  streak_start date not null,
  credits      integer not null check (credits > 0),
  used         integer not null default 0,
  granted_at   timestamptz not null default now(),
  -- set when the app has been told (take_streak_reward), so the celebration shows once
  announced_at timestamptz,
  constraint streak_rewards_used_within_credits check (used >= 0 and used <= credits),
  constraint streak_rewards_once_per_run unique (user_id, milestone, streak_start)
);
create index if not exists streak_rewards_open_idx on public.streak_rewards (user_id, granted_at) where used < credits;
alter table public.streak_rewards enable row level security;
revoke all on public.streak_rewards from anon, authenticated;

-- 3) Granting (internal).
create or replace function public.grant_streak_reward(p_user uuid, p_streak integer)
returns void
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_credits integer := case p_streak when 3 then 1 when 7 then 1 when 30 then 3 else 0 end;
begin
  if v_credits = 0 then
    return;
  end if;
  -- Silver / Gold already Boost any time: celebrated in the app, nothing to hand out.
  if public.user_is_premium_now(p_user) then
    return;
  end if;
  -- Day 3 repeats only 6 days after the last one (restart-and-redo cannot be farmed).
  if p_streak = 3 and exists (
    select 1 from public.streak_rewards r
    where r.user_id = p_user and r.milestone = 3 and r.granted_at > now() - interval '6 days'
  ) then
    return;
  end if;
  insert into public.streak_rewards (user_id, milestone, streak_start, credits)
  values (p_user, p_streak, (now() at time zone 'utc')::date - p_streak + 1, v_credits)
  on conflict (user_id, milestone, streak_start) do nothing;
end;
$function$;

-- 4) Spending (internal; called by activate_boost inside its per-member advisory lock).
create or replace function public.consume_streak_credit(p_user uuid)
returns uuid
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_id uuid;
begin
  select r.id into v_id
  from public.streak_rewards r
  where r.user_id = p_user and r.used < r.credits
  order by r.granted_at, r.id
  limit 1
  for update;
  if v_id is null then
    return null;
  end if;
  update public.streak_rewards set used = used + 1 where id = v_id;
  return v_id;
end;
$function$;

-- 5) The app asks once after the daily login: "is there a reward to tell the member about?" Marks what it returns as
--    announced, so the celebration shows once (a second device / a retry gets an empty list). Rewards older than 2 days
--    are marked announced without being returned (a "Day 3!" card two days late would only confuse).
create or replace function public.take_streak_reward()
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_uid uuid := auth.uid();
  v_rewards jsonb;
  v_available integer;
begin
  if v_uid is null then
    return jsonb_build_object('rewards', '[]'::jsonb, 'credits_available', 0, 'eligible', false);
  end if;

  with taken as (
    update public.streak_rewards r
       set announced_at = now()
     where r.user_id = v_uid and r.announced_at is null
    returning r.milestone, r.credits, r.granted_at
  )
  select coalesce(jsonb_agg(jsonb_build_object('milestone', t.milestone, 'credits', t.credits, 'granted_at', t.granted_at)
                            order by t.granted_at) filter (where t.granted_at > now() - interval '2 days'), '[]'::jsonb)
    into v_rewards
  from taken t;

  select coalesce(sum(r.credits - r.used), 0)::integer into v_available
  from public.streak_rewards r where r.user_id = v_uid;

  return jsonb_build_object(
    'rewards', v_rewards,
    'credits_available', v_available,
    -- Silver / Gold: the streak card still celebrates, but there is no "free Boost in N days" to promise
    'eligible', not public.user_is_premium_now(v_uid)
  );
end;
$function$;

-- 6) record_daily_login: unchanged except the STREAK REWARDS block (a failure there never blocks the login streak).
CREATE OR REPLACE FUNCTION public.record_daily_login(p_user_id uuid)
 RETURNS TABLE(current_streak integer, longest_streak integer, is_new_day boolean)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_last_date date;
  v_current integer;
  v_longest integer;
  v_today date := (now() AT TIME ZONE 'utc')::date;
  v_is_new boolean := false;
BEGIN /*ownership_guard*/ IF auth.role() IN ('anon','authenticated') AND auth.uid() IS DISTINCT FROM p_user_id THEN RAISE EXCEPTION 'Not authorized' USING ERRCODE = '42501'; END IF;
  SELECT p.last_streak_date, p.current_streak, p.longest_streak
  INTO v_last_date, v_current, v_longest
  FROM public.profiles p
  WHERE p.id = p_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN;
  END IF;

  IF v_last_date IS NULL OR v_last_date < v_today - 1 THEN
    v_current := 1;
    v_is_new := true;
  ELSIF v_last_date = v_today - 1 THEN
    v_current := v_current + 1;
    v_is_new := true;
  ELSIF v_last_date = v_today THEN
    v_is_new := false;
  END IF;

  IF v_is_new THEN
    v_longest := GREATEST(v_longest, v_current);
    UPDATE public.profiles
    SET current_streak = v_current,
        longest_streak = v_longest,
        last_streak_date = v_today
    WHERE id = p_user_id;

    -- STREAK REWARDS: day 3 / 7 / 30 earn Boost credits (idempotent per run; never blocks the login streak).
    BEGIN
      PERFORM public.grant_streak_reward(p_user_id, v_current);
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'grant_streak_reward failed for %: %', p_user_id, SQLERRM;
    END;
  END IF;

  RETURN QUERY SELECT v_current, v_longest, v_is_new;
END;
$function$;

-- 7) activate_boost: unchanged except the STREAK REWARDS lines. Order of use: the free daily Boost first; when it is
--    already used, one streak credit (kind 'reward'); otherwise free_used exactly as before.
CREATE OR REPLACE FUNCTION public.activate_boost()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_uid uuid := auth.uid();
  v_settings jsonb := public.boost_settings();
  v_active public.profile_boosts;
  v_premium boolean;
  v_kind text;
  v_minutes int;
  v_next timestamptz;
  v_row public.profile_boosts;
  v_credit uuid; -- STREAK REWARDS
begin
  if v_uid is null then
    return jsonb_build_object('ok', false, 'error', 'not_authenticated');
  end if;

  -- One activation at a time per member (double taps, two devices).
  perform pg_advisory_xact_lock(hashtextextended('profile_boost:' || v_uid::text, 0));

  if not exists (select 1 from public.profiles p where p.id = v_uid and p.account_status = 'active') then
    return jsonb_build_object('ok', false, 'error', 'unavailable');
  end if;

  select * into v_active from public.profile_boosts b
  where b.user_id = v_uid and b.started_at <= now() and b.ends_at > now()
  order by b.ends_at desc limit 1;
  if found then
    return jsonb_build_object('ok', false, 'error', 'already_active', 'ends_at', v_active.ends_at,
                              'boost_id', v_active.id, 'kind', v_active.kind);
  end if;

  v_premium := public.user_is_premium_now(v_uid);
  if v_premium then
    v_kind := 'premium';
    v_minutes := case when public.is_gold_member(v_uid) then 30 else 15 end;
  else
    v_next := public.boost_next_free_at(v_uid);
    if v_next is not null then
      -- STREAK REWARDS: today's free Boost is used - spend a streak credit if there is one
      v_credit := public.consume_streak_credit(v_uid);
      if v_credit is null then
        return jsonb_build_object('ok', false, 'error', 'free_used', 'next_free_at', v_next);
      end if;
      v_kind := 'reward';
    else
      v_kind := 'free';
    end if;
    v_minutes := (v_settings->>'free_minutes')::int;
  end if;

  insert into public.profile_boosts (user_id, kind, started_at, ends_at, start_push_at)
  values (v_uid, v_kind, now(), now() + make_interval(mins => v_minutes), now())
  returning * into v_row;

  -- Sent when this transaction commits (pg_net); never blocks the boost.
  perform public.boost_push(
    v_uid, 'Your Boost is on', 'You''re first in DripCheck for the next ' || v_minutes || ' minutes',
    'event', 'boost_started', 'boost_start:' || v_row.id,
    jsonb_build_object('action', 'open_boost', 'boostId', v_row.id));

  return jsonb_build_object(
    'ok', true,
    'boost_id', v_row.id,
    'kind', v_row.kind,
    'started_at', v_row.started_at,
    'ends_at', v_row.ends_at,
    'duration_minutes', v_minutes,
    'is_premium', v_premium,
    'server_now', now(),
    -- STREAK REWARDS: credits left after this one
    'reward_credits', (select coalesce(sum(r.credits - r.used), 0)::int from public.streak_rewards r where r.user_id = v_uid)
  );
end;
$function$;

-- 8) get_my_boost: unchanged except STREAK REWARDS (adds reward_credits; can_activate is also true with a credit).
CREATE OR REPLACE FUNCTION public.get_my_boost()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_uid uuid := auth.uid();
  v_settings jsonb := public.boost_settings();
  v_active public.profile_boosts;
  v_premium boolean;
  v_next timestamptz;
  v_is_active boolean;
  v_credits integer; -- STREAK REWARDS
begin
  if v_uid is null then
    return jsonb_build_object('active', false, 'can_activate', false, 'error', 'not_authenticated');
  end if;

  select * into v_active from public.profile_boosts b
  where b.user_id = v_uid and b.started_at <= now() and b.ends_at > now()
  order by b.ends_at desc limit 1;
  v_is_active := found;

  v_premium := public.user_is_premium_now(v_uid);
  v_next := case when v_premium then null else public.boost_next_free_at(v_uid) end;
  -- STREAK REWARDS
  select coalesce(sum(r.credits - r.used), 0)::integer into v_credits from public.streak_rewards r where r.user_id = v_uid;

  return jsonb_build_object(
    'active', v_is_active,
    'boost_id', case when v_is_active then v_active.id end,
    'kind', case when v_is_active then v_active.kind end,
    'started_at', case when v_is_active then v_active.started_at end,
    'ends_at', case when v_is_active then v_active.ends_at end,
    'is_premium', v_premium,
    -- Length of the running boost, or of the one the member would start next.
    'duration_minutes', case
      when v_is_active then round(extract(epoch from (v_active.ends_at - v_active.started_at)) / 60)::int
      when v_premium then case when public.is_gold_member(v_uid) then 30 else 15 end
      else (v_settings->>'free_minutes')::int end,
    -- STREAK REWARDS: a credit lets a free member Boost again today
    'can_activate', (not v_is_active) and (v_premium or v_next is null or v_credits > 0),
    'next_free_at', v_next,
    'free_boosts_per_window', (v_settings->>'free_boosts_per_window')::int,
    'free_window_hours', (v_settings->>'free_window_hours')::int,
    'reward_credits', v_credits,
    'server_now', now()
  );
end;
$function$;

-- 9) Who may call what. New functions in this schema are executable by anon/authenticated by default - say it explicitly.
revoke all on function public.grant_streak_reward(uuid, integer) from public, anon, authenticated;
revoke all on function public.consume_streak_credit(uuid) from public, anon, authenticated;
revoke all on function public.take_streak_reward() from public, anon;
grant execute on function public.take_streak_reward() to authenticated;

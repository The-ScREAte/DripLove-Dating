-- Matching & visibility, WP-A2 part 1: BOOST UPGRADE (edited in place; the economy is unchanged).
--
-- README
--  * Length: 30 minutes for everyone (free, Silver, Gold, reward). boost_settings() keeps every other key; activate_boost() and
--    get_my_boost() now read the length from it instead of the old hard-coded 15 / 30.
--  * Everything below marked "layer" runs ONLY when public.matching_enabled(uid,'boost') is true for the member. With the layer
--    off, activate_boost / get_my_boost behave exactly as before (apart from the 30-minute length) and no boost_sessions row exists,
--    so the jobs never touch the boost.
--  * Area (capacity, viewers): members of the booster's HOME COUNTRY within `boost.area_km` (default 50 km, deck_config 'boost')
--    of the booster, by profiles.latitude/longitude. No coordinates -> same country and same city. Neither -> the whole country.
--    Boosters and viewers are both counted inside that area. (Country restriction is also enforced when the Boost is SHOWN:
--    get_boosted_profiles_for_me is unchanged.)
--  * Counting (all measures): a "view" is a counted card_view (on screen >= 1 s) of the member, ANY slot_type (legacy-deck views
--    included), one per distinct viewer per window, never the member's own. 'seen' = those distinct viewers, multiple = seen /
--    max(1, baseline). The baseline counts the same way on the 7 previous days but leaves out views delivered by an earlier Boost
--    (slot_type 'boost'), because it must describe the member's NORMAL views.
--  * Quiet areas: capacity never drops under boost.min_capacity (default 1), so a lone Boost always starts; get_boost_best_times
--    still says quiet_now = true when the SPEC formula alone would give 0.
--  * Scoring outage (SPEC "scoring failure: Boost clock pauses; event logged"): finalize_boosts() looks at deck_builds of the last 5
--    minutes; when more than 30% are fallback/error it moves every live boost's ends_at forward by the elapsed time (same ticking
--    mechanism as the account pause, column outage_tick) and writes a row to public.matching_events.
--  * Capacity (SPEC step 3): max boosters at once = floor( expected Boost cards in the next 30 min / (target_multiple * avg normal
--    views per 30 min) ), expected cards = active viewers * cards_per_viewer_per_30min * card_share. Active viewers = area members
--    who opened the app or had a card on screen in the last 30 min. Avg normal views = counted non-boost card_views per displayed
--    member in the same 30-minute window on each of the last 7 days (min 1).
--  * Baseline (SPEC step 1): average counted non-boost views of the member in the same 30 minutes of the day over the last 7 days
--    (only the days since their first logged view are averaged, so a new logging history is not diluted by empty days); min 1.
--  * Queue: when the area is full the Boost is queued (nothing is used up, a streak credit is reserved and handed back if it is
--    cancelled); start_queued_boosts() (cron, every minute) starts it as soon as there is room. A queued Boost that cannot start
--    within `queue_max_minutes` (default 60) is cancelled and the member is told nothing was used.
--  * Guarantee: finalize_boosts() (cron, every minute). One minute before the end it checks counted boost views against
--    guarantee_multiple (3x baseline); under 3x -> extended once by up to extend_minutes_max (30). At the final end, still under 3x ->
--    the Boost is given back (free window row deleted so boost_next_free_at lets them reuse it; reward -> streak credit restored;
--    premium -> row deleted) and result.returned = true.
--  * Pausing the account (account_status <> 'active') pauses the Boost clock: ends_at moves forward by the paused time each run.
--  * End push: send_boost_end_pushes() is edited in place: a Boost the guarantee job has not decided yet is skipped; a decided one
--    uses the result copy. Dedupe key (boost_end:<id>) unchanged.
--  ROLLBACK: re-create activate_boost / get_my_boost / boost_settings / send_boost_end_pushes from the snapshots in git history
--  (20261128*, 20261211110000, 20261128220000), cron.unschedule('finalize-boosts'), cron.unschedule('start-queued-boosts').

-- 0) boost_sessions: a few extra columns --------------------------------------------------------------------------------------
alter table public.boost_sessions add column if not exists kind text;                 -- free | reward | premium
alter table public.boost_sessions add column if not exists minutes int;               -- base length
alter table public.boost_sessions add column if not exists credit_id uuid;            -- streak_rewards row reserved/consumed
alter table public.boost_sessions add column if not exists paused_at timestamptz;     -- last tick of a paused clock
alter table public.boost_sessions add column if not exists checked_at timestamptz;    -- guarantee check done (extend decision made)
alter table public.boost_sessions add column if not exists outage_tick timestamptz;   -- last tick of a paused clock during a scoring outage
create table if not exists public.matching_events (
  id         bigint generated always as identity primary key,
  kind       text not null,
  detail     jsonb,
  created_at timestamptz not null default now()
);
alter table public.matching_events enable row level security;
revoke all on public.matching_events from public, anon, authenticated;
create unique index if not exists boost_sessions_one_open_per_member
  on public.boost_sessions (member_id) where status in ('queued', 'live');

-- 1) Settings: 30 minutes for everyone, every other key unchanged -------------------------------------------------------------
create or replace function public.boost_settings()
returns jsonb language sql immutable set search_path = '' as
$$
  select jsonb_build_object(
    'free_minutes', 30,
    'premium_minutes', 30,
    'free_boosts_per_window', 1,
    'free_window_hours', 24,
    -- end push
    'end_push', true,
    'end_push_in_app_minutes', 10,
    -- evening nudge
    'nudge_enabled', true,
    'nudge_window_start_min', 18 * 60,       -- 18:00 local
    'nudge_window_end_min', 21 * 60 + 30,    -- random send minute is before 21:30
    'nudge_send_until_min', 22 * 60,         -- never at or after 22:00
    'nudge_min_gap_days', 2,
    'nudge_max_gap_days', 3,
    'nudge_active_within_days', 30,
    'nudge_recent_push_minutes', 45
  );
$$;

-- 2) Helpers -------------------------------------------------------------------------------------------------------------------
create or replace function public.boost_baseline_views(p_member uuid, p_at timestamptz default now())
returns real language plpgsql stable security definer set search_path = '' as
$$
declare
  v_days int := coalesce((public.deck_cfg('boost')->>'baseline_days')::int, 7);
  v_first timestamptz;
  v_n int;
  v_total bigint;
begin
  select min(cv.shown_at) into v_first from public.card_views cv where cv.shown_id = p_member and cv.counted;
  if v_first is null then return 1; end if;
  v_n := least(v_days, floor(extract(epoch from (p_at - v_first)) / 86400)::int);
  if v_n < 1 then return 1; end if;
  select coalesce(sum(w.c), 0) into v_total
  from (select k, count(distinct cv.viewer_id) as c
        from generate_series(1, v_n) k
        join public.card_views cv
          on cv.shown_id = p_member and cv.counted and cv.slot_type is distinct from 'boost' and cv.viewer_id <> p_member
         and cv.shown_at >= p_at - make_interval(days => k)
         and cv.shown_at <  p_at - make_interval(days => k) + interval '30 minutes'
        group by k) w;
  return greatest(1::numeric, round(v_total::numeric / v_n, 2))::real;
end;
$$;

-- Area numbers for the capacity limit (see README). Returns jsonb; all of it is computed from real data.
create or replace function public.boost_area_stats(p_member uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as
$$
declare
  me public.profiles;
  cfg jsonb := coalesce(public.deck_cfg('boost'), '{}'::jsonb);
  km numeric := coalesce((cfg->>'area_km')::numeric, 50);
  cards numeric := coalesce((cfg->>'cards_per_viewer_per_30min')::numeric, 15);
  share numeric := coalesce((cfg->>'card_share')::numeric, 0.12);
  target numeric := coalesce((cfg->>'target_multiple')::numeric, 8);
  q_min int := coalesce((cfg->>'queue_minutes')::int, 10);
  dlat numeric;
  dlon numeric;
  v_ids uuid[];
  v_viewers int;
  v_expected numeric;
  v_avg numeric;
  v_cap int;
  v_formula int;
  v_min_cap int := coalesce((cfg->>'min_capacity')::int, 1);
  v_live int;
  v_ends timestamptz[];
  v_wait int;
  v_area text;
begin
  select * into me from public.profiles p where p.id = p_member;
  if not found or nullif(btrim(me.country_code), '') is null then
    return jsonb_build_object('capacity', 0, 'in_use', 0, 'viewers', 0, 'expected_cards', 0, 'avg_views', 1,
                              'starts_in_minutes', q_min, 'area', null);
  end if;

  if me.latitude is not null and me.longitude is not null then
    dlat := km / 111.0;
    dlon := km / (111.0 * greatest(cos(radians(me.latitude)), 0.1));
    v_area := upper(btrim(me.country_code)) || ' within ' || km || ' km';
    select coalesce(array_agg(x.id), '{}'::uuid[]) into v_ids
    from public.profiles x
    where upper(btrim(x.country_code)) = upper(btrim(me.country_code)) and x.id <> me.id
      and x.account_status = 'active' and x.is_admin is not true
      and x.latitude between me.latitude - dlat and me.latitude + dlat
      and x.longitude between me.longitude - dlon and me.longitude + dlon
      and public.calculate_distance(me.latitude, me.longitude, x.latitude, x.longitude) <= km;
  elsif nullif(btrim(me.city), '') is not null then
    v_area := upper(btrim(me.country_code)) || ' city ' || lower(btrim(me.city));
    select coalesce(array_agg(x.id), '{}'::uuid[]) into v_ids
    from public.profiles x
    where upper(btrim(x.country_code)) = upper(btrim(me.country_code)) and x.id <> me.id
      and x.account_status = 'active' and x.is_admin is not true
      and lower(btrim(x.city)) = lower(btrim(me.city));
  else
    v_area := upper(btrim(me.country_code));
    select coalesce(array_agg(x.id), '{}'::uuid[]) into v_ids
    from public.profiles x
    where upper(btrim(x.country_code)) = upper(btrim(me.country_code)) and x.id <> me.id
      and x.account_status = 'active' and x.is_admin is not true;
  end if;

  select count(*) into v_viewers
  from public.profiles x
  where x.id = any(v_ids)
    and (x.last_app_open_at >= now() - interval '30 minutes'
         or exists (select 1 from public.card_views cv where cv.viewer_id = x.id and cv.shown_at >= now() - interval '30 minutes'));

  v_expected := v_viewers * cards * share;

  select greatest(1::numeric, coalesce(sum(s.c)::numeric / 7.0 / nullif(count(distinct s.shown_id), 0), 1)) into v_avg
  from (select cv.shown_id, k, count(distinct cv.viewer_id) as c
        from generate_series(1, 7) k
        join public.card_views cv
          on cv.shown_id = any(v_ids) and cv.counted and cv.slot_type is distinct from 'boost' and cv.viewer_id <> cv.shown_id
         and cv.shown_at >= now() - make_interval(days => k)
         and cv.shown_at <  now() - make_interval(days => k) + interval '30 minutes'
        group by cv.shown_id, k) s;

  v_formula := floor(v_expected / (target * v_avg))::int;
  v_cap := greatest(v_formula, v_min_cap);    -- a quiet area still lets one Boost run at a time

  select count(*), coalesce(array_agg(b.ends_at order by b.ends_at), '{}'::timestamptz[]) into v_live, v_ends
  from public.profile_boosts b
  where b.user_id = any(v_ids) and b.started_at <= now() and b.ends_at > now();

  if v_live < v_cap then
    v_wait := 0;
  elsif v_cap >= 1 then
    -- room appears when (live - capacity + 1) boosters have finished
    v_wait := greatest(1, ceil(extract(epoch from (v_ends[v_live - v_cap + 1] - now())) / 60)::int);
  else
    v_wait := q_min;
  end if;

  return jsonb_build_object('capacity', v_cap, 'formula_capacity', v_formula, 'in_use', v_live, 'viewers', v_viewers, 'expected_cards', round(v_expected, 2),
                            'avg_views', round(v_avg, 2), 'starts_in_minutes', v_wait, 'area', v_area);
end;
$$;

-- "Seen by 142 people - 9 likes - 6x your usual views" (or the returned wording).
create or replace function public.boost_result_copy(p_result jsonb)
returns text language plpgsql immutable set search_path = '' as
$$
declare
  v_seen int := coalesce((p_result->>'seen')::int, 0);
  v_likes int := coalesce((p_result->>'likes')::int, 0);
  v_m numeric := coalesce((p_result->>'multiple')::numeric, 0);
  v_mt text;
begin
  if coalesce((p_result->>'returned')::boolean, false) then
    return 'Your Boost reached fewer people than we promised, so we gave it back. Boost again any time.';
  end if;
  v_mt := case when v_m >= 10 then round(v_m)::text
               else trim(trailing '.' from trim(trailing '0' from round(v_m, 1)::text)) end;
  return 'Seen by ' || v_seen || case when v_seen = 1 then ' person' else ' people' end
         || ' - ' || v_likes || case when v_likes = 1 then ' like' else ' likes' end
         || ' - ' || v_mt || 'x your usual views';
end;
$$;

-- Why a Boost-end push should NOT go out (null = send it). Same rules as before, in one place.
create or replace function public.boost_end_push_blocker(p_user uuid, p_started timestamptz, p_now timestamptz, p_live boolean)
returns text language plpgsql stable security definer set search_path = '' as
$$
declare
  v_settings jsonb := public.boost_settings();
  v_hour int;
  v_perm text;
  v_tz text;
begin
  select p.notification_permission, public.user_timezone(p.timezone, p.country_code) into v_perm, v_tz
  from public.profiles p where p.id = p_user;
  begin
    v_hour := extract(hour from (p_now at time zone v_tz))::int;
  exception when others then
    v_hour := extract(hour from (p_now at time zone 'UTC'))::int;
  end;

  if not coalesce((v_settings->>'end_push')::boolean, false) then
    return 'disabled';
  elsif exists (select 1 from public.profile_boosts b2
                where b2.user_id = p_user and b2.started_at > p_started and b2.started_at <= p_now) then
    return 'boosted_again';
  elsif v_hour >= 22 or v_hour < 8 then
    return 'quiet_hours';
  elsif coalesce(v_perm, '') = 'denied' or not exists (select 1 from public.push_tokens t where t.user_id = p_user) then
    return 'no_device';
  elsif p_live and public.user_last_active_at(p_user)
                   > p_now - make_interval(mins => (v_settings->>'end_push_in_app_minutes')::int) then
    return 'in_app';
  end if;
  return null;
end;
$$;

-- Start a Boost for real (insert the boost, its session, the start push). Used by activate_boost and start_queued_boosts.
create or replace function public.boost_begin(p_uid uuid, p_kind text, p_minutes int, p_credit uuid, p_session uuid default null)
returns public.profile_boosts
language plpgsql security definer set search_path = '' as
$$
declare
  v_row public.profile_boosts;
  v_base real := public.boost_baseline_views(p_uid, now());
begin
  insert into public.profile_boosts (user_id, kind, started_at, ends_at, start_push_at)
  values (p_uid, p_kind, now(), now() + make_interval(mins => p_minutes), now())
  returning * into v_row;

  if p_session is null then
    insert into public.boost_sessions (member_id, boost_id, status, baseline_views, started_at, kind, minutes, credit_id)
    values (p_uid, v_row.id, 'live', v_base, v_row.started_at, p_kind, p_minutes, p_credit);
  else
    update public.boost_sessions
       set boost_id = v_row.id, status = 'live', baseline_views = v_base, started_at = v_row.started_at, scheduled_for = null
     where id = p_session;
  end if;

  perform public.boost_push(
    p_uid, 'Your Boost is on', 'More people nearby will see you for the next ' || p_minutes || ' minutes',
    'event', 'boost_started', 'boost_start:' || v_row.id,
    jsonb_build_object('action', 'open_boost', 'boostId', v_row.id));
  return v_row;
end;
$$;

-- Cancel a queued Boost: nothing was used; a reserved streak credit goes back.
create or replace function public.boost_cancel_session(p_session uuid, p_reason text, p_notify boolean default false)
returns void language plpgsql security definer set search_path = '' as
$$
declare
  s public.boost_sessions;
begin
  select * into s from public.boost_sessions where id = p_session and status = 'queued' for update;
  if not found then return; end if;
  if s.credit_id is not null then
    update public.streak_rewards set used = greatest(0, used - 1) where id = s.credit_id;
  end if;
  update public.boost_sessions
     set status = 'done', ended_at = now(), refunded = false,
         result = jsonb_build_object('cancelled', true, 'reason', p_reason, 'returned', false)
   where id = s.id;
  if p_notify then
    perform public.boost_push(
      s.member_id, 'Your Boost did not start',
      'It is quiet around you right now, so nothing was used. Try again a little later.',
      'recommendation', 'boost_ended', 'boost_cancel:' || s.id,
      jsonb_build_object('action', 'open_boost'));
  end if;
end;
$$;

-- 3) activate_boost (edited in place) -----------------------------------------------------------------------------------------
create or replace function public.activate_boost()
returns jsonb language plpgsql security definer set search_path = '' as
$function$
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
  v_layer boolean;
  v_q public.boost_sessions;
  v_area jsonb;
  v_cc text;
  v_sess uuid;
  v_start_in int;
  v_when timestamptz;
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

  v_layer := public.matching_enabled(v_uid, 'boost');
  if v_layer then
    -- already waiting in the queue: say so again (double taps, two devices)
    select * into v_q from public.boost_sessions s where s.member_id = v_uid and s.status = 'queued' limit 1;
    if found then
      return jsonb_build_object('ok', true, 'queued', true, 'session_id', v_q.id, 'kind', v_q.kind,
        'starts_in_minutes', greatest(1, ceil(extract(epoch from (v_q.scheduled_for - now())) / 60)::int),
        'scheduled_for', v_q.scheduled_for, 'duration_minutes', v_q.minutes, 'server_now', now());
    end if;
    -- SPEC: an overloaded member cannot start a Boost until caught up
    if public.matching_is_overloaded(v_uid) then
      return jsonb_build_object('ok', false, 'error', 'overloaded');
    end if;
  end if;

  v_premium := public.user_is_premium_now(v_uid);
  if v_premium then
    v_kind := 'premium';
    v_minutes := (v_settings->>'premium_minutes')::int;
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

  IF v_layer THEN
    -- capacity limit for the area (serialised per country so two members cannot both take the last place)
    select upper(btrim(p.country_code)) into v_cc from public.profiles p where p.id = v_uid;
    perform pg_advisory_xact_lock(hashtextextended('boost_area:' || coalesce(v_cc, ''), 0));
    v_area := public.boost_area_stats(v_uid);
    if (v_area->>'in_use')::int >= (v_area->>'capacity')::int then
      v_start_in := greatest(1, (v_area->>'starts_in_minutes')::int);
      v_when := now() + make_interval(mins => v_start_in);
      insert into public.boost_sessions (member_id, status, baseline_views, scheduled_for, kind, minutes, credit_id)
      values (v_uid, 'queued', public.boost_baseline_views(v_uid, v_when), v_when, v_kind, v_minutes, v_credit)
      returning id into v_sess;
      return jsonb_build_object('ok', true, 'queued', true, 'session_id', v_sess, 'kind', v_kind,
        'starts_in_minutes', v_start_in, 'scheduled_for', v_when, 'duration_minutes', v_minutes,
        'is_premium', v_premium, 'server_now', now(),
        'reward_credits', (select coalesce(sum(r.credits - r.used), 0)::int from public.streak_rewards r where r.user_id = v_uid));
    end if;
    v_row := public.boost_begin(v_uid, v_kind, v_minutes, v_credit, null);
  ELSE
    insert into public.profile_boosts (user_id, kind, started_at, ends_at, start_push_at)
    values (v_uid, v_kind, now(), now() + make_interval(mins => v_minutes), now())
    returning * into v_row;

    -- Sent when this transaction commits (pg_net); never blocks the boost.
    perform public.boost_push(
      v_uid, 'Your Boost is on', 'You''re first in DripCheck for the next ' || v_minutes || ' minutes',
      'event', 'boost_started', 'boost_start:' || v_row.id,
      jsonb_build_object('action', 'open_boost', 'boostId', v_row.id));
  END IF;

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
    'reward_credits', (select coalesce(sum(r.credits - r.used), 0)::int from public.streak_rewards r where r.user_id = v_uid),
    -- new, additive
    'queued', false,
    'baseline_views', case when v_layer then (select s.baseline_views from public.boost_sessions s where s.boost_id = v_row.id) end
  );
end;
$function$;

-- 4) A member may cancel a queued Boost -----------------------------------------------------------------------------------------
create or replace function public.cancel_queued_boost()
returns jsonb language plpgsql security definer set search_path = '' as
$$
declare
  v_uid uuid := auth.uid();
  v_id uuid;
begin
  if v_uid is null then return jsonb_build_object('ok', false, 'error', 'not_authenticated'); end if;
  perform pg_advisory_xact_lock(hashtextextended('profile_boost:' || v_uid::text, 0));
  select s.id into v_id from public.boost_sessions s where s.member_id = v_uid and s.status = 'queued';
  if v_id is null then return jsonb_build_object('ok', false, 'error', 'nothing_queued'); end if;
  perform public.boost_cancel_session(v_id, 'member_cancelled', false);
  return jsonb_build_object('ok', true);
end;
$$;

-- 5) get_my_boost (edited in place; only keys are ADDED) ------------------------------------------------------------------------
create or replace function public.get_my_boost()
returns jsonb language plpgsql stable security definer set search_path = '' as
$function$
declare
  v_uid uuid := auth.uid();
  v_settings jsonb := public.boost_settings();
  v_active public.profile_boosts;
  v_premium boolean;
  v_next timestamptz;
  v_is_active boolean;
  v_credits integer; -- STREAK REWARDS
  v_layer boolean;
  v_over boolean := false;
  v_q public.boost_sessions;
  v_queued boolean := false;
  v_sess public.boost_sessions;
  v_views int := null;
  v_likes int := null;
  v_base real := null;
  v_ext boolean := false;
  v_sid uuid := null;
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

  v_layer := public.matching_enabled(v_uid, 'boost');
  if v_layer then
    select * into v_q from public.boost_sessions s where s.member_id = v_uid and s.status = 'queued' limit 1;
    v_queued := found;
    if v_queued then v_base := v_q.baseline_views; v_sid := v_q.id; end if;
    if v_is_active then
      select * into v_sess from public.boost_sessions s where s.boost_id = v_active.id;
      if found then
        v_base := v_sess.baseline_views; v_ext := v_sess.extended; v_sid := v_sess.id;
        select count(distinct cv.viewer_id)::int into v_views from public.card_views cv
        where cv.shown_id = v_uid and cv.counted and cv.viewer_id <> v_uid
          and cv.shown_at >= v_sess.started_at and cv.shown_at < v_active.ends_at;
        select count(*)::int into v_likes from public.likes l
        where l.liked_id = v_uid and l.created_at >= v_sess.started_at and l.created_at < v_active.ends_at;
      end if;
    end if;
    v_over := (not v_is_active) and (not v_queued) and public.matching_is_overloaded(v_uid);
  end if;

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
      when v_premium then (v_settings->>'premium_minutes')::int
      else (v_settings->>'free_minutes')::int end,
    -- STREAK REWARDS: a credit lets a free member Boost again today (layer: not while overloaded or already queued)
    'can_activate', (not v_is_active) and (v_premium or v_next is null or v_credits > 0) and not v_queued and not v_over,
    'next_free_at', v_next,
    'free_boosts_per_window', (v_settings->>'free_boosts_per_window')::int,
    'free_window_hours', (v_settings->>'free_window_hours')::int,
    'reward_credits', v_credits,
    'server_now', now(),
    -- new, additive (null / false with the layer off)
    'queued', v_queued,
    'starts_in_minutes', case when v_queued then greatest(1, ceil(extract(epoch from (v_q.scheduled_for - now())) / 60)::int) end,
    'scheduled_for', case when v_queued then v_q.scheduled_for end,
    'overloaded', v_over,
    'baseline_views', v_base,
    'views_so_far', v_views,
    'likes_so_far', v_likes,
    'extended', v_ext,
    'session_id', v_sid
  );
end;
$function$;

-- 6) Jobs ---------------------------------------------------------------------------------------------------------------------
-- Start queued Boosts as soon as the area has room (cron, every minute).
create or replace function public.start_queued_boosts()
returns int language plpgsql security definer set search_path = '' as
$$
declare
  cfg jsonb := coalesce(public.deck_cfg('boost'), '{}'::jsonb);
  q_min int := coalesce((cfg->>'queue_minutes')::int, 10);
  q_max int := coalesce((cfg->>'queue_max_minutes')::int, 60);
  s record;
  v_area jsonb;
  v_status text;
  v_cc text;
  v_started int := 0;
  v_wait int;
begin
  for s in
    select * from public.boost_sessions bs
    where bs.status = 'queued' and bs.scheduled_for <= now()
    order by bs.created_at, bs.id
    for update skip locked
  loop
    begin
      select p.account_status, upper(btrim(p.country_code)) into v_status, v_cc from public.profiles p where p.id = s.member_id;
      if v_status is null then
        perform public.boost_cancel_session(s.id, 'member_gone', false);
        continue;
      end if;
      if s.created_at < now() - make_interval(mins => q_max) then
        perform public.boost_cancel_session(s.id, 'no_capacity', true);
        continue;
      end if;
      if v_status <> 'active' then   -- paused: the queue waits too
        update public.boost_sessions set scheduled_for = now() + make_interval(mins => q_min) where id = s.id;
        continue;
      end if;
      if public.matching_is_overloaded(s.member_id) then
        perform public.boost_cancel_session(s.id, 'overloaded', true);
        continue;
      end if;
      if exists (select 1 from public.profile_boosts b where b.user_id = s.member_id and b.started_at <= now() and b.ends_at > now()) then
        perform public.boost_cancel_session(s.id, 'already_active', false);
        continue;
      end if;

      perform pg_advisory_xact_lock(hashtextextended('boost_area:' || coalesce(v_cc, ''), 0));
      v_area := public.boost_area_stats(s.member_id);
      if (v_area->>'in_use')::int < (v_area->>'capacity')::int then
        perform public.boost_begin(s.member_id, s.kind, coalesce(s.minutes, (public.boost_settings()->>'free_minutes')::int), s.credit_id, s.id);
        v_started := v_started + 1;
      else
        v_wait := greatest(1, (v_area->>'starts_in_minutes')::int);
        update public.boost_sessions set scheduled_for = now() + make_interval(mins => v_wait) where id = s.id;
      end if;
    exception when others then
      raise warning 'start_queued_boosts: skipping session % after error: %', s.id, sqlerrm;
    end;
  end loop;
  return v_started;
end;
$$;

-- The guarantee (cron, every minute): pause clock, 3x check one minute before the end (extend once), final decision at the end
-- (done, or give the Boost back).
create or replace function public.finalize_boosts()
returns jsonb language plpgsql security definer set search_path = '' as
$$
declare
  cfg jsonb := coalesce(public.deck_cfg('boost'), '{}'::jsonb);
  v_guarantee numeric := coalesce((cfg->>'guarantee_multiple')::numeric, 3);
  v_ext int := coalesce((cfg->>'extend_minutes_max')::int, 30);
  v_now timestamptz := now();
  s record;
  v_ends timestamptz;
  v_views int;
  v_seen int;
  v_likes int;
  v_mult numeric;
  v_result jsonb;
  v_kind text;
  v_extended int := 0;
  v_done int := 0;
  v_returned int := 0;
  v_blocker text;
  v_copy text;
  v_total int;
  v_bad int;
  v_outage boolean;
begin
  -- scoring outage: more than 30% of the last 5 minutes' deck builds fell back or failed
  select count(*), count(*) filter (where fallback or error is not null) into v_total, v_bad
  from public.deck_builds where built_at >= v_now - interval '5 minutes';
  v_outage := v_total > 0 and v_bad::numeric / v_total > 0.30;

  for s in
    select bs.*, b.id as b_id, b.ends_at as b_ends, b.kind as b_kind, b.started_at as b_started, p.account_status as acct
    from public.boost_sessions bs
    left join public.profile_boosts b on b.id = bs.boost_id
    left join public.profiles p on p.id = bs.member_id
    where bs.status = 'live'
    order by bs.created_at
    for update of bs skip locked
  loop
    begin
      if s.b_id is null or s.acct is null then
        -- the boost row or the member is gone: close quietly
        update public.boost_sessions set status = 'done', ended_at = v_now, result = jsonb_build_object('closed', 'boost_missing', 'returned', false)
         where id = s.id;
        continue;
      end if;

      v_ends := s.b_ends;

      -- pausing the account pauses the Boost clock
      if s.acct <> 'active' then
        if s.paused_at is not null then
          update public.profile_boosts set ends_at = ends_at + (v_now - s.paused_at) where id = s.b_id;
        end if;
        update public.boost_sessions set paused_at = v_now, outage_tick = null where id = s.id;
        continue;
      elsif s.paused_at is not null then
        update public.profile_boosts set ends_at = ends_at + (v_now - s.paused_at) where id = s.b_id returning ends_at into v_ends;
        update public.boost_sessions set paused_at = null where id = s.id;
      end if;

      -- scoring outage pauses the clock the same way (the first tick assumes the outage began one cron interval ago)
      if v_outage then
        if s.outage_tick is null then
          insert into public.matching_events (kind, detail)
          values ('boost_clock_paused_outage', jsonb_build_object('session_id', s.id, 'member_id', s.member_id,
                  'builds', v_total, 'bad', v_bad));
        end if;
        update public.profile_boosts set ends_at = ends_at + (v_now - coalesce(s.outage_tick, v_now - interval '1 minute')) where id = s.b_id;
        update public.boost_sessions set outage_tick = v_now where id = s.id;
        continue;
      elsif s.outage_tick is not null then
        update public.profile_boosts set ends_at = ends_at + (v_now - s.outage_tick) where id = s.b_id returning ends_at into v_ends;
        update public.boost_sessions set outage_tick = null where id = s.id;
        insert into public.matching_events (kind, detail)
        values ('boost_clock_resumed_outage', jsonb_build_object('session_id', s.id, 'member_id', s.member_id));
      end if;

      -- 3x check one minute before the end: under it -> extend once, so nobody sees a false "ended"
      if not s.extended and v_ends - interval '1 minute' <= v_now then
        select count(distinct cv.viewer_id)::int into v_views from public.card_views cv
        where cv.shown_id = s.member_id and cv.counted and cv.viewer_id <> s.member_id and cv.shown_at >= s.started_at and cv.shown_at < v_ends;
        v_mult := v_views::numeric / greatest(1::numeric, s.baseline_views::numeric);
        if v_mult < v_guarantee then
          update public.profile_boosts set ends_at = v_ends + make_interval(mins => v_ext) where id = s.b_id;
          update public.boost_sessions set extended = true, checked_at = v_now, views_delivered = v_views where id = s.id;
          v_extended := v_extended + 1;
          continue;
        end if;
        update public.boost_sessions set checked_at = v_now where id = s.id;
      end if;

      if v_ends > v_now then
        continue;   -- still running
      end if;

      -- final end
      select count(distinct cv.viewer_id)::int into v_views from public.card_views cv
      where cv.shown_id = s.member_id and cv.counted and cv.viewer_id <> s.member_id and cv.shown_at >= s.started_at and cv.shown_at < v_ends;
      v_seen := v_views;
      select count(*)::int into v_likes from public.likes l
      where l.liked_id = s.member_id and l.created_at >= s.started_at and l.created_at < v_ends;
      v_mult := v_views::numeric / greatest(1::numeric, s.baseline_views::numeric);
      v_kind := coalesce(s.kind, s.b_kind);

      if v_mult < v_guarantee then
        -- RETURN the Boost, the way it was paid
        delete from public.profile_boosts where id = s.b_id;     -- free: the 24 h window opens again; premium: nothing used
        if v_kind = 'reward' and s.credit_id is not null then
          update public.streak_rewards set used = greatest(0, used - 1) where id = s.credit_id;
        end if;
        v_result := jsonb_build_object('seen', v_seen, 'likes', v_likes, 'multiple', round(v_mult, 2), 'extended', s.extended,
          'extended_minutes', case when s.extended then v_ext else 0 end, 'returned', true, 'ended_at', v_ends,
          'boost_id', s.b_id, 'views', v_views, 'baseline_views', s.baseline_views);
        update public.boost_sessions
           set status = 'done', ended_at = v_ends, views_delivered = v_views, likes_received = v_likes, refunded = true, result = v_result
         where id = s.id;
        v_returned := v_returned + 1;

        -- tell them (same suppression rules and dedupe key as the normal end push)
        v_blocker := public.boost_end_push_blocker(s.member_id, s.b_started, v_now, true);
        if v_blocker is null then
          perform public.boost_push(s.member_id, 'Your Boost was returned', public.boost_result_copy(v_result),
            'recommendation', 'boost_ended', 'boost_end:' || s.b_id,
            jsonb_build_object('action', 'open_boost', 'boostId', s.b_id));
        end if;
      else
        v_result := jsonb_build_object('seen', v_seen, 'likes', v_likes, 'multiple', round(v_mult, 2), 'extended', s.extended,
          'extended_minutes', case when s.extended then v_ext else 0 end, 'returned', false, 'ended_at', v_ends,
          'boost_id', s.b_id, 'views', v_views, 'baseline_views', s.baseline_views);
        update public.boost_sessions
           set status = 'done', ended_at = v_ends, views_delivered = v_views, likes_received = v_likes, refunded = false, result = v_result
         where id = s.id;
        v_done := v_done + 1;
        -- the normal end push (send_boost_end_pushes, every 5 min) picks this up and uses the result copy
      end if;
    exception when others then
      raise warning 'finalize_boosts: skipping session % after error: %', s.id, sqlerrm;
    end;
  end loop;
  return jsonb_build_object('extended', v_extended, 'done', v_done, 'returned', v_returned);
end;
$$;

-- 7) End push, edited in place: wait for the guarantee decision, use the result copy ----------------------------------------------
create or replace function public.send_boost_end_pushes(p_now timestamptz default null, p_only_users uuid[] default null)
returns integer language plpgsql security definer set search_path = '' as
$function$
declare
  v_now timestamptz := coalesce(p_now, now());
  v_live boolean := p_now is null or abs(extract(epoch from (p_now - now()))) < 120;
  rec record;
  v_result text;
  v_sent int := 0;
begin
  for rec in
    select b.id, b.user_id, b.kind, b.started_at, s.status as s_status, s.result as s_result
    from public.profile_boosts b
    left join public.boost_sessions s on s.boost_id = b.id
    where b.end_push_at is null
      and b.ends_at <= v_now
      and b.ends_at > v_now - interval '30 minutes'
      and (p_only_users is null or b.user_id = any(p_only_users))
    for update of b skip locked
  loop
    begin
      -- guarantee not decided yet (extension / return): the finalize job will settle it first
      if rec.s_status is not null and rec.s_status <> 'done' then
        continue;
      end if;

      v_result := public.boost_end_push_blocker(rec.user_id, rec.started_at, v_now, v_live);

      if v_result is null then
        perform public.boost_push(
          rec.user_id, 'Your Boost has ended',
          case when rec.s_result is not null then public.boost_result_copy(rec.s_result)
               when rec.kind = 'premium' then 'Boost again any time.'
               else 'Your next free Boost is tomorrow.' end,
          'recommendation', 'boost_ended', 'boost_end:' || rec.id,
          jsonb_build_object('action', 'open_boost', 'boostId', rec.id));
        v_result := 'sent';
        v_sent := v_sent + 1;
      end if;

      update public.profile_boosts set end_push_at = v_now, end_push_result = v_result where id = rec.id;
    exception when others then
      raise warning 'send_boost_end_pushes: skipping boost % after error: %', rec.id, sqlerrm;
    end;
  end loop;
  return v_sent;
end;
$function$;

-- 8) Result + best time (client RPCs) --------------------------------------------------------------------------------------------
-- get_boost_result(p_boost_id): the member's own Boost (a boost id or a session id); null id = the latest one. ended_at stays NULL until
-- the fate is final (after any extension and after the return decision): the client keeps asking while it is null.
create or replace function public.get_boost_result(p_boost_id uuid default null)
returns jsonb language plpgsql stable security definer set search_path = '' as
$$
declare
  v_uid uuid := auth.uid();
  s public.boost_sessions;
  v_views int;
  v_seen int;
  v_likes int;
  v_ends timestamptz;
  v_ext int := coalesce((public.deck_cfg('boost')->>'extend_minutes_max')::int, 30);
begin
  if v_uid is null then return null; end if;
  select * into s from public.boost_sessions bs
  where bs.member_id = v_uid and bs.status in ('live', 'done')
    and (p_boost_id is null or bs.boost_id = p_boost_id or bs.id = p_boost_id)
    and not (bs.status = 'done' and coalesce((bs.result->>'cancelled')::boolean, false))
  order by bs.created_at desc limit 1;
  if not found then return null; end if;

  if s.status = 'done' then
    return s.result || jsonb_build_object('boost_id', s.boost_id, 'ended_at', s.ended_at);
  end if;

  -- still running (or waiting for the guarantee decision): progress so far, ended_at null
  select b.ends_at into v_ends from public.profile_boosts b where b.id = s.boost_id;
  select count(distinct cv.viewer_id)::int into v_views from public.card_views cv
  where cv.shown_id = v_uid and cv.counted and cv.viewer_id <> v_uid and cv.shown_at >= s.started_at
    and cv.shown_at < coalesce(v_ends, now());
  v_seen := v_views;
  select count(*)::int into v_likes from public.likes l
  where l.liked_id = v_uid and l.created_at >= s.started_at and l.created_at < coalesce(v_ends, now());
  return jsonb_build_object('seen', v_seen, 'likes', v_likes,
    'multiple', round(v_views::numeric / greatest(1::numeric, s.baseline_views::numeric), 2),
    'extended', s.extended, 'extended_minutes', case when s.extended then v_ext else 0 end,
    'returned', false, 'ended_at', null, 'boost_id', s.boost_id, 'views', v_views, 'baseline_views', s.baseline_views);
end;
$$;

-- get_boost_best_times(): busiest local hours around the member, quiet warning, and when a place frees up if the area is full.
create or replace function public.get_boost_best_times()
returns jsonb language plpgsql stable security definer set search_path = '' as
$$
declare
  v_uid uuid := auth.uid();
  me public.profiles;
  v_tz text;
  v_area jsonb;
  km numeric := coalesce((public.deck_cfg('boost')->>'area_km')::numeric, 50);
  v_busiest jsonb;
  v_cap int;
  v_use int;
begin
  if v_uid is null then return null; end if;
  select * into me from public.profiles where id = v_uid;
  if not found then return null; end if;
  v_tz := public.user_timezone(me.timezone, me.country_code);
  v_area := public.boost_area_stats(v_uid);
  v_cap := (v_area->>'capacity')::int;
  v_use := (v_area->>'in_use')::int;

  -- busiest local hours: counted card views by viewers around the member (last 14 days); while there are too few,
  -- the hour people last opened the app (last 14 days) stands in
  begin
    with area as (
      select x.id, x.last_app_open_at from public.profiles x
      where upper(btrim(x.country_code)) = upper(btrim(me.country_code)) and x.account_status = 'active'
        and (me.latitude is null or me.longitude is null
             or (x.latitude is not null and x.longitude is not null
                 and x.latitude between me.latitude - km / 111.0 and me.latitude + km / 111.0
                 and public.calculate_distance(me.latitude, me.longitude, x.latitude, x.longitude) <= km))
    ), v as (
      select extract(hour from (cv.shown_at at time zone v_tz))::int as h, count(*)::numeric as n
      from public.card_views cv where cv.viewer_id in (select id from area) and cv.counted and cv.shown_at >= now() - interval '14 days'
      group by 1
    ), o as (
      select extract(hour from (a.last_app_open_at at time zone v_tz))::int as h, count(*)::numeric as n
      from area a where a.last_app_open_at >= now() - interval '14 days' group by 1
    ), pick as (
      select * from (select 'v' as src, h, n from v union all select 'o', h, n from o) u
      where u.src = case when (select coalesce(sum(n), 0) from v) >= 50 then 'v' else 'o' end
    ), top3 as (
      select h, n, n / nullif(max(n) over (), 0) as score from pick order by n desc, h limit 3
    )
    select coalesce(jsonb_agg(jsonb_build_object('hour_local', h, 'score', round(score::numeric, 2)) order by score desc, h), '[]'::jsonb)
      into v_busiest from top3;
  exception when others then
    v_busiest := '[]'::jsonb;
  end;

  return jsonb_build_object(
    'quiet_now', (v_area->>'formula_capacity')::int < 1,
    'busiest', coalesce(v_busiest, '[]'::jsonb),
    'starts_in_minutes', case when v_use >= v_cap then (v_area->>'starts_in_minutes')::int end);
end;
$$;

-- 9) Who may call what ----------------------------------------------------------------------------------------------------------
revoke all on function public.boost_settings() from public, anon;
grant execute on function public.boost_settings() to authenticated;
revoke all on function public.activate_boost() from public, anon;
grant execute on function public.activate_boost() to authenticated;
revoke all on function public.get_my_boost() from public, anon;
grant execute on function public.get_my_boost() to authenticated;
revoke all on function public.cancel_queued_boost() from public, anon;
grant execute on function public.cancel_queued_boost() to authenticated;
revoke all on function public.get_boost_result(uuid) from public, anon;
grant execute on function public.get_boost_result(uuid) to authenticated;
revoke all on function public.get_boost_best_times() from public, anon;
grant execute on function public.get_boost_best_times() to authenticated;
revoke all on function public.boost_baseline_views(uuid, timestamptz) from public, anon, authenticated;
revoke all on function public.boost_area_stats(uuid) from public, anon, authenticated;
revoke all on function public.boost_result_copy(jsonb) from public, anon, authenticated;
revoke all on function public.boost_end_push_blocker(uuid, timestamptz, timestamptz, boolean) from public, anon, authenticated;
revoke all on function public.boost_begin(uuid, text, int, uuid, uuid) from public, anon, authenticated;
revoke all on function public.boost_cancel_session(uuid, text, boolean) from public, anon, authenticated;
revoke all on function public.start_queued_boosts() from public, anon, authenticated;
revoke all on function public.finalize_boosts() from public, anon, authenticated;
revoke all on function public.send_boost_end_pushes(timestamptz, uuid[]) from public, anon, authenticated;

-- 10) Schedules (every minute; no-ops until a member has a boost_sessions row) ------------------------------------------------------
do $$
begin
  if to_regnamespace('cron') is not null and to_regprocedure('cron.schedule(text,text,text)') is not null then
    perform cron.unschedule(j.jobid) from cron.job j where j.jobname in ('finalize-boosts', 'start-queued-boosts');
    perform cron.schedule('start-queued-boosts', '* * * * *', 'select public.start_queued_boosts();');
    perform cron.schedule('finalize-boosts', '* * * * *', 'select public.finalize_boosts();');
  end if;
end $$;

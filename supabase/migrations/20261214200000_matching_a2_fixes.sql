-- Matching & visibility, WP-A2 fixes from the live server tests (idempotent; the earlier A2 files are already applied).
--
-- 1) Test accounts never count for real members: every Boost view count (guarantee, result, views so far, baseline, capacity average)
--    skips a view that was logged by a test account (card_views.is_test) unless the member being shown is a test member too
--    (the same rule the member stats use).
-- 2) Boost guarantee sybil gap: the guarantee / result / views-so-far / baseline count uses public.boost_count_views():
--    one per distinct viewer, never the member themself, counted views only (on screen >= 1 s), and
--      (a) every view that carries a deck_id (a deck the server built and served), plus
--      (b) views from the OLD deck (no deck_id) only when the viewer's account is older than 7 days
--          (deck_config boost.legacy_view_min_account_days) AND has at least 20 swipes (boost.legacy_view_min_swipes; counted as
--          deck_swipes + likes + passes, so a v2 swipe may count twice, which only makes the bar a little easier for real members).
--    Fresh colluding accounts therefore cannot fake the 3x guarantee through the unauthenticated-by-deck legacy log path.
--    The capacity average (boost_area_stats) applies only the test-account rule (it is a statistic over many members).
-- 4) finalize_boosts: a scoring-outage pause for a real member looks only at deck builds of real viewers (test traffic produced
--    'slow_build' fallbacks that paused every live boost); test members still look at all builds.
-- 3) get_circle_ranked: fair_share is assigned to at most ceil(20% of p_limit) of the list (config deck_extra.circle_fair_share),
--    least-seen first (ties: higher fit), among the viewer's top 40% by fit and not already boost / explore; everyone else is best_fit.

create or replace function public.boost_count_views(p_member uuid, p_from timestamptz, p_to timestamptz, p_normal_only boolean default false)
returns int language plpgsql stable security definer set search_path = '' as
$$
declare
  cfg jsonb := coalesce(public.deck_cfg('boost'), '{}'::jsonb);
  v_days int := coalesce((cfg->>'legacy_view_min_account_days')::int, 7);
  v_swipes int := coalesce((cfg->>'legacy_view_min_swipes')::int, 20);
  v_test boolean := public.is_test_member(p_member);
  v_n int;
begin
  select count(*)::int into v_n from (
    select cv.viewer_id
    from public.card_views cv
    where cv.shown_id = p_member and cv.counted and cv.viewer_id <> p_member
      and cv.shown_at >= p_from and cv.shown_at < p_to
      and (not p_normal_only or cv.slot_type is distinct from 'boost')
      and (v_test or not cv.is_test)
      and (cv.deck_id is not null
           or (exists (select 1 from public.profiles vp where vp.id = cv.viewer_id and vp.created_at < now() - make_interval(days => v_days))
               and (select count(*) from (
                      (select 1 from public.deck_swipes ds where ds.viewer_id = cv.viewer_id limit v_swipes)
                      union all (select 1 from public.likes l where l.liker_id = cv.viewer_id limit v_swipes)
                      union all (select 1 from public.passes ps where ps.passer_id = cv.viewer_id limit v_swipes)) q) >= v_swipes))
    group by cv.viewer_id
  ) d;
  return coalesce(v_n, 0);
end;
$$;
revoke all on function public.boost_count_views(uuid, timestamptz, timestamptz, boolean) from public, anon, authenticated;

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
  select coalesce(sum(public.boost_count_views(p_member, p_at - make_interval(days => k),
                                               p_at - make_interval(days => k) + interval '30 minutes', true)), 0) into v_total
  from generate_series(1, v_n) k;
  return greatest(1::numeric, round(v_total::numeric / v_n, 2))::real;
end;
$$;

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
          and (not cv.is_test or public.is_test_member(cv.shown_id))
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
  v_total_real int;
  v_bad_real int;
  v_outage boolean;
  v_outage_real boolean;
begin
  -- scoring outage: more than 30% of the last 5 minutes' deck builds fell back or failed
  select count(*), count(*) filter (where fallback or error is not null) into v_total, v_bad
  from public.deck_builds where built_at >= v_now - interval '5 minutes';
  v_outage := v_total > 0 and v_bad::numeric / v_total > 0.30;
  -- a real member's Boost only pauses for builds of REAL viewers (test traffic must not stop real clocks)
  select count(*), count(*) filter (where fallback or error is not null) into v_total_real, v_bad_real
  from public.deck_builds db where db.built_at >= v_now - interval '5 minutes' and not public.is_test_member(db.viewer_id);
  v_outage_real := v_total_real > 0 and v_bad_real::numeric / v_total_real > 0.30;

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
      if (case when public.is_test_member(s.member_id) then v_outage else v_outage_real end) then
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
        v_views := public.boost_count_views(s.member_id, s.started_at, v_ends);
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
      v_views := public.boost_count_views(s.member_id, s.started_at, v_ends);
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
        v_views := public.boost_count_views(v_uid, v_sess.started_at, v_active.ends_at);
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
  v_views := public.boost_count_views(v_uid, s.started_at, coalesce(v_ends, now()));
  v_seen := v_views;
  select count(*)::int into v_likes from public.likes l
  where l.liked_id = v_uid and l.created_at >= s.started_at and l.created_at < coalesce(v_ends, now());
  return jsonb_build_object('seen', v_seen, 'likes', v_likes,
    'multiple', round(v_views::numeric / greatest(1::numeric, s.baseline_views::numeric), 2),
    'extended', s.extended, 'extended_minutes', case when s.extended then v_ext else 0 end,
    'returned', false, 'ended_at', null, 'boost_id', s.boost_id, 'views', v_views, 'baseline_views', s.baseline_views);
end;
$$;

create or replace function public.get_circle_ranked(p_limit int default 40, p_excluded_ids uuid[] default '{}')
returns jsonb language plpgsql security definer set search_path = '' as
$$
declare
  v_uid uuid := auth.uid();
  me public.profiles;
  ent text[];
  hidden uuid[];
  v_drip jsonb;
  v_lim int := greatest(1, least(coalesce(p_limit, 40), 100));
  v_deck jsonb := coalesce(public.deck_cfg('deck'), '{}'::jsonb);
  v_lo numeric := coalesce((v_deck->'multiplier_bounds'->>0)::numeric, 0.25);
  v_hi numeric := coalesce((v_deck->'multiplier_bounds'->>1)::numeric, 2.0);
  v_new_h int := coalesce((v_deck->'explore'->>'new_hours')::int, 72);
  v_active_d int := coalesce((v_deck->>'active_days')::int, 14);
  v_mult_on boolean;
  v_fair_n int;
  v_floor_on boolean;
  v_need_low numeric := coalesce((v_deck->'need'->>'low')::numeric, 1.3);
  v_boost_on boolean;
  v_min_age int;
  v_max_age int;
  v_max_km numeric;
  v_home text;
  v_out jsonb;
begin
  if v_uid is null then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  if not public.matching_enabled(v_uid, 'slots') then
    raise exception 'deck_v2_off';
  end if;

  select * into me from public.profiles p where p.id = v_uid;
  if not found then
    return jsonb_build_object('drip_pick', null, 'candidates', '[]'::jsonb);
  end if;
  v_drip := public.matching_my_drip_pick(v_uid);
  ent := coalesce(public.entitled_country_codes(v_uid), '{}'::text[]);
  if cardinality(ent) = 0 then
    return jsonb_build_object('drip_pick', v_drip, 'candidates', '[]'::jsonb);
  end if;

  if to_regprocedure('public.refresh_candidate_cache(uuid)') is not null
     and not exists (select 1 from public.candidate_cache c where c.viewer_id = v_uid) then
    begin
      execute 'select public.refresh_candidate_cache($1)' using v_uid;
    exception when others then
      raise warning 'get_circle_ranked: refresh_candidate_cache failed: %', sqlerrm;
    end;
  end if;

  v_fair_n := ceil(v_lim * coalesce((public.deck_cfg('deck_extra')->>'circle_fair_share')::numeric, 0.2))::int;
  v_mult_on := public.matching_enabled(v_uid, 'multipliers');
  v_floor_on := public.matching_enabled(v_uid, 'floor');
  v_boost_on := public.matching_enabled(v_uid, 'boost');
  v_home := upper(btrim(coalesce(me.country_code, '')));
  v_min_age := greatest(coalesce(nullif(me.min_age, 0), 18), 18);
  v_max_age := coalesce(nullif(me.max_age, 0), 99);
  v_max_km := least(greatest(coalesce(me.max_distance::numeric, me.distance_preference::numeric, 50), 1), 5000);
  hidden := public.queue_hidden_ids(v_uid) || coalesce(p_excluded_ids, '{}'::uuid[])
            || case when v_drip is not null then array[(v_drip->'profile'->>'id')::uuid] else '{}'::uuid[] end;

  with live as (
    select distinct b.user_id from public.profile_boosts b where b.started_at <= now() and b.ends_at > now()
  ), cand as (
    select cc.candidate_id as id, cc.mutual_fit::numeric as fit, p as prof, (lv.user_id is not null) as is_live,
           coalesce(ms.effort_mult, 1)::numeric
             * (case when v_floor_on and coalesce(ms.below_floor, false) then v_need_low else coalesce(ms.need_mult, 1)::numeric end) * coalesce(ms.help_mult, 1)::numeric * coalesce(ms.overload_mult, 1)::numeric as raw_mult,
           coalesce(ms.views_7d, 0) as views7,
           case when upper(btrim(p.country_code)) = v_home and me.latitude is not null and me.longitude is not null
                     and p.latitude is not null and p.longitude is not null
                then round(public.calculate_distance(me.latitude, me.longitude, p.latitude, p.longitude), 1) end as dist
    from public.candidate_cache cc
    join public.profiles p on p.id = cc.candidate_id
    left join live lv on lv.user_id = p.id
    left join lateral (select m.* from public.member_stats m where m.member_id = p.id order by m.stat_date desc limit 1) ms on true
    where cc.viewer_id = v_uid
      and not (cc.candidate_id = any (hidden))
      and p.account_status = 'active' and p.is_admin is not true and coalesce(p.is_archived, false) = false
      and p.date_of_birth is not null
      and upper(btrim(coalesce(p.country_code, ''))) = any (ent)                                             -- COUNTRY (viewer side)
      and (lower(coalesce(me.preference, 'everyone')) in ('everyone', 'both', '') or lower(p.gender) = lower(me.preference))
      and (lower(coalesce(p.preference, 'everyone')) in ('everyone', 'both', '') or me.gender is null
           or lower(p.preference) = lower(me.gender))
      and extract(year from age(p.date_of_birth))::int between v_min_age and v_max_age
      and (upper(btrim(p.country_code)) <> v_home or me.latitude is null or me.longitude is null
           or p.latitude is null or p.longitude is null
           or public.calculate_distance(me.latitude, me.longitude, p.latitude, p.longitude) <= v_max_km)  -- distance: home country only
      and exists (select 1 from public.user_images ui where ui.user_id = p.id and ui.is_approved = true and ui.image_order <> -1)
      and public.user_last_active_at(p.id) >= now() - make_interval(days => v_active_d)
  ), scored as (
    select c.*, c.fit * case when v_mult_on then least(v_hi, greatest(v_lo, c.raw_mult)) else 1 end as rnk,
           percent_rank() over (order by c.fit desc) as pr_fit,
           -- a live booster counts as a Boost for this viewer only if the booster is also allowed to reach the viewer's country
           (c.is_live and v_boost_on and v_home = any (coalesce(public.entitled_country_codes(c.id), '{}'::text[]))) as boosted
    from cand c
  ), pre as (
    select s.*,
           case when s.boosted then 'boost'
                when (s.prof).created_at >= now() - make_interval(hours => v_new_h) then 'explore' end as pre_slot
    from scored s
  ), top as (
    select * from pre order by rnk desc, id limit v_lim
  ), ranked as (
    -- Fair share: good fit (the viewer's top 40% by fit), least seen first (ties: higher fit), only as many as ~20% of the list
    select t.*, row_number() over (partition by (t.pre_slot is null and t.pr_fit <= 0.4)
                                   order by t.views7, t.fit desc, t.id) as fs_rn
    from top t
  ), tagged as (
    select r.*, coalesce(r.pre_slot, case when r.pr_fit <= 0.4 and r.fs_rn <= v_fair_n then 'fair_share' else 'best_fit' end) as slot
    from ranked r
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'profile_id', t.id, 'slot', t.slot, 'rank', round(t.rnk, 4), 'mutual_fit', round(t.fit, 4),
           'reason', case when t.slot = 'boost' then null else public.matching_card_reason(me, t.prof) end,
           'distance_km', t.dist, 'profile', public.matching_safe_profile(t.prof)) order by t.rnk desc, t.id), '[]'::jsonb)
    into v_out
  from tagged t;

  return jsonb_build_object('drip_pick', v_drip, 'candidates', v_out);
end;
$$;

-- Grants stay as they were (create or replace keeps them); stated again for clarity.
revoke all on function public.boost_baseline_views(uuid, timestamptz) from public, anon, authenticated;
revoke all on function public.boost_area_stats(uuid) from public, anon, authenticated;
revoke all on function public.finalize_boosts() from public, anon, authenticated;
revoke all on function public.get_my_boost() from public, anon;
grant execute on function public.get_my_boost() to authenticated;
revoke all on function public.get_boost_result(uuid) from public, anon;
grant execute on function public.get_boost_result(uuid) to authenticated;
revoke all on function public.get_circle_ranked(int, uuid[]) from public, anon;
grant execute on function public.get_circle_ranked(int, uuid[]) to authenticated;

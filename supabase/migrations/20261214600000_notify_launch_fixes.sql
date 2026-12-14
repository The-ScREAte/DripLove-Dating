-- NOTIFICATIONS PLAN, part 9: LAUNCH FIXES from the live schedule test (D1-D9). Idempotent; every function is the deployed body plus marked lines.
--  D1 streak at risk only in the member's local 20:00-21:59 (never in quiet hours); streak restart waits for 08:30 (the job now runs at :35)
--  D2 priority is real: a lower-priority push may not spend the daily cap that a higher-priority push (Liked Me reminder, Your turn, Daily drop)
--     still needs the same day
--  D3 slot windows of 75-90 minutes around 09:00 / 12:00 / 15:00 / 17:00 / 19:00 (20:00 streak)
--  D4 broadcasts: the planner picks a time inside the member's 15:00 window; the queue (edge function) reschedules held broadcasts
--  D5 every budgeted type has an always-allowed fallback wording; second_of_day is computed by the gate itself
--  D8 singular/plural; D9 wording that is true today (Premium shows every like and lets you Boost any time); D7 recaps and win-backs
-- ROLLBACK: re-create the functions from migrations 2, 4, 5, 6 and restore the slot windows / template text.

-- A reply is owed: the other person wrote last, 6-48 h ago (the "Your turn" sender's own condition), or a first message is still due.
create or replace function public.notify_your_turn_pending(p_user uuid, p_now timestamptz)
returns boolean language sql stable security definer set search_path = '' as
$$
  select exists (
    select 1 from public.matches m
    join lateral (select x.id, x.sender_id, x.created_at from public.chats x where x.match_id = m.id order by x.created_at desc limit 1) c on true
    where p_user in (m.user1_id, m.user2_id) and c.sender_id <> p_user
      and c.created_at < p_now - interval '6 hours' and c.created_at > p_now - interval '48 hours'
      and not exists (select 1 from public.notify_your_turn_log g where g.user_id = p_user and g.match_id = m.id and g.chat_id = c.id))
  or exists (select 1 from public.notify_candidates k where k.user_id = p_user and k.type = 'your_turn' and k.status = 'open' and k.valid_until > p_now);
$$;
revoke all on function public.notify_your_turn_pending(uuid, timestamptz) from public, anon, authenticated;

create or replace function public.notify_gate_eval(
  p_user uuid, p_category text, p_kind text, p_dedupe text DEFAULT NULL, p_ctx jsonb DEFAULT '{}'::jsonb,
  p_now timestamptz DEFAULT NULL)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $function$
declare
  v_now timestamptz := coalesce(p_now, now());
  c jsonb := coalesce(p_ctx, '{}'::jsonb);
  v_cat text := lower(coalesce(nullif(p_category, ''), 'engagement'));
  v_kind text := lower(coalesce(p_kind, ''));
  v_type text;
  t public.notify_types%rowtype;
  pl public.notify_plan%rowtype;
  bd public.notify_group_budget%rowtype;
  pr record;
  mg record;
  v_layers jsonb := coalesce(public.deck_cfg('notify_rollout') -> 'layers', '{}'::jsonb);
  v_tz text; v_local timestamp; v_hour integer; v_ltime time; v_day date; v_member_day integer;
  v_grp text; v_usual smallint;
  v_base jsonb;
  v_reason text;
  v_quiet boolean;
  v_silent boolean := false;
  v_due timestamptz := nullif(c ->> 'due_at', '')::timestamptz;
  v_wake timestamptz;
  v_last_open timestamptz;
  -- counters
  v_today_b integer := 0; v_w7_b integer := 0; v_d14_b integer := 0; v_w7_cap integer := 0;
  v_type_today integer := 0; v_type_win integer := 0;
  v_last_b timestamptz;
  v_lock_n integer := 0;
  v_fatigued boolean := false;
  v_per_day integer; v_per_week integer; v_per_14d integer;
  v_gap integer;
  v_group_key text;
  v_slot_ok boolean; v_next_slot timestamptz;
  v_window interval := make_interval(mins => public.notify_cfg('group_window_minutes', 10)::int);
  v_day_start timestamptz;
  v_budgeted boolean;
  v_level text;
  v_has_dev boolean;
  v_prior_open timestamptz;
  v_fat_n integer; v_fat_all_unopened boolean; v_fat_newest timestamptz;
  v_reserved integer; v_sent_dd integer; v_sent_lm integer; v_sent_yt integer; v_dd_end time;
begin
  v_type := public.notify_type_for(v_cat, v_kind);
  select * into t from public.notify_types where type = v_type;
  v_budgeted := not t.always_sent;

  select p.account_status, p.notification_permission, p.timezone, p.country_code, p.created_at, p.current_streak
    into pr from public.profiles p where p.id = p_user;
  if not found then
    return jsonb_build_object('decision', 'drop', 'reason', 'no_profile', 'type', v_type);
  end if;

  begin
    v_tz := public.user_timezone(pr.timezone, pr.country_code);
    v_local := v_now at time zone v_tz;
  exception when others then
    v_tz := 'UTC';
    v_local := v_now at time zone 'UTC';
  end;
  v_hour := extract(hour from v_local)::integer;
  v_ltime := v_local::time;
  v_day := v_local::date;
  v_day_start := v_day::timestamp at time zone v_tz;
  v_member_day := (v_day - (pr.created_at at time zone v_tz)::date);   -- signup day = day 0

  select g.grp, g.usual_open_hour, g.last_open_at into mg from public.notify_member_groups g where g.user_id = p_user;
  v_last_open := public.user_last_open_at(p_user);   -- always fresh: the in-app check must not use the hourly copy
  v_grp := coalesce(mg.grp, public.notify_group_of(pr.created_at, v_last_open, v_now));
  v_usual := mg.usual_open_hour;

  v_level := case when v_type = 'account' and v_kind in ('new_signin', 'new_login') then 'time-sensitive' else t.level end;
  v_base := jsonb_build_object(
    'type', v_type, 'grp', v_grp, 'tier', v_grp, 'local_hour', v_hour, 'budgeted', v_budgeted,
    'priority', t.priority, 'channel', t.channel, 'level', v_level);

  -- 1) ALLOWED? ---------------------------------------------------------------------------------------------------------------------
  if coalesce(pr.account_status, 'active') <> 'active' then
    return v_base || jsonb_build_object('decision', 'drop', 'reason', 'account_not_active');
  end if;
  v_has_dev := exists (select 1 from public.push_tokens k where k.user_id = p_user);
  if not t.in_app_only then
    if not v_has_dev then
      return v_base || jsonb_build_object('decision', 'drop', 'reason', 'no_device');
    end if;
    if pr.notification_permission = 'denied' then
      return v_base || jsonb_build_object('decision', 'drop', 'reason', 'notifications_off');
    end if;
  end if;
  if not public.notification_group_enabled(p_user, t.pref_group) then
    return v_base || jsonb_build_object('decision', 'drop', 'reason', 'user_opted_out');
  end if;
  if t.needs_offers and not coalesce((select s.offers from public.member_notify_settings s where s.user_id = p_user), false) then
    return v_base || jsonb_build_object('decision', 'drop', 'reason', 'offers_not_opted_in');
  end if;
  if p_dedupe is not null and exists (
       select 1 from public.push_delivery_log l
       where l.user_id = p_user and l.dedupe_key = p_dedupe and l.decision = 'sent' and l.created_at > v_now - interval '30 minutes') then
    return v_base || jsonb_build_object('decision', 'drop', 'reason', 'duplicate');
  end if;

  select * into pl from public.notify_plan where grp = v_grp and type = v_type;
  if not found then
    return v_base || jsonb_build_object('decision', 'drop', 'reason',
      case v_type when 'similar_retired' then 'replaced_by_interest_pick' when 'boost_nudge' then 'retired' else 'not_in_plan_for_group' end);
  end if;
  if pl.from_day is not null and v_member_day < pl.from_day then
    return v_base || jsonb_build_object('decision', 'drop', 'reason', 'too_early');
  end if;
  if pl.to_day is not null and v_member_day > pl.to_day then
    return v_base || jsonb_build_object('decision', 'drop', 'reason', 'too_late');
  end if;
  if v_type = 'streak_risk' then
    if coalesce(pr.current_streak, 0) < 3 then
      return v_base || jsonb_build_object('decision', 'drop', 'reason', 'no_streak_at_risk');
    end if;
    if v_last_open is not null and (v_last_open at time zone v_tz)::date = v_day then
      return v_base || jsonb_build_object('decision', 'drop', 'reason', 'opened_today');
    end if;
  end if;
  if v_type = 'invite' and not (coalesce((c ->> 'after_match')::boolean, false) or coalesce((c ->> 'after_boost')::boolean, false)) then
    return v_base || jsonb_build_object('decision', 'drop', 'reason', 'invite_needs_match_or_boost');
  end if;
  if v_type = 'premium_offer' and public.user_is_premium_now(p_user) then
    return v_base || jsonb_build_object('decision', 'drop', 'reason', 'already_premium');
  end if;
  if t.in_app_only then
    return v_base || jsonb_build_object('decision', 'inbox', 'reason', 'in_app_only');
  end if;

  -- 2) STILL TRUE? ------------------------------------------------------------------------------------------------------------------
  v_reason := public.notify_still_true(p_user, v_type, c, v_now);
  if v_reason is not null then
    return v_base || jsonb_build_object('decision', 'drop', 'reason', v_reason);
  end if;

  -- Expiry: a budgeted push that waited past its life goes to the inbox (Liked Me 6 h, Your turn 12 h, Daily drop 24 h).
  if v_budgeted and v_due is not null and t.expiry_hours is not null
     and v_now > v_due + make_interval(secs => (t.expiry_hours * 3600)::int) then
    return v_base || jsonb_build_object('decision', 'inbox', 'reason', 'expired');
  end if;

  -- 3) IN THE APP RIGHT NOW? -> an in-app banner instead of a push ----------------------------------------------------------------
  if v_last_open is not null and v_last_open <= v_now and not coalesce((c ->> 'flush')::boolean, false) then
    if (v_budgeted and v_last_open > v_now - make_interval(mins => public.notify_cfg('in_app_minutes', 3)::int))
       or (not v_budgeted and v_last_open > v_now - make_interval(secs => public.notify_cfg('in_app_always_seconds', 60)::int)) then
      return v_base || jsonb_build_object('decision', 'inbox', 'reason', 'in_app', 'banner', true);
    end if;
  end if;

  -- 4) QUIET HOURS 10 pm - 8 am (the member's own clock) -----------------------------------------------------------------------------
  v_quiet := v_hour >= public.notify_cfg('quiet_start_hour', 22) or v_hour < public.notify_cfg('quiet_end_hour', 8);
  -- D1: a streak-at-risk push is never a night push (and has its own evening window below)
  if v_quiet and v_type = 'streak_risk' then
    return v_base || jsonb_build_object('decision', 'drop', 'reason', 'quiet_hours');
  end if;
  if v_quiet then
    if not v_budgeted then
      v_silent := true;
    else
      v_wake := ((case when v_hour >= 12 then v_day + 1 else v_day end)::timestamp
                 + make_interval(hours => public.notify_cfg('quiet_end_hour', 8)::int)) at time zone v_tz;
      return v_base || jsonb_build_object('decision', 'hold', 'reason', 'quiet_hours', 'hold_until', v_wake);
    end if;
  end if;

  -- 5) ONCE A DAY: locked to the type's daily allowance per (member, type, local date) -------------------------------------------------
  select coalesce(sum(l.n), 0)::integer into v_lock_n from public.notify_daily_lock l
    where l.user_id = p_user and l.type = v_type and l.local_date = v_day;

  -- the member's recent pushes (14 days), counted once
  select count(*) filter (where nt.always_sent = false and r.created_at >= v_day_start),
         count(*) filter (where nt.always_sent = false and r.created_at > v_now - interval '7 days'),
         count(*) filter (where nt.always_sent = false and r.created_at > v_now - interval '14 days'),
         count(*) filter (where (nt.always_sent = false or r.ntype in ('streak_risk', 'streak_restart')) and r.created_at > v_now - interval '7 days'),
         count(*) filter (where r.ntype = v_type and r.created_at >= v_day_start),
         count(*) filter (where r.ntype = v_type and r.created_at > v_now - make_interval(days => coalesce(pl.window_days, 1))),
         max(r.created_at) filter (where nt.always_sent = false)
    into v_today_b, v_w7_b, v_d14_b, v_w7_cap, v_type_today, v_type_win, v_last_b
  from public.notify_recent_sent(p_user, v_now - interval '14 days') r
  join public.notify_types nt on nt.type = r.ntype
  where r.created_at <= v_now;

  if pl.per_day is not null and greatest(v_lock_n, v_type_today) >= pl.per_day then
    return v_base || jsonb_build_object('decision', 'drop', 'reason', 'already_today');
  end if;
  if pl.per_window is not null and v_type_win >= pl.per_window then
    return v_base || jsonb_build_object('decision', 'drop', 'reason', 'type_limit_reached');
  end if;

  -- timing slots (the daily rhythm); Daily drop moves to the hour they usually open the app
  if (v_budgeted or v_type in ('streak_risk', 'streak_restart')) and coalesce((v_layers ->> 'slots')::boolean, false) and exists (select 1 from public.notify_slots s where s.grp = v_grp and s.type = v_type)   -- D1: streak types follow their slot too
     and not coalesce((c ->> 'flush')::boolean, false) then
    select exists (
             select 1 from public.notify_slots s
             where s.grp = v_grp and s.type = v_type
               and v_ltime >= (case when v_type = 'daily_drop' and v_usual between 9 and 20 then make_time(v_usual, 0, 0) else s.slot_time end)
               and v_ltime <  (case when v_type = 'daily_drop' and v_usual between 9 and 20 then make_time(v_usual, 0, 0) else s.slot_time end)
                              + make_interval(mins => s.window_minutes)),
           (select min(((v_day + (case when v_type = 'daily_drop' and v_usual between 9 and 20 then make_time(v_usual, 0, 0) else s.slot_time end))::timestamp
                       at time zone v_tz))
              from public.notify_slots s where s.grp = v_grp and s.type = v_type
                and (case when v_type = 'daily_drop' and v_usual between 9 and 20 then make_time(v_usual, 0, 0) else s.slot_time end) > v_ltime)
      into v_slot_ok, v_next_slot;
    if not v_slot_ok then
      if v_next_slot is null then
        select (((v_day + 1) + (case when v_type = 'daily_drop' and v_usual between 9 and 20 then make_time(v_usual, 0, 0) else min(s.slot_time) end))::timestamp
                at time zone v_tz) into v_next_slot
          from public.notify_slots s where s.grp = v_grp and s.type = v_type;
      end if;
      return v_base || jsonb_build_object('decision', 'hold', 'reason', 'outside_slot', 'hold_until', v_next_slot);
    end if;
  end if;

  -- 6) BUDGET AND SPACING (budgeted only) ----------------------------------------------------------------------------------------------
  if v_budgeted then
    select * into bd from public.notify_group_budget where grp = v_grp;
    -- fatigue: the last 5 budgeted pushes (each at least 6 h old) all unopened, the newest within 14 days, and nothing opened since
    select count(*), coalesce(bool_and(f.opened_at is null), false), max(f.created_at)
      into v_fat_n, v_fat_all_unopened, v_fat_newest
    from (
      select r.created_at, r.opened_at from public.notify_recent_sent(p_user, v_now - interval '60 days') r
      join public.notify_types nt on nt.type = r.ntype and nt.always_sent = false
      where r.created_at <= v_now - make_interval(hours => public.notify_cfg('fatigue_unopened_after_hours', 6)::int)
      order by r.created_at desc
      limit public.notify_cfg('fatigue_run', 5)::int) f;
    v_fatigued := v_fat_n = public.notify_cfg('fatigue_run', 5)::int and v_fat_all_unopened
                  and v_fat_newest > v_now - make_interval(days => public.notify_cfg('fatigue_days', 14)::int)
                  and not exists (select 1 from public.notify_recent_sent(p_user, v_fat_newest) g
                                  join public.notify_types gt on gt.type = g.ntype and gt.always_sent = false
                                  where g.opened_at is not null);
    v_fatigued := coalesce(v_fatigued, false);

    v_per_day  := case when bd.per_day  is null then null when v_fatigued then greatest(1, bd.per_day  / 2) else bd.per_day  end;
    v_per_week := case when bd.per_week is null then null when v_fatigued then greatest(1, bd.per_week / 2) else bd.per_week end;
    v_per_14d  := case when bd.per_14d  is null then null when v_fatigued then greatest(1, bd.per_14d  / 2) else bd.per_14d  end;

    if v_per_day is not null and v_today_b >= v_per_day then
      return v_base || jsonb_build_object('decision', 'inbox', 'reason', 'daily_budget', 'fatigued', v_fatigued);
    end if;
    if v_per_week is not null and v_w7_b >= v_per_week then
      return v_base || jsonb_build_object('decision', 'inbox', 'reason', 'weekly_budget', 'fatigued', v_fatigued);
    end if;
    if v_per_14d is not null and v_d14_b >= v_per_14d then
      return v_base || jsonb_build_object('decision', 'inbox', 'reason', 'two_week_budget', 'fatigued', v_fatigued);
    end if;
    if v_w7_cap >= public.notify_cfg('hard_week_cap', 30) then
      return v_base || jsonb_build_object('decision', 'inbox', 'reason', 'hard_weekly_cap');
    end if;

    -- D2 PRIORITY: Liked Me reminder (1), Your turn (2) and Daily drop (3) must still be able to take their place today. A lower-priority type may
    -- only spend the daily cap down to the number of those that are still due for this member today.
    if t.priority > 3 and v_per_day is not null then
      select count(*) filter (where r.ntype = 'daily_drop'), count(*) filter (where r.ntype = 'liked_me_reminder'), count(*) filter (where r.ntype = 'your_turn')
        into v_sent_dd, v_sent_lm, v_sent_yt
      from public.notify_recent_sent(p_user, v_day_start) r where r.created_at <= v_now;
      v_reserved := 0;
      select max(s.slot_time + make_interval(mins => s.window_minutes))::time into v_dd_end from public.notify_slots s where s.grp = v_grp and s.type = 'daily_drop';
      if exists (select 1 from public.notify_plan x where x.grp = v_grp and x.type = 'daily_drop') and v_sent_dd = 0
         and (v_dd_end is null or v_ltime < v_dd_end) then v_reserved := v_reserved + 1; end if;
      if exists (select 1 from public.notify_plan x where x.grp = v_grp and x.type = 'liked_me_reminder') and v_sent_lm = 0
         and public.notify_still_true(p_user, 'liked_me_reminder', '{}'::jsonb, v_now) is null then v_reserved := v_reserved + 1; end if;
      if exists (select 1 from public.notify_plan x where x.grp = v_grp and x.type = 'your_turn') and v_sent_yt = 0
         and public.notify_your_turn_pending(p_user, v_now) then v_reserved := v_reserved + 1; end if;
      if v_reserved > 0 and (v_per_day - v_today_b) <= v_reserved then
        return v_base || jsonb_build_object('decision', 'inbox', 'reason', 'reserved_for_higher_priority', 'reserved', v_reserved);
      end if;
    end if;

    v_gap := coalesce(bd.min_gap_hours, public.notify_cfg('min_gap_hours', 2)::int);
    if v_last_b is not null and v_last_b > v_now - make_interval(hours => v_gap) then
      return v_base || jsonb_build_object('decision', 'hold', 'reason', 'spacing',
                                          'hold_until', v_last_b + make_interval(hours => v_gap));
    end if;

    -- 7) HIGHEST VALUE FIRST: a more valuable push that is waiting for this member goes before this one
    if exists (select 1 from public.notify_candidates k
               where k.user_id = p_user and k.status = 'open' and k.valid_until > v_now
                 and k.type <> v_type and k.priority < t.priority) then
      return v_base || jsonb_build_object('decision', 'hold', 'reason', 'higher_priority_first',
                                          'hold_until', v_now + make_interval(mins => public.notify_cfg('candidate_wait_minutes', 10)::int));
    end if;
  end if;

  -- 9a) GROUPING: one push per chat per 10 minutes; likes within 10 minutes combine --------------------------------------------------
  if t.grouped and coalesce((v_layers ->> 'grouping')::boolean, false) then
    v_group_key := case v_type
      when 'message' then case when coalesce(c ->> 'chat_id', c ->> 'match_id', c ->> 'sender_id') is not null
                               then 'msg:' || coalesce(c ->> 'chat_id', c ->> 'match_id', c ->> 'sender_id') end
      else 'like' end;
    if v_group_key is not null and not coalesce((c ->> 'flush')::boolean, false) then
      select max(r.created_at) into v_prior_open from public.notify_recent_sent(p_user, v_now - v_window) r where r.group_key = v_group_key;
      if v_prior_open is not null then
        return v_base || jsonb_build_object('decision', 'hold', 'reason', 'grouped', 'hold_until', v_prior_open + v_window,
                                            'group_key', v_group_key);
      end if;
    end if;
  end if;

  return v_base || jsonb_build_object(
    'decision', case when v_silent then 'silent' else 'send' end,
    'reason', case when v_silent then 'quiet_hours_silent' else 'ok' end,
    'silent', v_silent, 'group_key', v_group_key, 'fatigued', v_fatigued);
end;
$function$;;
revoke all on function public.notify_gate_eval(uuid, text, text, text, jsonb, timestamptz) from public, anon, authenticated;

create or replace function public.notify_flags(p_user uuid, p_type text, p_kind text, p_ctx jsonb, p_grp text, p_now timestamptz)
returns jsonb language plpgsql stable security definer set search_path = '' as
$$
declare
  v_tz text; v_local timestamp; v_hour int; v_dow int;
  v_n int := coalesce(nullif(coalesce(p_ctx ->> 'n', p_ctx ->> 'count'), '')::int, 1);
  v_first boolean := false;
  v_streak int := coalesce(nullif(p_ctx ->> 'streak', '')::int, 0);
  v_days_away numeric;
  v_previews boolean;
begin
  begin
    select public.user_timezone(p.timezone, p.country_code) into v_tz from public.profiles p where p.id = p_user;
    v_local := p_now at time zone v_tz;
  exception when others then v_local := p_now at time zone 'UTC';
  end;
  v_hour := extract(hour from v_local)::int;
  v_dow := extract(isodow from v_local)::int;
  select s.previews into v_previews from public.member_notify_settings s where s.user_id = p_user;
  v_previews := coalesce(v_previews, true);
  v_days_away := extract(epoch from (p_now - coalesce(public.user_last_open_at(p_user), p_now))) / 86400;

  v_first := case p_type
    when 'like'  then (select count(*) from public.likes l where l.liked_id = p_user) <= 1
    when 'match' then (select count(*) from public.matches m where p_user in (m.user1_id, m.user2_id)) <= 1
    when 'daily_drop' then not exists (select 1 from public.notify_recent_sent(p_user, '-infinity') r where r.ntype = 'daily_drop')
    else false end;

  return jsonb_build_object(
    'any', true,
    'first_ever', v_first,
    'first_pick', v_first and coalesce((p_ctx ->> 'has_pick')::boolean, false),
    'shared_interest', coalesce(p_ctx ->> 'interest', '') <> '',
    'morning', v_hour >= 5 and v_hour < 12,
    'evening', v_hour >= 17 and v_hour < 22,
    'weekend_evening', v_dow >= 5 and v_hour >= 17 and v_hour < 22,
    'one', v_n = 1, 'multi', v_n >= 2,
    'previews_on', v_previews, 'previews_off', not v_previews,
    'away', p_grp in ('away', 'long_gone'),
    'less_active', p_grp = 'less_active',
    'new_member', p_grp = 'new',
    'long_gone', p_grp = 'long_gone',
    'streak_3_6', v_streak between 3 and 6, 'streak_7p', v_streak >= 7,
    'has_pick', coalesce((p_ctx ->> 'has_pick')::boolean, false),
    'no_pick', not coalesce((p_ctx ->> 'has_pick')::boolean, false),
    'has_person', coalesce(p_ctx ->> 'name', '') <> '' and coalesce(p_ctx ->> 'interest', '') <> '',
    'has_first_name', coalesce(p_ctx ->> 'first_name', '') <> '',
    -- D5: the gate computes it itself (a push of this type already went today), senders no longer have to pass it
    'second_of_day', coalesce((p_ctx ->> 'second_of_day')::boolean, false)
                     or exists (select 1 from public.notify_recent_sent(p_user, (v_local::date::timestamp at time zone coalesce(v_tz, 'UTC'))) r where r.ntype = p_type),
    'nearby_5', coalesce(nullif(p_ctx ->> 'nearby', '')::int, 0) >= 5,
    'days_away_14', v_days_away >= 14,
    'likes_waiting', coalesce((p_ctx ->> 'likes_waiting')::boolean, false),
    'new_member_day3', p_grp = 'new',
    'real_discount', coalesce(p_ctx ->> 'discount_pct', '') <> '' and coalesce(p_ctx ->> 'discount_end', '') <> '',
    'played_before', coalesce((p_ctx ->> 'played_before')::boolean, false),
    'after_match', coalesce((p_ctx ->> 'after_match')::boolean, false),
    'after_boost', coalesce((p_ctx ->> 'after_boost')::boolean, false),
    'reply', coalesce(p_ctx ->> 'reminder', '') = 'reply',
    'first_message', coalesce(p_ctx ->> 'reminder', '') = 'first_message',
    'second_reminder', coalesce((p_ctx ->> 'second_reminder')::boolean, false),
    'boost_result', coalesce(p_ctx ->> 'boost_state', 'result') = 'result',
    'boost_extended', coalesce(p_ctx ->> 'boost_state', '') = 'extended',
    'boost_returned', coalesce(p_ctx ->> 'boost_state', '') = 'returned',
    'photos_lt3', coalesce(nullif(p_ctx ->> 'photos', '')::int, 3) < 3,
    'no_bio', coalesce((p_ctx ->> 'no_bio')::boolean, false),
    'not_verified', coalesce((p_ctx ->> 'not_verified')::boolean, false),
    'action_taken', coalesce((p_ctx ->> 'action_taken')::boolean, false),
    'inviter', coalesce(p_ctx ->> 'role', '') = 'inviter',
    'invitee', coalesce(p_ctx ->> 'role', '') = 'invitee');
end;
$$;;
revoke all on function public.notify_flags(uuid, text, text, jsonb, text, timestamptz) from public, anon, authenticated;

create or replace function public.notify_pick_wording(p_user uuid, p_type text, p_kind text, p_ctx jsonb, p_grp text,
                                                       p_now timestamptz DEFAULT NULL, p_seed double precision DEFAULT NULL)
returns table (wording_id text, title text, body text)
language plpgsql volatile security definer set search_path = ''
as $function$
#variable_conflict use_column
declare
  v_now timestamptz := coalesce(p_now, now());
  v_flags jsonb := public.notify_flags(p_user, p_type, p_kind, p_ctx, p_grp, coalesce(p_now, now()));
  v_repeat_days integer := case when p_grp in ('away', 'long_gone') then public.notify_cfg('repeat_days_away', 14)::int
                                else public.notify_cfg('repeat_days', 7)::int end;
  v_explore double precision := public.notify_cfg('explore_pct', 20) / 100.0;
  v_seed double precision := coalesce(p_seed, random());
  v_pc jsonb := p_ctx || jsonb_strip_nulls(jsonb_build_object(
      'views_people', case when nullif(p_ctx ->> 'views', '') is not null then public.notify_count_phrase((p_ctx ->> 'views')::int, 'person', 'people') end,
      'likes_phrase', case when nullif(p_ctx ->> 'likes', '') is not null then public.notify_count_phrase((p_ctx ->> 'likes')::int, 'like', 'likes') end,
      'n_new_people', case when nullif(p_ctx ->> 'n', '') is not null then public.notify_count_phrase((p_ctx ->> 'n')::int, 'new person', 'new people') end));
  v_title_max integer := public.notify_cfg('title_max', 30)::int;
  v_body_max integer := public.notify_cfg('body_max', 90)::int;
  v_min_sends integer := 1000;
  v_ids text[];
  v_pool text[];
  v_order text[];
  v_best text;
  v_pick text;
  v_today_words text[];
  r record;
  v_always boolean := coalesce((select nt.always_sent from public.notify_types nt where nt.type = p_type), false);
  v_t text; v_b text; v_word text;
  v_tz text; v_day_start timestamptz;
begin
  begin
    select public.user_timezone(p.timezone, p.country_code) into v_tz from public.profiles p where p.id = p_user;
    v_day_start := (v_now at time zone v_tz)::date::timestamp at time zone v_tz;
  exception when others then v_day_start := date_trunc('day', v_now);
  end;

  -- 1) conditions true now
  select array_agg(w.id order by w.rank, w.id) into v_ids
  from public.notify_wording w
  where w.type = p_type and w.active and not w.fallback and public.notify_cond_true(w.cond, v_flags, p_kind);
  if v_ids is null then v_ids := '{}'; end if;

  -- 2) not in the last 7 (14) days; if nothing is left, the one sent longest ago
  if cardinality(v_ids) = 0 then
    -- D5: nothing true applies: the type's always-allowed fallback (never the sender's own text for a live member)
    return query select w.id, w.title, w.body from public.notify_wording w where w.type = p_type and w.fallback and w.active order by w.rank limit 1;
    return;
  end if;
  select array_agg(x order by ord) into v_pool
  from unnest(v_ids) with ordinality u(x, ord)
  where not exists (select 1 from public.notify_recent_sent(p_user, v_now - make_interval(days => v_repeat_days)) s where s.wording_id = x);
  if v_pool is null then
    select array[x] into v_pool
    from unnest(v_ids) with ordinality u(x, ord)
    order by coalesce((select max(s.created_at) from public.notify_recent_sent(p_user, '-infinity') s where s.wording_id = x), '-infinity'), ord
    limit 1;
  end if;

  -- 3) best performing 80%, another 20%
  select s.wording_id into v_best from public.notify_wording_stats s
   where s.wording_id = any (v_pool) and s.sends >= v_min_sends order by s.open_rate desc, s.sends desc limit 1;
  v_best := coalesce(v_best, v_pool[1]);
  if cardinality(v_pool) > 1 and v_seed < v_explore then
    v_pick := (select x from unnest(v_pool) x where x <> v_best order by md5(x || v_seed::text) limit 1);
  else
    v_pick := v_best;
  end if;
  v_order := array[v_pick] || array(select x from unnest(v_pool) x where x <> v_pick);

  -- today's first words (rule 5)
  select coalesce(array_agg(distinct s.first_word), '{}') into v_today_words
  from public.notify_recent_sent(p_user, v_day_start) s where s.first_word is not null;

  -- 4) + 5) first version that fits: values present, title <= 30, body <= 90, first word not used today
  for r in select w.id, w.title, w.body from unnest(v_order) with ordinality o(x, ord)
           join public.notify_wording w on w.id = o.x order by o.ord loop
    v_t := public.notify_render(r.title, v_pc);
    v_b := public.notify_render(r.body, v_pc);
    continue when v_t is null or v_b is null;
    continue when char_length(v_t) > v_title_max or char_length(v_b) > v_body_max;
    v_word := lower(regexp_replace(split_part(btrim(v_t), ' ', 1), '[^[:alnum:]]', '', 'g'));
    continue when v_word <> '' and v_word = any (v_today_words) and not v_always;   -- real people / account pushes are exempt
    return query select r.id, v_t, v_b;
    return;
  end loop;
  -- D5: nothing fits (rule 5 / length): the fallback version, which is always allowed
  return query select w.id, w.title, w.body from public.notify_wording w where w.type = p_type and w.fallback and w.active order by w.rank limit 1;
  return;
end;
$function$;;
revoke all on function public.notify_pick_wording(uuid, text, text, jsonb, text, timestamptz, double precision) from public, anon, authenticated;

create or replace function public.claim_notify_emails(p_max integer DEFAULT 200, p_only_users uuid[] DEFAULT NULL,
                                                      p_dry_run boolean DEFAULT true, p_now timestamptz DEFAULT NULL)
returns table (user_id uuid, email text, first_name text, email_type text, ref text, marketing boolean, subject text, preview text,
               headline text, button text, url_path text, vars jsonb, log_id bigint, postal_address text)
language plpgsql security definer set search_path = ''
as $function$
#variable_conflict use_column
declare
  v_now timestamptz := coalesce(p_now, now());
  v_cfg jsonb := coalesce(public.deck_cfg('notify') -> 'email', '{}'::jsonb);
  v_postal text := coalesce(v_cfg ->> 'postal_address', '');
  v_cutback boolean := public.notify_email_cutback();
  u record;
  t record;
  v_returned integer := 0;
  v_tz text; v_local timestamp; v_day date; v_day_start timestamptz; v_dow integer; v_member_day integer;
  v_days_open integer;
  v_push_off boolean;
  v_engaged boolean;
  v_mk_7d integer; v_mk_14d integer; v_mk_first10 integer; v_act_likes_7d integer;
  v_cap_ok boolean;
  v_type text; v_ref text; v_vars jsonb; v_due boolean;
  v_n integer; v_likes integer; v_views integer; v_matches integer; v_interest text; v_name text; v_oldest timestamptz;
  v_log bigint;
  v_premium boolean;
  v_pushed_today boolean;
  c record;
  m record;
  w integer;
begin
  if not p_dry_run then
    delete from public.notify_email_log l where l.status = 'claimed' and l.created_at < now() - interval '30 minutes';
  end if;

  for u in
    select p.id as uid, lower(btrim(p.email)) as em, p.first_name as fn, p.created_at, p.country_code, p.interests, g.grp, g.last_open_at,
           public.user_timezone(p.timezone, p.country_code) as tz
    from public.profiles p
    join public.notify_member_groups g on g.user_id = p.id
    where coalesce(p.account_status, 'active') = 'active' and p.is_admin is not true
      and p.email ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
      and (g.grp <> 'gone' or not exists (select 1 from public.notify_email_log l0 where l0.user_id = p.id and l0.email_type = 'winback_90'))   -- Gone: only the final day-90 email, once
      and (p_only_users is null or p.id = any (p_only_users))
      and public.notify_enabled(p.id, 'email')
      and not exists (select 1 from public.email_suppression_list s where s.email = lower(btrim(p.email)) and s.released_at is null)
    order by random()   -- fair: a different slice of members each run
    limit greatest(p_max, 1) * 20
  loop
    exit when v_returned >= p_max;
    begin
      begin v_local := v_now at time zone u.tz; exception when others then v_local := v_now at time zone 'UTC'; u.tz := 'UTC'; end;
      v_day := v_local::date; v_dow := extract(isodow from v_local)::int;
      v_day_start := v_day::timestamp at time zone u.tz;
      v_member_day := v_day - (u.created_at at time zone u.tz)::date;
      v_days_open := floor(extract(epoch from (v_now - coalesce(u.last_open_at, u.created_at))) / 86400);
      v_engaged := coalesce(u.last_open_at, u.created_at) > v_now - make_interval(days => coalesce((v_cfg ->> 'engaged_days')::int, 30));
      v_premium := public.user_is_premium_now(u.uid);
      v_push_off := not exists (select 1 from public.push_tokens k where k.user_id = u.uid)
                    or exists (select 1 from public.profiles q where q.id = u.uid and q.notification_permission = 'denied');

      -- one plan email per member per day
      continue when exists (select 1 from public.notify_email_log l where l.user_id = u.uid and l.created_at >= v_day_start and l.created_at <= v_now);

      -- marketing counters
      select count(*) filter (where l.marketing and l.created_at > v_now - interval '7 days'),
             count(*) filter (where l.marketing and l.created_at > v_now - interval '14 days'),
             count(*) filter (where l.marketing and l.created_at >= u.created_at and l.created_at < u.created_at + interval '10 days'),
             count(*) filter (where l.email_type = 'likes_waiting' and l.created_at > v_now - interval '7 days')
        into v_mk_7d, v_mk_14d, v_mk_first10, v_act_likes_7d
      from public.notify_email_log l where l.user_id = u.uid and l.created_at > least(v_now - interval '14 days', u.created_at);

      v_type := null; v_ref := null; v_vars := '{}'::jsonb;

      for t in select * from public.notify_email_templates order by priority, type loop
        continue when u.grp = 'gone' and t.type <> 'winback_90';
        v_due := false; v_vars := jsonb_build_object('name', public.push_name(u.fn));
        v_ref := null;

        -- ---------- activity emails (not marketing) ----------
        if t.type = 'new_match' then
          select m2.id, m2.created_at, pp.first_name into m
          from public.matches m2
          join public.profiles pp on pp.id = case when m2.user1_id = u.uid then m2.user2_id else m2.user1_id end
          where u.uid in (m2.user1_id, m2.user2_id) and m2.created_at > v_now - interval '72 hours'
            and pp.account_status = 'active'
            and coalesce(u.last_open_at, '-infinity') < m2.created_at
            and (case when u.grp in ('new', 'active') then v_push_off and m2.created_at < v_now - interval '10 minutes'
                      else (v_push_off and m2.created_at < v_now - interval '10 minutes') or m2.created_at < v_now - interval '24 hours' end)
            and not exists (select 1 from public.notify_email_log l where l.user_id = u.uid and l.email_type = 'new_match' and l.ref = m2.id::text)
          order by m2.created_at desc limit 1;
          if m.id is not null then
            v_due := true; v_ref := m.id::text; v_vars := v_vars || jsonb_build_object('name', public.push_name(m.first_name));
          end if;

        elsif t.type in ('unread_message', 'unread_reminder') then
          select x.match_id, x.sender_id, x.first_at, pp.first_name into c
          from (select ch.match_id, ch.sender_id, min(ch.created_at) as first_at
                from public.chats ch
                where ch.recipient_id = u.uid and not coalesce(ch.is_read, false) and ch.created_at > v_now - interval '10 days'
                group by ch.match_id, ch.sender_id) x
          join public.profiles pp on pp.id = x.sender_id
          where pp.account_status = 'active'
            and ((t.type = 'unread_message'
                  and (case when v_push_off then x.first_at < v_now - interval '10 minutes' else x.first_at < v_now - interval '24 hours' end)
                  and not exists (select 1 from public.notify_email_log l where l.user_id = u.uid and l.email_type = 'unread_message' and l.ref = x.match_id::text))
              or (t.type = 'unread_reminder'
                  and exists (select 1 from public.notify_email_log l where l.user_id = u.uid and l.email_type = 'unread_message' and l.ref = x.match_id::text
                              and l.created_at < v_now - interval '3 days')
                  and not exists (select 1 from public.notify_email_log l where l.user_id = u.uid and l.email_type = 'unread_reminder' and l.ref = x.match_id::text)))
          order by x.first_at limit 1;
          if c.match_id is not null then
            v_due := true; v_ref := c.match_id::text; v_vars := v_vars || jsonb_build_object('name', public.push_name(c.first_name));
          end if;

        elsif t.type = 'likes_waiting' then
          select count(*)::int, min(ul.liked_at) into v_n, v_oldest
          from public.undecided_likers(u.uid, v_now) ul
          where not exists (select 1 from public.notify_liked_me_seen s where s.user_id = u.uid and s.seen_at >= ul.liked_at);
          if coalesce(v_n, 0) > 0
             and coalesce(u.last_open_at, '-infinity') < v_oldest
             and (case when u.grp in ('new', 'active') then v_push_off else v_push_off or v_oldest < v_now - interval '24 hours' end)
             and v_act_likes_7d < (case when u.grp in ('new', 'active', 'less_active') then 2 else 1 end) then
            v_due := true; v_ref := v_day::text; v_vars := v_vars || jsonb_build_object('n', v_n, 'people', public.notify_count_phrase(v_n, 'person', 'people'));
          end if;

        -- ---------- marketing emails ----------
        elsif t.type = 'welcome' then
          v_due := u.grp = 'new' and v_member_day = 0; v_ref := 'once';
        elsif t.type = 'tips' then
          v_due := u.grp = 'new' and v_member_day = 3; v_ref := 'once';
        elsif t.type = 'premium_new' then
          v_due := u.grp = 'new' and v_member_day = 5 and not v_premium; v_ref := 'once';
        elsif t.type = 'recap_first_week' then
          if u.grp = 'new' and v_member_day = 7 then
            select count(*)::int into v_views from public.profile_views pv where pv.viewed_id = u.uid and pv.created_at >= u.created_at;
            select count(*)::int into v_likes from public.likes lk where lk.liked_id = u.uid and lk.created_at >= u.created_at;
            if v_views > 0 or v_likes > 0 then
              v_due := true; v_ref := 'once';
              v_vars := v_vars || jsonb_build_object('summary',
                case when v_likes > 0 and v_views > 0 then public.notify_count_phrase(v_views, 'person', 'people') || ' saw you; ' || v_likes || ' liked you.' when v_likes > 0 then public.notify_count_phrase(v_likes, 'person', 'people') || ' liked you.' else public.notify_count_phrase(v_views, 'person', 'people') || ' saw your profile.' end);
            end if;
          end if;
        elsif t.type = 'weekly_recap' then
          if u.grp = 'active' and v_dow = 1 + mod(abs(hashtext(u.uid::text)), 7) then
            select count(*)::int into v_likes from public.likes lk where lk.liked_id = u.uid and lk.created_at > v_now - interval '7 days';
            select count(*)::int into v_matches from public.matches mm where u.uid in (mm.user1_id, mm.user2_id) and mm.created_at > v_now - interval '7 days';
            if v_likes > 0 or v_matches > 0 then
              v_due := true; v_ref := to_char(v_day, 'IYYY-"W"IW');
              v_vars := v_vars || jsonb_build_object('likes', v_likes, 'matches', v_matches, 'likes_phrase', public.notify_count_phrase(v_likes, 'like', 'likes'), 'matches_phrase', public.notify_count_phrase(v_matches, 'match', 'matches'), 'invite_code', public.invite_code_for(u.uid));
            end if;
          end if;
        elsif t.type = 'premium_offer' then
          v_due := u.grp in ('less_active', 'away') and not v_premium
                   and not exists (select 1 from public.notify_email_log l where l.user_id = u.uid and l.email_type = 'premium_offer' and l.created_at > v_now - interval '14 days');
          v_ref := to_char(v_day, 'IYYY-"W"IW');
        elsif t.type = 'picks_for_you' then
          if u.grp in ('less_active', 'away')
             and not exists (select 1 from public.notify_email_log l where l.user_id = u.uid and l.email_type = 'picks_for_you' and l.created_at > v_now - interval '7 days') then
            select count(*)::int, (array_agg(public.notify_shared_interest(u.interests, cp.interests)) filter (where public.notify_shared_interest(u.interests, cp.interests) is not null))[1]
              into v_n, v_interest
            from public.profiles cp
            where cp.created_at > v_now - interval '14 days' and cp.account_status = 'active' and cp.is_archived is not true and cp.id <> u.uid
              and cp.country_code = u.country_code and public.notify_shared_interest(u.interests, cp.interests) is not null;
            if coalesce(v_n, 0) >= 1 then
              v_due := true; v_ref := to_char(v_day, 'IYYY-"W"IW'); v_vars := v_vars || jsonb_build_object('n', v_n, 'people', public.notify_count_phrase(v_n, 'person', 'people'), 'interest', v_interest);
            end if;
          end if;
        elsif t.type like 'winback_%' then
          w := substr(t.type, 9)::int;
          if u.grp in ('long_gone', 'gone') and v_days_open >= w and (w = 90 or v_days_open < w + 7)
             and not exists (select 1 from public.notify_email_log l where l.user_id = u.uid and l.email_type = t.type) then
            if w = 45 then
              select count(*)::int into v_n from public.profiles cp
              where cp.created_at > coalesce(u.last_open_at, u.created_at) and cp.account_status = 'active' and cp.country_code = u.country_code and cp.id <> u.uid;
              v_due := coalesce(v_n, 0) >= 5; v_vars := v_vars || jsonb_build_object('n', v_n);
            else
              v_due := true;
            end if;
            v_ref := 'once';
          end if;
        end if;

        continue when not v_due;

        -- ---------- caps ----------
        if t.marketing then
          if v_postal = '' then continue; end if;                                   -- CAN-SPAM: no marketing without a postal address
          -- D7: the win-back series is its own series: premium offers sent earlier (when the member was Away) never block it
          if t.type like 'winback_%' then null;
          else
          if not v_engaged and v_mk_7d >= 1 then continue; end if;                  -- not opened in 30 days: at most 1 a week
          if v_cutback and v_mk_14d >= coalesce((v_cfg ->> 'cutback_cap_days')::int, 14) / 14 then continue; end if;   -- complaints at 0.2%: 1 per 14 days
          v_cap_ok := case u.grp
            when 'new'         then v_mk_first10 < 4
            when 'active'      then v_mk_7d < 1
            when 'less_active' then v_mk_7d < 3
            when 'away'        then v_mk_7d < 3
            when 'long_gone'   then v_mk_14d < 1
            when 'gone'        then v_mk_14d < 1   -- only the final day-90 email gets here
            else false end;
          continue when not v_cap_ok;
          end if;
        end if;
        -- never repeat a push about the same thing the same day
        select exists (select 1 from public.notify_recent_sent(u.uid, v_day_start) r where r.ntype = any (public.notify_email_push_types(t.type))) into v_pushed_today;
        continue when v_pushed_today;

        v_type := t.type;
        exit;
      end loop;

      continue when v_type is null;

      select * into t from public.notify_email_templates where type = v_type;
      v_log := null;
      if not p_dry_run then
        insert into public.notify_email_log (user_id, email_type, ref, marketing) values (u.uid, v_type, v_ref, t.marketing)
        on conflict (user_id, email_type, ref) do nothing returning id into v_log;
        continue when v_log is null;
      end if;
      v_returned := v_returned + 1;
      return query select u.uid, u.em, u.fn, v_type, v_ref, t.marketing,
        public.notify_render(t.subject, v_vars), public.notify_render(t.preview, v_vars), t.headline, t.button, t.url_path, v_vars, v_log, v_postal;
    exception when others then
      raise warning 'claim_notify_emails: skipped % (%)', u.uid, sqlerrm;
    end;
  end loop;
end;
$function$;;
revoke all on function public.claim_notify_emails(integer, uuid[], boolean, timestamptz) from public, anon, authenticated;
grant execute on function public.claim_notify_emails(integer, uuid[], boolean, timestamptz) to service_role;

CREATE OR REPLACE FUNCTION public.plan_daily_pushes(p_limit integer DEFAULT 500)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  u record;
  w record;
  m record;
  v_today date;
  v_midnight timestamptz;
  v_dow integer;
  v_active boolean;
  v_need integer;
  v_recent text[];
  v_pitches integer;
  v_pitch_today boolean;
  v_times timestamptz[];
  v_titles text[];
  v_pair boolean;
  v_paired boolean;
  v_added integer;
  v_send_at timestamptz;
  v_follow_at timestamptz;
  v_campaign uuid;
  v_touched uuid[] := '{}';
  v_live boolean;   -- NOTIFICATIONS PLAN
  v_checked integer := 0;
begin
  if not public.try_acquire_worker_lock('plan-daily-pushes', 300) then
    return 0;
  end if;

  begin
    for u in
      select p.id, lower(trim(p.email)) as email, p.country, p.created_at, z.tz, z.local_now,
             public.user_last_active_at(p.id) as last_active,
             coalesce(us.plan_name = 'premium'
                      and us.status in ('active', 'cancelled', 'payment_pending')
                      and (us.expires_at is null or us.expires_at > now() - interval '30 minutes'), false) as is_premium,
             t.have
      from public.profiles p
      cross join lateral (
        select public.user_timezone(p.timezone, p.country_code) as tz,
               now() at time zone public.user_timezone(p.timezone, p.country_code) as local_now
      ) z
      left join public.push_day_plans d on d.user_id = p.id and d.local_date = z.local_now::date
      -- The day's pushes so far: daily pushes sent or still to come, plus any
      -- other broadcast (manual) they got today.
      cross join lateral (
        select count(*) filter (where c.occurrence_time = 'rotation' and c.occurrence_date = z.local_now::date
                                  and not r.follow_up and r.status in ('pending', 'processing', 'sent'))
             + count(*) filter (where c.occurrence_time is distinct from 'rotation' and r.status = 'sent'
                                  and r.sent_at >= (z.local_now::date::timestamp at time zone z.tz)) as have
        from public.broadcast_recipients r
        join public.broadcast_campaigns c on c.id = r.campaign_id
        where r.user_id = p.id and r.created_at > now() - interval '2 days'
      ) t
      left join public.user_subscriptions us on us.user_id = p.id
      where coalesce(p.account_status, 'active') = 'active'
        and coalesce(p.is_admin, false) = false
        and coalesce(p.notification_permission, '') <> 'denied'
        and exists (select 1 from public.push_tokens pt where pt.user_id = p.id)
        -- NOTIFICATIONS PLAN: for live members broadcasts go only to those who switched on Offers and news
        and (not public.notify_enabled(p.id, 'gate')
             or exists (select 1 from public.member_notify_settings s where s.user_id = p.id and s.offers))
        and z.local_now::time < time '20:30'
        and t.have < 2
        -- Checked about hourly (planned, or topped up after a drop).
        and (d.checked_at is null or d.checked_at < now() - interval '50 minutes')
      order by d.checked_at nulls first, p.id
      limit p_limit
    loop
      begin
        v_live := public.notify_enabled(u.id, 'gate');
        v_today := u.local_now::date;
        v_midnight := v_today::timestamp at time zone u.tz;
        v_dow := extract(isodow from u.local_now)::integer;
        v_active := coalesce(u.last_active > now() - interval '3 days', false);
        v_need := 2 - u.have;
        -- NOTIFICATIONS PLAN: live members: at most 1 a day and 2 a week, never a follow-up
        if public.notify_enabled(u.id, 'gate') then
          v_need := case when (select count(*) from public.broadcast_recipients r2
                                where r2.user_id = u.id and r2.status in ('pending', 'processing', 'sent')
                                  and r2.created_at > now() - interval '7 days') >= 2 then 0 else least(1, v_need) end;
        end if;

        -- Titles they've had in the last 14 days and today, today's push times,
        -- Premium messages in the last 7 days.
        select coalesce(array_agg(distinct c.title), '{}'),
               count(*) filter (where s.audience <> 'all' and r.created_at > now() - interval '7 days'),
               coalesce(array_agg(distinct c.title) filter (
                 where (c.occurrence_time = 'rotation' and c.occurrence_date = v_today) or r.sent_at >= v_midnight), '{}'),
               coalesce(array_agg(coalesce(r.sent_at, r.next_attempt_at)) filter (
                 where (c.occurrence_time = 'rotation' and c.occurrence_date = v_today and not r.follow_up)
                    or (c.occurrence_time is distinct from 'rotation' and r.sent_at >= v_midnight)), '{}'),
               coalesce(bool_or(s.audience <> 'all' and c.occurrence_date = v_today), false),
               coalesce(bool_or(r.follow_up and c.occurrence_date = v_today), false)
          into v_recent, v_pitches, v_titles, v_times, v_pitch_today, v_paired
        from public.broadcast_recipients r
        join public.broadcast_campaigns c on c.id = r.campaign_id
        left join public.scheduled_broadcasts s on s.id = c.scheduled_broadcast_id
        where r.user_id = u.id
          and r.status in ('pending', 'processing', 'sent')
          and r.created_at > now() - interval '14 days';

        -- About 1 day in 3, an active member's daily push gets a follow-up.
        v_pair := v_active and not v_paired and v_dow in (1, 3, 5, 6, 7) and random() < 0.35
                  and not public.notify_enabled(u.id, 'gate');   -- NOTIFICATIONS PLAN: follow-up broadcast removed
        v_added := 0;

        for w in
          select x.name,
                 date_trunc('minute', (v_today + x.from_t) + random() * (x.to_t - x.from_t)) as local_at
          from (values ('morning', time '08:00', time '10:00'),
                       ('midday', time '11:00', time '13:00'),
                       ('afternoon', case when v_live then time '15:00' else time '14:00' end, case when v_live then time '16:00' else time '16:00' end),
                       ('early_evening', time '17:00', time '19:00'),
                       ('evening', time '19:00', time '21:00')) as x(name, from_t, to_t)
          where not v_live or x.name = 'afternoon'   -- D4: live members' broadcasts only inside their 15:00 window
          order by random()
        loop
          exit when v_added >= v_need;
          v_send_at := w.local_at at time zone u.tz;
          continue when v_send_at < now() + interval '10 minutes';
          continue when exists (select 1 from unnest(v_times) t
                                where abs(extract(epoch from (t - v_send_at))) < 280 * 60);

          -- Something new to them in 14 days; if they've had everything, an
          -- older one (never one they already had today).
          select * into m from public.pick_rotation_message(
            u.email, u.country, u.created_at, u.is_premium, v_active, u.local_now, w.name, v_send_at,
            v_recent || v_titles, v_active and v_pitches < 2 and not v_pitch_today);
          if not found then
            select * into m from public.pick_rotation_message(
              u.email, u.country, u.created_at, u.is_premium, v_active, u.local_now, w.name, v_send_at,
              v_titles, false);
          end if;
          continue when not found;

          v_campaign := public.add_rotation_push(m.id, v_today, u.id, v_send_at, false, true);
          continue when v_campaign is null;
          v_times := v_times || v_send_at;
          v_titles := v_titles || m.title;
          v_pitch_today := v_pitch_today or m.audience <> 'all';
          v_added := v_added + 1;
          if not (v_campaign = any (v_touched)) then
            v_touched := v_touched || v_campaign;
          end if;

          -- The follow-up: a second, different message 3-8 minutes later
          -- (midday on, finishing before 9pm). Optional.
          if v_pair and not v_paired and w.name <> 'morning' and w.local_at::time <= time '20:50' then
            v_follow_at := v_send_at + make_interval(mins => 3 + floor(random() * 6)::integer);
            select * into m from public.pick_rotation_message(
              u.email, u.country, u.created_at, u.is_premium, v_active, u.local_now, w.name, v_follow_at,
              v_recent || v_titles, v_pitches < 2 and not v_pitch_today);
            if found then
              v_campaign := public.add_rotation_push(m.id, v_today, u.id, v_follow_at, true, false);
              if v_campaign is not null then
                v_paired := true;
                v_titles := v_titles || m.title;
                v_pitch_today := v_pitch_today or m.audience <> 'all';
                if not (v_campaign = any (v_touched)) then
                  v_touched := v_touched || v_campaign;
                end if;
              end if;
            end if;
          end if;
        end loop;

        insert into public.push_day_plans (user_id, local_date, planned, checked_at)
        values (u.id, v_today, u.have + v_added, now())
        on conflict (user_id, local_date) do update set planned = excluded.planned, checked_at = now();
        v_checked := v_checked + 1;
      exception when others then
        raise warning 'plan_daily_pushes: skipped user % (%)', u.id, sqlerrm;
      end;
    end loop;

    update public.broadcast_campaigns c
       set total_recipients = (select count(*) from public.broadcast_recipients r where r.campaign_id = c.id),
           status = 'processing'
     where c.id = any (v_touched);

    delete from public.push_day_plans where local_date < current_date - 30;
  exception when others then
    perform public.release_worker_lock('plan-daily-pushes');
    raise;
  end;

  perform public.release_worker_lock('plan-daily-pushes');
  return v_checked;
end;
$function$;;

-- ---------- D3 slot windows and D1 slots ----------
update public.notify_slots set window_minutes = 75;
update public.notify_slots set window_minutes = 90 where type = 'daily_drop';
update public.notify_slots set window_minutes = 90 where type = 'streak_restart';
delete from public.notify_slots where type = 'streak_risk';
insert into public.notify_slots (grp, type, slot_time, window_minutes) values
  ('new', 'streak_risk', time '20:00', 119), ('active', 'streak_risk', time '20:00', 119)
on conflict (grp, type, slot_time) do update set window_minutes = excluded.window_minutes;

-- streak restart at 08:30 local: the job runs at :35 (first :35 inside the 08:30 window)
do $$ begin
  perform cron.alter_job((select jobid from cron.job where jobname = 'send-streak-broken-notifications'), schedule := '35 * * * *');
end $$;

-- ---------- D5 fallback wording per budgeted type, D8, D9 ----------
alter table public.notify_wording add column if not exists fallback boolean not null default false;
insert into public.notify_wording (id, type, cond, rank, title, body, fallback) values
  ('fallback.liked_me_reminder', 'liked_me_reminder', 'any', 999, 'Likes are waiting', 'Open Liked Me to see who.', true),
  ('fallback.your_turn',         'your_turn',         'any', 999, 'Your chat is waiting', 'A quick reply keeps it going.', true),
  ('fallback.daily_drop',        'daily_drop',        'any', 999, 'Your picks are ready', 'Open DripLove to see them.', true),
  ('fallback.interest_pick',     'interest_pick',     'any', 999, 'Someone you might like', 'Take a look at who shares your interests.', true),
  ('fallback.welcome',           'welcome',           'any', 999, 'Welcome to DripLove', 'Your profile is live and your first picks are ready.', true),
  ('fallback.profile_tip',       'profile_tip',       'any', 999, 'Strengthen your profile', 'Small changes help the right people find you.', true),
  ('fallback.invite',            'invite',            'any', 999, 'Invite a friend', 'When they join, you both get a free Boost.', true),
  ('fallback.game',              'game',              'any', 999, 'A new game is live', 'Jump in and meet people who play along.', true),
  ('fallback.premium_offer',     'premium_offer',     'any', 999, 'See who likes you', 'Premium shows every like.', true),
  ('fallback.streak_risk',       'streak_risk',       'any', 999, 'Keep your streak going', 'Open DripLove before midnight to keep it.', true),
  ('fallback.streak_restart',    'streak_restart',    'any', 999, 'Fresh start today', 'Day 1 of a new streak. Your picks are ready.', true),
  ('fallback.boost_result',      'boost_result',      'any', 999, 'Your Boost has ended', 'See how it went in DripLove.', true)
on conflict (id) do update set title = excluded.title, body = excluded.body, fallback = true, active = true;
update public.notify_wording set body = '{views_people} saw you · {likes_phrase}' where id = 'boost.result';
update public.notify_wording set body = '{n_new_people} picked for you today.' where id = 'drop.no_pick';
update public.notify_wording set body = 'Your Drip Pick and Recommended are waiting.' where id = 'drop.less_active';
update public.notify_wording set body = 'Premium shows every like and lets you Boost any time.' where id = 'premium.any';
update public.notify_wording set body = 'See every like and Boost any time.' where id = 'premium.new';
update public.notify_email_templates set preview = 'Every like, and Boost any time.' where type = 'premium_new';
update public.notify_email_templates set preview = 'Every like, and Boost any time, in one plan.' where type = 'premium_offer';

-- NOTIFICATIONS PLAN, part 10: SLOT-LEVEL PRIORITY and a fixed slot plan (>= 2 h between the default slots). Idempotent.
--  New/Active: 09:00 Liked Me if due else Your turn; 12:00 interest pick; 15:00-15:30 one of invite/game/Premium/broadcast; 17:00-17:30 Your turn;
--  19:00-20:30 Daily drop; 20:00-21:59 streak at risk. Less active: 12:00 Liked Me else interest pick; 15:00 Your turn else interest pick; 19:00 Daily drop.
--  A lower-priority type now skips the member (hold 'higher_priority_due') when a higher one is still due and would be squeezed out.
--  The 15:00 senders' cron minutes move to :05/:10/:15 so they fall inside the 30-minute window.
-- ROLLBACK: re-create notify_gate_eval and plan_daily_pushes from 20261214600000, restore slots from 20261214100000, cron minutes :45 / :48 / :52.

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
    if (t.priority > 3 or t.type = 'your_turn') and v_per_day is not null then   -- 700000: Your turn also yields to the Daily drop's last place
      select count(*) filter (where r.ntype = 'daily_drop'), count(*) filter (where r.ntype = 'liked_me_reminder'), count(*) filter (where r.ntype = 'your_turn')
        into v_sent_dd, v_sent_lm, v_sent_yt
      from public.notify_recent_sent(p_user, v_day_start) r where r.created_at <= v_now;
      v_reserved := 0;
      select max(s.slot_time + make_interval(mins => s.window_minutes))::time into v_dd_end from public.notify_slots s where s.grp = v_grp and s.type = 'daily_drop';
      if exists (select 1 from public.notify_plan x where x.grp = v_grp and x.type = 'daily_drop') and v_sent_dd = 0
         and (v_dd_end is null or v_ltime < v_dd_end) then v_reserved := v_reserved + 1; end if;
      if t.priority > 3 and exists (select 1 from public.notify_plan x where x.grp = v_grp and x.type = 'liked_me_reminder') and v_sent_lm = 0
         and public.notify_still_true(p_user, 'liked_me_reminder', '{}'::jsonb, v_now) is null then v_reserved := v_reserved + 1; end if;
      if t.priority > 3 and exists (select 1 from public.notify_plan x where x.grp = v_grp and x.type = 'your_turn') and v_sent_yt = 0
         and public.notify_your_turn_pending(p_user, v_now) then v_reserved := v_reserved + 1; end if;
      if v_reserved > 0 and ((v_per_day - v_today_b) <= v_reserved or (v_per_week is not null and (v_per_week - v_w7_b) <= v_reserved)) then
        return v_base || jsonb_build_object('decision', 'inbox', 'reason', 'reserved_for_higher_priority', 'reserved', v_reserved);
      end if;
    end if;

    v_gap := coalesce(bd.min_gap_hours, public.notify_cfg('min_gap_hours', 2)::int);
    -- D2b SLOT-LEVEL PRIORITY: a lower-priority push waits when a higher-priority one (Liked Me reminder 1, Your turn 2, Daily drop 3) is still due
    -- for this member today and would be squeezed out by it: its window is open now, or it closes before the 2-hour spacing after this push ends.
    select count(*) filter (where r.ntype = 'daily_drop'), count(*) filter (where r.ntype = 'liked_me_reminder'), count(*) filter (where r.ntype = 'your_turn')
      into v_sent_dd, v_sent_lm, v_sent_yt
    from public.notify_recent_sent(p_user, v_day_start) r where r.created_at <= v_now;
    if exists (
      select 1 from (values ('liked_me_reminder', 1, v_sent_lm), ('your_turn', 2, v_sent_yt), ('daily_drop', 3, v_sent_dd)) y(ytype, yprio, ysent)
      where y.yprio < t.priority and y.ysent = 0
        and exists (select 1 from public.notify_plan x where x.grp = v_grp and x.type = y.ytype)
        and exists (select 1 from public.notify_slots s
                    where s.grp = v_grp and s.type = y.ytype
                      and v_ltime < (s.slot_time + make_interval(mins => s.window_minutes))::time
                      and (v_ltime >= s.slot_time or (s.slot_time + make_interval(mins => s.window_minutes))::time <= v_ltime + make_interval(hours => v_gap)))
        and (case y.ytype when 'liked_me_reminder' then public.notify_still_true(p_user, 'liked_me_reminder', '{}'::jsonb, v_now) is null
                          when 'your_turn' then public.notify_your_turn_pending(p_user, v_now)
                          else true end)) then
      return v_base || jsonb_build_object('decision', 'hold', 'reason', 'higher_priority_due',
                                          'hold_until', v_now + make_interval(mins => public.notify_cfg('candidate_wait_minutes', 10)::int));
    end if;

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
                       ('afternoon', case when v_live then time '15:00' else time '14:00' end, case when v_live then time '15:30' else time '16:00' end),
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

-- the slot plan
update public.notify_slots set window_minutes = 30 where type in ('invite', 'game', 'premium_offer', 'broadcast');
update public.notify_slots set window_minutes = 30 where type = 'your_turn' and slot_time = time '17:00';
update public.notify_slots set window_minutes = 90 where type = 'daily_drop';
update public.notify_slots set window_minutes = 75 where type in ('liked_me_reminder', 'interest_pick') or (type = 'your_turn' and slot_time = time '09:00');
-- Less active: 12:00 Liked Me / interest pick, 15:00 Your turn / interest pick, 19:00 Daily drop only
delete from public.notify_slots where grp = 'less_active' and type = 'liked_me_reminder' and slot_time <> time '12:00';
delete from public.notify_slots where grp = 'less_active' and type = 'your_turn' and slot_time <> time '15:00';
insert into public.notify_slots (grp, type, slot_time, window_minutes) values ('less_active', 'liked_me_reminder', time '12:00', 75), ('less_active', 'your_turn', time '15:00', 30)
on conflict (grp, type, slot_time) do update set window_minutes = excluded.window_minutes;
update public.notify_slots set window_minutes = 90 where grp in ('away', 'long_gone');

do $$ begin
  perform cron.alter_job((select jobid from cron.job where jobname = 'send-game-notifications-hourly'), schedule := '5 * * * *');
  perform cron.alter_job((select jobid from cron.job where jobname = 'send-premium-offers'), schedule := '10 * * * *');
  perform cron.alter_job((select jobid from cron.job where jobname = 'send-invite-asks'), schedule := '15 * * * *');
end $$;

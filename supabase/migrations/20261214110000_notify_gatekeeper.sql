-- NOTIFICATIONS PLAN, part 2 of 8: THE GATEKEEPER (one SQL entry point for every push decision).
--
-- README
--  * Every push already ends in the send-push-notification edge function, which asks public.push_eligibility(...) first (most SQL
--    senders ask it too, as a pre-check). That IS the single gate; this file turns it into the plan's gatekeeper IN PLACE:
--      notify_gate_eval(...)  PURE decision (STABLE): runs the nine checks in order and returns jsonb
--                             {decision: send|silent|inbox|drop|hold, reason, type, grp, silent, hold_until, banner, ...}
--      notify_gate(...)       the entry the edge function calls once per push (VOLATILE): evaluate + for live members take the
--                             once-a-day lock, register waiting candidates, add grouping, pick the wording, and LOG the decision
--                             (push_delivery_log for live members, notify_shadow_log for everybody else - shadow changes nothing)
--      push_eligibility(...)  SAME signature/columns as before. Live members (notify_enabled(uid,'gate')): answers from the
--                             gatekeeper (allowed = send | silent). Everybody else: the old body, byte for byte.
--  * The nine checks, in order:  1 allowed (account, device, push permission, this type on, Offers opt-in, in the plan for the
--    member's group, once-only windows)  2 still true (like withdrawn, match ended, already seen)  3 in the app right now ->
--    in-app banner  4 quiet hours 10 pm-8 am (always-sent arrive silent; budgeted wait or expire to the inbox)  5 once a day per
--    (member, type, local date)  6 budgets (day / week / 2 weeks / hard cap 30, fatigue halves them) and >= 2 h spacing
--    7 highest value first  8 wording (notify_pick_wording, part 4)  9 send, group (one push per chat / likes within 10 min) and
--    log EVERY decision with its reason.
--  * "hold" = not now, the sender tries again on its next run; "inbox" = not a push (expired / over budget / in the app): the
--    edge function stores it in the in-app inbox; "drop" = not true or not allowed (nothing stored).
--  * All numbers come from notify_plan / notify_group_budget / notify_slots / deck_config 'notify' (part 1).
--  * Replays (notify_replay, part 8) set the GUC notify.sim = '1' so the same rules read a temp table instead of the real log.
--
-- ROLLBACK: re-create push_eligibility from 20261211130000_notification_preferences.sql; drop function notify_gate,
--   notify_gate_eval, notify_recent_sent, notify_type_for, notify_flush_grouped; drop table member_notify_settings;
--   select cron.unschedule('notify-flush-grouped').

-- 0) Member-level notification settings that are NOT part of the min-two groups ---------------------------------------------------
create table if not exists public.member_notify_settings (
  user_id          uuid primary key references public.profiles(id) on delete cascade,
  offers           boolean not null default false,   -- "Offers and news": explicit opt-in (Apple 4.5.4); OFF by default
  offers_consent_at timestamptz,
  discreet         boolean not null default false,   -- every push reads "DripLove / You have a new notification."
  previews         boolean not null default true,    -- false: message pushes never show the text
  updated_at       timestamptz not null default now()
);
alter table public.member_notify_settings enable row level security;
revoke all on public.member_notify_settings from public, anon, authenticated;

-- 1) Which plan type is this push? (legacy category/kind -> plan type) -------------------------------------------------------------
create or replace function public.notify_type_for(p_category text, p_kind text)
returns text language sql immutable set search_path = '' as
$$
  select case
    when k in ('message', 'icebreaker')                          then 'message'
    when k = 'match' or k like 'icebreaker\_%'                   then 'match'
    when k in ('like', 'like_group')                             then 'like'
    when k = 'profile_view'                                      then 'profile_view'
    when k in ('streak_reminder', 'streak_risk')                 then 'streak_risk'
    when k in ('streak_ended', 'streak_restart')                 then 'streak_restart'
    when k in ('boost_started', 'boost_ended', 'boost_result', 'boost_returned', 'boost_extended') then 'boost_result'
    when k = 'boost_nudge'                                       then 'boost_nudge'
    when k = 'like_reminder' or c = 'like_reminder'              then 'liked_me_reminder'
    when k in ('match_nudge', 'your_turn', 'first_message')      then 'your_turn'
    when k in ('recommended', 'daily_drop', 'drip_pick')         then 'daily_drop'
    when k in ('smart_suggestion', 'reengagement', 'interest_pick') then 'interest_pick'
    when k = 'similar'                                           then 'similar_retired'
    when k = 'game'                                              then 'game'
    when k = 'broadcast' or c = 'broadcast'                      then 'broadcast'
    when k = 'premium_offer'                                     then 'premium_offer'
    when k = 'invite'                                            then 'invite'
    when k = 'invite_reward'                                     then 'invite_reward'
    when k = 'welcome'                                           then 'welcome'
    when k = 'profile_tip'                                       then 'profile_tip'
    when c in ('transactional', 'event')                         then 'account'
    else 'unplanned'
  end
  from (select lower(coalesce(p_category, '')) as c, lower(coalesce(p_kind, '')) as k) x;
$$;

-- 2) The member's recent SENT pushes (real log, or the replay's temp table) ------------------------------------------------------
create or replace function public.notify_recent_sent(p_user uuid, p_since timestamptz)
returns table (created_at timestamptz, ntype text, silent boolean, group_key text, first_word text, wording_id text,
               notification_id uuid, opened_at timestamptz)
language plpgsql stable security definer set search_path = '' as
$$
#variable_conflict use_column
begin
  if coalesce(current_setting('notify.sim', true), '') = '1' then
    return query
      select s.created_at, s.ntype, false, null::text, null::text, null::text, s.notification_id,
             (select n.opened_at from public.notifications n where n.id = s.notification_id)
      from pg_temp.notify_sim_log s
      where s.user_id = p_user and s.created_at > p_since;
  else
    return query
      select l.created_at, coalesce(l.notify_type, public.notify_type_for(l.category, l.kind)), coalesce(l.silent, false),
             l.group_key, l.first_word, l.wording_id, l.notification_id, n.opened_at
      from public.push_delivery_log l
      left join public.notifications n on n.id = l.notification_id and n.user_id = l.user_id
      where l.user_id = p_user and l.decision = 'sent' and l.created_at > p_since;
  end if;
end;
$$;
revoke all on function public.notify_recent_sent(uuid, timestamptz) from public, anon, authenticated;

-- A uuid from client-supplied context, or NULL when it is not one (context is never trusted to be well formed).
create or replace function public.notify_uuid(p_text text)
returns uuid language sql immutable set search_path = '' as
$$ select case when p_text ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then p_text::uuid end $$;

-- 3) Still true? (check 2) -> NULL when it is, otherwise the reason it is not ---------------------------------------------------------
create or replace function public.notify_still_true(p_user uuid, p_type text, p_ctx jsonb, p_now timestamptz)
returns text language plpgsql stable security definer set search_path = '' as
$$
declare
  v_liker uuid := public.notify_uuid(p_ctx ->> 'liker_id');
  v_match uuid := public.notify_uuid(coalesce(p_ctx ->> 'match_id', p_ctx ->> 'chat_id'));
  v_note uuid := public.notify_uuid(p_ctx ->> 'notification_id');
  v_seen timestamptz;
  v_liked_at timestamptz;
begin
  -- the member already saw this very notification in the app
  if v_note is not null and exists (select 1 from public.notifications n where n.id = v_note and n.user_id = p_user and n.opened_at is not null) then
    return 'already_seen';
  end if;

  if p_type = 'like' and v_liker is not null then
    select l.created_at into v_liked_at from public.likes l where l.liker_id = v_liker and l.liked_id = p_user;
    if v_liked_at is null then return 'like_withdrawn'; end if;
    select s.seen_at into v_seen from public.notify_liked_me_seen s where s.user_id = p_user;
    if v_seen is not null and v_seen >= v_liked_at then return 'already_seen'; end if;
    if exists (select 1 from public.matches m where (m.user1_id = p_user and m.user2_id = v_liker) or (m.user1_id = v_liker and m.user2_id = p_user)) then
      return 'already_matched';
    end if;
  elsif p_type in ('match', 'message', 'your_turn') and v_match is not null then
    if not exists (select 1 from public.matches m where m.id = v_match and p_user in (m.user1_id, m.user2_id)) then
      return 'match_ended';
    end if;
    if p_type = 'your_turn' and coalesce(p_ctx ->> 'reminder', '') = 'first_message'
       and exists (select 1 from public.matches m where m.id = v_match and m.first_message_at is not null) then
      return 'already_done';
    end if;
    if p_type = 'your_turn' and coalesce(p_ctx ->> 'reminder', '') = 'reply'
       and (select c.sender_id from public.chats c where c.match_id = v_match order by c.created_at desc limit 1) = p_user then
      return 'already_done';
    end if;
  elsif p_type = 'liked_me_reminder' then
    -- only REAL likes that are still unanswered and unseen for 24 h
    if not exists (
      select 1 from public.undecided_likers(p_user, p_now - (interval '24 hours' - interval '2 hours')) u
      where not exists (select 1 from public.notify_liked_me_seen s where s.user_id = p_user and s.seen_at >= u.liked_at)
    ) then
      return 'nothing_unseen';
    end if;
  end if;
  return null;
end;
$$;
revoke all on function public.notify_still_true(uuid, text, jsonb, timestamptz) from public, anon, authenticated;

-- 4) The decision (pure) ---------------------------------------------------------------------------------------------------------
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
  if v_budgeted and coalesce((v_layers ->> 'slots')::boolean, false) and exists (select 1 from public.notify_slots s where s.grp = v_grp and s.type = v_type)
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
$function$;
revoke all on function public.notify_gate_eval(uuid, text, text, text, jsonb, timestamptz) from public, anon, authenticated;

-- 5) push_eligibility: SAME signature and columns; live members are answered by the gatekeeper, everybody else exactly as before ---------
create or replace function public.push_eligibility(p_user_id uuid, p_category text, p_kind text, p_dedupe_key text DEFAULT NULL::text)
 RETURNS TABLE(allowed boolean, reason text, tier text, local_hour integer)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_status text; v_permission text; v_tz text; v_country text; v_last timestamptz; v_tier text; v_hour integer;
  v_cat text := lower(coalesce(nullif(p_category, ''), 'engagement'));
  v_gate text;
  g jsonb;
begin
  -- NOTIFICATIONS PLAN: a member the plan is live for is answered by the gatekeeper.
  if public.notify_enabled(p_user_id, 'gate') then
    g := public.notify_gate_eval(p_user_id, p_category, p_kind, p_dedupe_key);
    return query select (g ->> 'decision') in ('send', 'silent'), g ->> 'reason', g ->> 'tier',
                        nullif(g ->> 'local_hour', '')::integer;
    return;
  end if;

  -- ---- everything below is the previous body, unchanged ----
  select p.account_status, p.notification_permission, p.timezone, p.country_code
    into v_status, v_permission, v_tz, v_country
  from public.profiles p where p.id = p_user_id;
  if not found then
    return query select false, 'no_profile'::text, null::text, null::integer; return;
  end if;

  v_last := public.user_last_active_at(p_user_id);
  v_tier := case
    when v_last is null then 'dormant'
    when v_last > now() - interval '7 days' then 'active'
    when v_last > now() - interval '30 days' then 'lapsed'
    when v_last > now() - interval '60 days' then 'inactive'
    else 'dormant' end;

  begin
    v_hour := extract(hour from (now() at time zone public.user_timezone(v_tz, v_country)))::integer;
  exception when others then
    v_hour := extract(hour from (now() at time zone 'UTC'))::integer;
  end;

  if coalesce(v_status, 'active') <> 'active' then
    return query select false, 'account_not_active'::text, v_tier, v_hour; return; end if;
  if not exists (select 1 from public.push_tokens t where t.user_id = p_user_id) then
    return query select false, 'no_device'::text, v_tier, v_hour; return; end if;
  if v_permission = 'denied' then
    return query select false, 'notifications_off'::text, v_tier, v_hour; return; end if;
  -- NOTIFICATION PREFERENCES: the member switched this kind of notification off (Profile > Account > Notifications).
  -- Account essentials belong to no group and are never refused here.
  if not public.notification_group_enabled(p_user_id, public.notification_group_for(p_category, p_kind)) then
    return query select false, 'user_opted_out'::text, v_tier, v_hour; return; end if;
  if p_dedupe_key is not null and exists (
    select 1 from public.push_delivery_log l
    where l.user_id = p_user_id and l.dedupe_key = p_dedupe_key
      and l.decision = 'sent' and l.created_at > now() - interval '30 minutes') then
    return query select false, 'duplicate'::text, v_tier, v_hour; return; end if;

  -- A like or a profile view can wait for the morning (likes stay in the app, and the like reminder brings
  -- them up); matches and messages are never held.
  if v_cat = 'event' and lower(coalesce(p_kind, '')) in ('like', 'profile_view') and (v_hour >= 22 or v_hour < 8) then
    return query select false, 'quiet_hours'::text, v_tier, v_hour; return; end if;

  if v_cat in ('transactional', 'event', 'broadcast') then
    return query select true, v_cat, v_tier, v_hour; return; end if;

  -- Daily recommendations and Liked Me reminders: their sender already paces
  -- them (caps, spacing, holds); here they're only never at night.
  if v_cat in ('recommendation', 'like_reminder') then
    if v_hour >= 22 or v_hour < 8 then
      return query select false, 'quiet_hours'::text, v_tier, v_hour; return; end if;
    return query select true, v_cat, v_tier, v_hour; return;
  end if;

  if v_tier in ('inactive', 'dormant') then
    return query select false, 'inactive_no_engagement'::text, v_tier, v_hour; return; end if;
  if v_hour >= 22 or v_hour < 8 then
    return query select false, 'quiet_hours'::text, v_tier, v_hour; return; end if;

  select h.hold_reason into v_gate from public.marketing_push_hold(p_user_id, false) h;
  if v_gate is not null then
    return query select false, v_gate, v_tier, v_hour; return; end if;
  return query select true, ('engagement_' || v_tier)::text, v_tier, v_hour;
end;
$function$;

-- 6) The entry the edge function calls (evaluate + act + log) --------------------------------------------------------------------
-- p_legacy_*: what the old gate said for the same push, so the shadow log can compare. Returns the evaluation plus:
--   live (the plan is live for this member), logged (this call already wrote the decision to push_delivery_log),
--   discreet, wording keys are added by notify_pick_wording (part 4) when it exists.
create or replace function public.notify_gate(
  p_user uuid, p_category text, p_kind text, p_dedupe text DEFAULT NULL, p_ctx jsonb DEFAULT '{}'::jsonb,
  p_legacy_allowed boolean DEFAULT NULL, p_legacy_reason text DEFAULT NULL, p_now timestamptz DEFAULT NULL)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $function$
declare
  v_now timestamptz := coalesce(p_now, now());
  e jsonb;
  v_live boolean := public.notify_enabled(p_user, 'gate');
  v_decision text; v_type text; v_lock_ok boolean; v_per_day integer;
  v_tz text; v_local_date date; v_hold timestamptz; v_key text; v_n integer;
  v_discreet boolean;
begin
  e := public.notify_gate_eval(p_user, p_category, p_kind, p_dedupe, p_ctx, v_now);
  v_decision := e ->> 'decision';
  v_type := e ->> 'type';
  v_discreet := coalesce((select s.discreet from public.member_notify_settings s where s.user_id = p_user), false);

  if not v_live then
    -- SHADOW: record what the plan would do; change nothing.
    if public.notify_shadow_on(p_user) then
      insert into public.notify_shadow_log (user_id, grp, notify_type, category, kind, would_decision, would_reason,
                                            legacy_allowed, legacy_reason, local_hour)
      values (p_user, e ->> 'grp', v_type, lower(p_category), lower(p_kind), v_decision, e ->> 'reason',
              p_legacy_allowed, p_legacy_reason, nullif(e ->> 'local_hour', '')::integer);
    end if;
    return public.notify_apply_wording(p_user, p_kind, e, p_ctx, v_now, false)
           || jsonb_build_object('live', false, 'logged', false, 'discreet', v_discreet);
  end if;

  -- LIVE ------------------------------------------------------------------------------------------------------------------------------
  if v_decision in ('send', 'silent') then
    -- take the once-a-day lock (race-proof: the insert only succeeds below the allowance)
    select p.per_day into v_per_day from public.notify_plan p where p.grp = (e ->> 'grp') and p.type = v_type;
    if v_per_day is not null then
      select public.user_timezone(pr.timezone, pr.country_code) into v_tz from public.profiles pr where pr.id = p_user;
      begin v_local_date := (v_now at time zone v_tz)::date; exception when others then v_local_date := (v_now at time zone 'UTC')::date; end;
      insert into public.notify_daily_lock as l (user_id, type, local_date, n) values (p_user, v_type, v_local_date, 1)
      on conflict (user_id, type, local_date) do update set n = l.n + 1 where l.n < v_per_day
      returning true into v_lock_ok;
      if v_lock_ok is not true then
        e := e || jsonb_build_object('decision', 'drop', 'reason', 'already_today');
        v_decision := 'drop';
      end if;
    end if;
    if v_decision in ('send', 'silent') then
      update public.notify_candidates set status = 'done' where user_id = p_user and type = v_type and status = 'open';
      -- a flushed group counts the pending ones into the wording
      if coalesce((p_ctx ->> 'flush')::boolean, false) then
        e := e || jsonb_build_object('count', coalesce((p_ctx ->> 'n')::integer, 1));
      end if;
    end if;
  elsif v_decision = 'hold' then
    if coalesce(e ->> 'reason', '') = 'grouped' then
      v_hold := (e ->> 'hold_until')::timestamptz;
      -- every held item stays in the in-app inbox (the combined push only points at them)
      insert into public.notifications (user_id, type, title, message, category, kind, is_read, data)
      values (p_user, case when v_type = 'message' then 'message' else 'like' end,
              case when v_type = 'message' then coalesce(nullif(p_ctx ->> 'name', ''), 'New message') else 'Someone liked you' end,
              case when v_type = 'message' then coalesce(nullif(p_ctx ->> 'preview', ''), 'Sent you a message') else 'Open Liked Me to see who.' end,
              'event', lower(p_kind), false,
              jsonb_build_object('inboxOnly', 'true', 'chatId', p_ctx ->> 'chat_id', 'senderId', coalesce(p_ctx ->> 'sender_id', p_ctx ->> 'liker_id')));
      insert into public.notify_group_pending as g (user_id, group_key, type, n, first_at, due_at, ctx)
      values (p_user, e ->> 'group_key', v_type, 1, v_now, v_hold, coalesce(p_ctx, '{}'::jsonb))
      on conflict (user_id, group_key) do update
        set n = case when g.done_at is null then g.n + 1 else 1 end,
            first_at = case when g.done_at is null then g.first_at else v_now end,
            due_at = v_hold, ctx = coalesce(p_ctx, '{}'::jsonb), done_at = null;
    elsif (e ->> 'budgeted')::boolean then
      insert into public.notify_candidates as k (user_id, type, priority, created_at, valid_until, status)
      values (p_user, v_type, coalesce((e ->> 'priority')::integer, 99), v_now,
              v_now + make_interval(hours => coalesce((select nt.expiry_hours from public.notify_types nt where nt.type = v_type), 12)::int), 'open')
      on conflict (user_id, type) do update
        set valid_until = excluded.valid_until, status = 'open', created_at = case when k.status = 'open' then k.created_at else excluded.created_at end;
    end if;
  else
    update public.notify_candidates set status = 'done' where user_id = p_user and type = v_type and status = 'open';
  end if;

  -- log every decision that is not a send (the edge function logs sends/failures after FCM answers)
  if v_decision not in ('send', 'silent') then
    if v_decision <> 'hold' or not exists (
         select 1 from public.push_delivery_log l
         where l.user_id = p_user and l.notify_type = v_type and l.gate_decision = 'held' and l.reason = e ->> 'reason'
           and l.created_at > v_now - interval '6 hours') then
      insert into public.push_delivery_log (user_id, category, kind, tier, dedupe_key, decision, reason, notify_type, gate_decision, grp, group_key, created_at)
      values (p_user, lower(p_category), lower(p_kind), e ->> 'tier', p_dedupe, 'suppressed', e ->> 'reason', v_type,
              case v_decision when 'hold' then 'held' when 'inbox' then 'inbox' else 'dropped' end,
              e ->> 'grp', e ->> 'group_key', v_now);
    end if;
  end if;

  return public.notify_apply_wording(p_user, p_kind, e, p_ctx, v_now, true)
         || jsonb_build_object('live', true, 'logged', v_decision not in ('send', 'silent'), 'discreet', v_discreet);
end;
$function$;
revoke all on function public.notify_gate(uuid, text, text, text, jsonb, boolean, text, timestamptz) from public, anon, authenticated;

-- 7) Grouped pushes: when the 10-minute window closes ONE combined push goes out, through the same gate -----------------------------------
create or replace function public.notify_flush_grouped(p_limit integer DEFAULT 200)
returns integer language plpgsql security definer set search_path = '' as
$$
declare
  r record;
  v_sent integer := 0;
begin
  if not public.try_acquire_worker_lock('notify-flush-grouped', 50) then return 0; end if;
  for r in
    select g.user_id, g.group_key, g.type, g.n, g.ctx
    from public.notify_group_pending g
    where g.done_at is null and g.due_at <= now()
    order by g.due_at
    limit p_limit
    for update skip locked
  loop
    begin
      -- Pending rows are never discarded: a member who is not live right now simply keeps theirs for later (they are also in the inbox).
      continue when not public.notify_enabled(r.user_id, 'gate');
      perform net.http_post(
        url := 'https://tgjsyyihabsovironesw.supabase.co/functions/v1/send-push-notification',
        headers := jsonb_build_object(
          'Content-Type', 'application/json',
          'x-cron-secret', (select value from public.internal_secrets where key = 'worker_cron_secret'),
          'Authorization', 'Bearer ' || (select value from public.internal_secrets where key = 'notification_cron_anon_key')),
        body := jsonb_build_object(
          'title', case r.type when 'message' then 'New messages' else 'New likes' end,
          'body', case r.type when 'message' then r.n || ' new messages' else r.n || ' people just liked you' end,
          'userId', r.user_id,
          'type', case r.type when 'message' then 'message' else 'like' end,
          'category', 'event',
          'kind', r.type,
          'vars', r.ctx || jsonb_build_object('flush', true, 'n', r.n, 'count', r.n),
          'data', case r.type
                    when 'message' then jsonb_build_object('chatId', r.ctx ->> 'chat_id', 'senderId', r.ctx ->> 'sender_id')
                    else jsonb_build_object('action', 'open_liked_me') end));
      -- done only AFTER the push is queued (same transaction: if the call above fails, the row stays pending)
      update public.notify_group_pending set done_at = now() where user_id = r.user_id and group_key = r.group_key;
      v_sent := v_sent + 1;
    exception when others then
      raise warning 'notify_flush_grouped: kept % pending (%)', r.group_key, sqlerrm;
    end;
  end loop;
  perform public.release_worker_lock('notify-flush-grouped');
  return v_sent;
end;
$$;
revoke all on function public.notify_flush_grouped(integer) from public, anon, authenticated;

do $$
begin
  if exists (select 1 from cron.job where jobname = 'notify-flush-grouped') then
    perform cron.unschedule('notify-flush-grouped');
  end if;
  perform cron.schedule('notify-flush-grouped', '* * * * *', 'select public.notify_flush_grouped();');
end $$;

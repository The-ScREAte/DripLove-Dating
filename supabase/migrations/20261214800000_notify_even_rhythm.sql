-- NOTIFICATIONS PLAN, part 11: A MORE ACTIVE, MORE EVEN DAILY RHYTHM. Idempotent.
--  * Daily drop ("Recommended") 2 a day (13:00 and 19:00 windows) and interest pick 2-3 a day (11:00, 15:00, 17:00 windows) for New / Active;
--    Less active 2 + 2. The pushes now land about every two hours between 09:20 and 19:30 instead of in clumps.
--  * Budgets up: New / Active 7 a day and 45 a week, Less active 4 a day and 26 a week, hard weekly cap 49. Away / Long gone / Gone unchanged.
--  * Spacing between two budgeted pushes is now 90 minutes (was 2 h, which the fixed job minutes could not fit); Away (72 h) and Long gone (14 d) keep theirs.
--  * Daily drop follows its two fixed slots (the "usual hour" override is gone: with two a day it only made them collide).
--  * The two senders that feed these types now scale: the interest-pick job looked at 400 members per run (so only the first 400 would ever
--    have got one); both jobs now only look at members whose local time is inside the type's slot window.
--  * More wording versions for both types so a 7-day no-repeat rule still has something new to say.
-- ROLLBACK: re-apply 20261214700000 (gate), restore budgets / plan / slots from 20261214100000, the two senders from 20261214140000 + 20261214600000,
--   set notify.hard_week_cap back to 30 and delete the wording ids 'drop.*' / 'interest.*' added below.

-- 1) budgets, caps, spacing ----------------------------------------------------------------------------------------------------------
update public.deck_config
   set value = value || jsonb_build_object('hard_week_cap', 49, 'min_gap_minutes', 90)
 where key = 'notify';

update public.notify_group_budget set per_day = 7, per_week = 45 where grp in ('new', 'active');
update public.notify_group_budget set per_day = 4, per_week = 26 where grp = 'less_active';

update public.notify_plan set per_day = 2 where type = 'daily_drop' and grp in ('new', 'active', 'less_active');
update public.notify_plan set per_day = 3 where type = 'interest_pick' and grp in ('new', 'active');
update public.notify_plan set per_day = 2 where type = 'interest_pick' and grp = 'less_active';

-- 2) slots: a push about every two hours -----------------------------------------------------------------------------------------------
delete from public.notify_slots where type in ('daily_drop', 'interest_pick') and grp in ('new', 'active', 'less_active');
insert into public.notify_slots (grp, type, slot_time, window_minutes)
select g.grp, 'daily_drop', t.slot_time, t.win
  from (values ('new'), ('active'), ('less_active')) g(grp)
  cross join (values (time '13:00', 60), (time '19:00', 90)) t(slot_time, win);
insert into public.notify_slots (grp, type, slot_time, window_minutes)
select g.grp, 'interest_pick', t.slot_time, 75
  from (values ('new'), ('active')) g(grp)
  cross join (values (time '11:00'), (time '15:00'), (time '17:00')) t(slot_time);
insert into public.notify_slots (grp, type, slot_time, window_minutes)
values ('less_active', 'interest_pick', '11:00', 75), ('less_active', 'interest_pick', '15:00', 75);
update public.notify_slots set slot_time = '09:00', window_minutes = 75 where grp = 'less_active' and type = 'liked_me_reminder';

-- 3) more wording ----------------------------------------------------------------------------------------------------------------------
insert into public.notify_wording (id, type, cond, rank, title, body) values
  ('drop.pick_ready',    'daily_drop', 'has_pick', 40, 'Your Drip Pick is ready', 'Picked for you, and you for them. See who.'),
  ('drop.pick_mutual',   'daily_drop', 'has_pick', 45, 'A pick that picked you back', 'Take a look at today''s Drip Pick.'),
  ('drop.any_new_faces', 'daily_drop', 'any', 70, 'New faces in your Circle', 'See who is on your list today.'),
  ('drop.any_fresh',     'daily_drop', 'any', 72, 'Fresh picks for you', 'We lined up people who fit what you like.'),
  ('drop.any_in',        'daily_drop', 'any', 74, 'Today''s picks are in', 'Take a minute to see who made your list.'),
  ('drop.any_mind',      'daily_drop', 'any', 76, 'Picked with you in mind', 'See the people who fit you best today.'),
  ('drop.any_worth',     'daily_drop', 'any', 78, 'Worth a look today', 'Your list is ready whenever you are.'),
  ('drop.any_who',       'daily_drop', 'any', 80, 'Who is new today?', 'Your Circle just refreshed. Take a look.'),
  ('drop.evening_list',  'daily_drop', 'evening', 35, 'Tonight''s picks', 'Your list is fresh. See who fits you tonight.'),
  ('drop.evening_more',  'daily_drop', 'evening&second_of_day', 32, 'One more look tonight?', 'Your Circle has more people to meet.'),
  ('interest.meet',      'interest_pick', 'any&has_person', 60, 'Meet {name}', '{age}, also into {interest}. Say hello.'),
  ('interest.click',     'interest_pick', 'any&has_person', 62, 'You and {name} both like {interest}', 'See if you click. {age}.'),
  ('interest.good',      'interest_pick', 'any&has_person', 64, 'A good fit on {interest}', 'Meet {name}, {age}. Take a look.'),
  ('interest.someone',   'interest_pick', 'any&has_person', 66, 'Someone new loves {interest}', '{name}, {age}. Take a look.'),
  ('interest.your_pick', 'interest_pick', 'any&has_person', 68, 'Your {interest} pick', '{name}, {age}, is into it too.'),
  ('interest.no_shared', 'interest_pick', 'any', 80, 'Meet {name}', 'A new face picked for you. Take a look.'),
  ('interest.might',     'interest_pick', 'any', 82, 'Have you met {name}?', 'See if you two click.'),
  ('interest.worth',     'interest_pick', 'any', 84, 'Someone worth meeting', '{name} might be your type. Take a look.')
on conflict (id) do update set type = excluded.type, cond = excluded.cond, rank = excluded.rank, title = excluded.title,
  body = excluded.body, active = true;


-- 0) the gatekeeper: Daily drop follows its fixed slots, spacing in minutes ---------------------------------------------------------------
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
               and v_ltime >= s.slot_time
               and v_ltime <  s.slot_time
                              + make_interval(mins => s.window_minutes)),
           (select min(((v_day + s.slot_time)::timestamp
                       at time zone v_tz))
              from public.notify_slots s where s.grp = v_grp and s.type = v_type
                and s.slot_time > v_ltime)
      into v_slot_ok, v_next_slot;
    if not v_slot_ok then
      if v_next_slot is null then
        select (((v_day + 1) + min(s.slot_time))::timestamp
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

    v_gap := case when coalesce(bd.min_gap_hours, 2) > 2 then bd.min_gap_hours * 60 else public.notify_cfg('min_gap_minutes', 90)::int end;   -- minutes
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
                      and (v_ltime >= s.slot_time or (s.slot_time + make_interval(mins => s.window_minutes))::time <= v_ltime + make_interval(mins => v_gap)))
        and (case y.ytype when 'liked_me_reminder' then public.notify_still_true(p_user, 'liked_me_reminder', '{}'::jsonb, v_now) is null
                          when 'your_turn' then public.notify_your_turn_pending(p_user, v_now)
                          else true end)) then
      return v_base || jsonb_build_object('decision', 'hold', 'reason', 'higher_priority_due',
                                          'hold_until', v_now + make_interval(mins => public.notify_cfg('candidate_wait_minutes', 10)::int));
    end if;

    if v_last_b is not null and v_last_b > v_now - make_interval(mins => v_gap) then
      return v_base || jsonb_build_object('decision', 'hold', 'reason', 'spacing',
                                          'hold_until', v_last_b + make_interval(mins => v_gap));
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

-- 4) Daily drop sender: twice a day for live members, only inside the drop's slot windows ----------------------------------------------
create or replace function public.send_recommendation_notifications(p_row_key text DEFAULT 'recommended'::text)
 returns void
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  rec record;
  v_picks public.recommendation_picks;
  v_excluded uuid[];
  v_open_in uuid[];
  v_stretch_ok boolean;
  v_candidate_id uuid;
  v_candidate record;
  v_kind text;
  v_count integer;
  v_trait text;
  v_age integer;
  v_title text;
  v_body text;
  v_data jsonb;
  v_name text;
  v_last_hour boolean;
  v_hold text;
  v_today date;
  v_first_hour integer;
  v_end_hour integer;
  v_min_gap interval := interval '3 hours';
  v_has_pick boolean; v_pick_done boolean; v_vname text; v_vint text;
  v_live boolean; v_second boolean; v_dedupe text;
begin
  if p_row_key not in ('recommended', 'similar') then
    raise exception 'send_recommendation_notifications: unsupported row key %', p_row_key;
  end if;
  v_first_hour := case p_row_key when 'recommended' then 11 else 18 end;
  v_end_hour := case p_row_key when 'recommended' then 14 else 20 end;

  for rec in
    select p.id, p.first_name, p.interests, p.languages, p.pets, p.relationship_intent,
           p.last_recommendation_sent_date, p.last_similar_sent_date, p.last_recommendation_sent_at,
           p.last_recommended_profile_id, z.tz, z.local_hour, z.local_now
    from public.profiles p
    cross join lateral (
      select public.user_timezone(p.timezone, p.country_code) as tz,
             extract(hour from (now() at time zone public.user_timezone(p.timezone, p.country_code)))::integer as local_hour,
             now() at time zone public.user_timezone(p.timezone, p.country_code) as local_now
    ) z
    where p.account_status = 'active'
      and p.is_admin is not true
      and coalesce(p.notification_permission, '') <> 'denied'
      and exists (select 1 from public.push_tokens pt where pt.user_id = p.id)
      -- live members: only 'recommended' (the 'similar' row is replaced by the interest pick), and only while their local time is inside one of
      -- the Daily drop windows; everyone else keeps the old behaviour
      and (case when public.notify_enabled(p.id, 'gate') then
                  p_row_key = 'recommended'
                  and exists (select 1 from public.notify_member_groups g
                              join public.notify_slots s on s.grp = g.grp and s.type = 'daily_drop'
                              where g.user_id = p.id
                                and z.local_now::time >= s.slot_time
                                and z.local_now::time < s.slot_time + make_interval(mins => s.window_minutes))
                else z.local_hour between v_first_hour + mod(abs(hashtext(p.id::text || ((now() at time zone z.tz)::date)::text)), 2)
                                      and v_end_hour end)
      -- live members are limited by the gatekeeper (2 a day); the old once-a-day marker applies to everyone else
      and (public.notify_enabled(p.id, 'gate')
           or case p_row_key
                when 'recommended' then p.last_recommendation_sent_date is distinct from (now() at time zone z.tz)::date
                else p.last_similar_sent_date is distinct from (now() at time zone z.tz)::date
              end)
      and (public.notify_enabled(p.id, 'gate') or p.last_recommendation_sent_at is null
           or p.last_recommendation_sent_at < now() - v_min_gap
           or z.local_hour >= v_end_hour)
    order by p.last_recommendation_sent_at nulls first
    limit 20000
  loop
    begin
      v_today := (now() at time zone rec.tz)::date;
      v_last_hour := rec.local_hour >= v_end_hour;
      v_live := public.notify_enabled(rec.id, 'gate');
      continue when p_row_key = 'similar' and v_live;

      -- legacy members: in the app, a recent push or a daily push due within the hour -> try next hour
      if v_live then
        null;   -- the gatekeeper decides below (in the app, recent pushes, spacing, caps)
      elsif not v_last_hour then
        select h.hold_reason into v_hold from public.marketing_push_hold(rec.id, false, false, true) h;
        continue when v_hold is not null;
        continue when exists (
          select 1 from public.push_delivery_log l
          where l.user_id = rec.id and l.decision = 'sent' and l.created_at > now() - interval '90 minutes');
        continue when exists (
          select 1 from public.broadcast_recipients r
          where r.user_id = rec.id and r.status in ('pending', 'processing')
            and r.next_attempt_at between now() - interval '5 minutes' and now() + interval '60 minutes');
      else
        continue when exists (
          select 1 from public.push_delivery_log l
          where l.user_id = rec.id and l.decision = 'sent' and l.created_at > now() - interval '30 minutes');
      end if;

      -- the second drop of the day is a different person from the first
      v_second := v_live and exists (
        select 1 from public.notify_recent_sent(rec.id, (v_today::timestamp at time zone rec.tz)) r where r.ntype = 'daily_drop');

      v_picks := public.ensure_recommendation_picks(rec.id);
      v_excluded := public.recommendation_excluded_ids(rec.id);
      v_count := (
        select count(*) from unnest(coalesce(v_picks.profile_ids, '{}'::uuid[])) x
        join public.profiles cp on cp.id = x
        where not (x = any(v_excluded)) and cp.account_status = 'active');
      v_open_in := array(
        select x from unnest(coalesce(v_picks.in_range_ids, '{}'::uuid[])) with ordinality u(x, o)
        join public.profiles cp on cp.id = u.x
        where not (x = any(v_excluded)) and cp.account_status = 'active' and cp.is_archived is not true
        order by o);
      v_stretch_ok := v_picks.out_of_range_id is not null
        and not (v_picks.out_of_range_id = any(v_excluded))
        and exists (select 1 from public.profiles cp where cp.id = v_picks.out_of_range_id
                    and cp.account_status = 'active' and cp.is_archived is not true);

      v_candidate_id := null;
      v_kind := null;
      if p_row_key = 'recommended' then
        if v_second then
          -- someone the first drop did not feature
          select x into v_candidate_id from unnest(v_open_in) x
          where x is distinct from v_picks.midday_profile_id and x is distinct from v_picks.evening_profile_id limit 1;
          if v_candidate_id is null and v_stretch_ok and v_picks.out_of_range_id is distinct from v_picks.midday_profile_id then
            v_candidate_id := v_picks.out_of_range_id;
          end if;
          v_kind := 'daily';
          -- nobody different to show: say nothing rather than repeat the morning
          continue when v_candidate_id is null;
        elsif cardinality(v_open_in) > 0 then
          v_candidate_id := v_open_in[1]; v_kind := 'daily';
        elsif v_stretch_ok then
          v_candidate_id := v_picks.out_of_range_id; v_kind := 'daily';
        end if;
      else
        if v_stretch_ok and v_picks.out_of_range_id is distinct from v_picks.midday_profile_id then
          v_candidate_id := v_picks.out_of_range_id; v_kind := 'stretch';
        else
          select x into v_candidate_id from unnest(v_open_in) x
          where x is distinct from v_picks.midday_profile_id limit 1;
          v_candidate_id := coalesce(v_candidate_id, v_open_in[1]);
          if v_candidate_id is not null then v_kind := 'reminder'; end if;
        end if;
      end if;

      v_name := public.push_name(rec.first_name);
      if v_candidate_id is not null then
        select first_name, date_of_birth, city, interests, languages, pets, relationship_intent
        into v_candidate from public.profiles where id = v_candidate_id;
        if nullif(trim(coalesce(v_candidate.first_name, '')), '') is null then
          v_candidate_id := null;
        end if;
      end if;

      if v_candidate_id is not null then
        v_trait := public.pick_shared_trait(
          rec.interests, rec.languages, rec.pets, rec.relationship_intent,
          v_candidate.interests, v_candidate.languages, v_candidate.pets, v_candidate.relationship_intent);
        v_age := case when v_candidate.date_of_birth is not null
          then extract(year from age(v_candidate.date_of_birth))::int end;
        select c.title, c.body into v_title, v_body
        from public.recommendation_push_copy(
          v_kind,
          abs(hashtext(rec.id::text || v_today::text || p_row_key)),
          v_name,
          public.build_profile_push_body(v_candidate.first_name, v_age, v_candidate.city, null),
          v_count) c;
        v_data := jsonb_build_object(
          'action', 'open_circle_profile',
          'profileId', v_candidate_id,
          'senderId', v_candidate_id,
          'picksDate', v_today::text,
          'pickKind', case when v_candidate_id = v_picks.out_of_range_id then 'out_of_range' else 'in_range' end);
      elsif p_row_key = 'similar' then
        v_title := coalesce(v_name || ', people', 'People') || ' you might click with';
        v_body := 'Take a look and see who catches your eye.';
        v_data := jsonb_build_object('action', 'open_discover');
      else
        v_title := coalesce(v_name || ', new', 'New') || ' people to meet';
        v_body := 'See who''s on DripLove today.';
        v_data := jsonb_build_object('action', 'open_discover');
      end if;

      -- Daily drop through the gatekeeper.  A Drip Pick the member already acted on today skips the push.
      v_vname := null; v_vint := null;
      if v_candidate_id is not null then
        select public.push_name(cp.first_name), public.notify_shared_interest(rec.interests, cp.interests) into v_vname, v_vint
          from public.profiles cp where cp.id = v_candidate_id;
      end if;
      v_dedupe := p_row_key || ':' || v_today::text || case when v_second then ':2' else '' end;
      if v_live then
        select exists (select 1 from public.drip_picks dp where rec.id in (dp.member_a, dp.member_b) and dp.pick_date = v_today and dp.outcome = 'open'),
               exists (select 1 from public.drip_picks dp where rec.id in (dp.member_a, dp.member_b) and dp.pick_date = v_today and dp.outcome <> 'open')
          into v_has_pick, v_pick_done;
        -- the Drip Pick is the first drop's story; the second one is about the list
        if v_second then v_has_pick := false; end if;
        continue when v_pick_done and not v_second;
        continue when not public.notify_can_send(rec.id, 'recommendation', 'recommended', v_dedupe,
          jsonb_build_object('has_pick', v_has_pick, 'n', v_count, 'name', v_vname, 'interest', v_vint));
      end if;

      perform net.http_post(
        url := 'https://tgjsyyihabsovironesw.supabase.co/functions/v1/send-push-notification',
        headers := jsonb_build_object(
          'Content-Type', 'application/json',
          'x-cron-secret', (select value from public.internal_secrets where key = 'worker_cron_secret'),
          'Authorization', 'Bearer ' || (select value from public.internal_secrets where key = 'notification_cron_anon_key')
        ),
        body := jsonb_build_object(
          'title', v_title,
          'body', v_body,
          'userId', rec.id,
          'type', 'system',
          'category', 'recommendation',
          'kind', p_row_key,
          'dedupeKey', v_dedupe,
          'vars', jsonb_build_object('has_pick', coalesce(v_has_pick, false), 'n', v_count, 'name', v_vname, 'interest', v_vint),
          'data', v_data
        )
      );

      if v_picks.user_id is not null then
        if v_second then
          update public.recommendation_picks set evening_profile_id = v_candidate_id
          where user_id = v_picks.user_id and pick_date = v_picks.pick_date;
        elsif p_row_key = 'recommended' then
          update public.recommendation_picks set midday_profile_id = v_candidate_id
          where user_id = v_picks.user_id and pick_date = v_picks.pick_date;
        else
          update public.recommendation_picks set evening_profile_id = v_candidate_id
          where user_id = v_picks.user_id and pick_date = v_picks.pick_date;
        end if;
      end if;

      if p_row_key = 'recommended' then
        update public.profiles
        set last_recommendation_sent_date = v_today,
            last_recommendation_sent_at = now(),
            last_recommended_profile_id = coalesce(v_candidate_id, last_recommended_profile_id)
        where id = rec.id;
      else
        update public.profiles
        set last_similar_sent_date = v_today,
            last_recommendation_sent_at = now(),
            last_recommended_profile_id = coalesce(v_candidate_id, last_recommended_profile_id)
        where id = rec.id;
      end if;
    exception when others then
      raise warning 'send_recommendation_notifications(%): skipping user % after error: %', p_row_key, rec.id, sqlerrm;
    end;
  end loop;
end;
$function$;

-- 5) Interest-pick sender: every live member inside an interest-pick window (was: 400 per run for everyone; the old rules keep 400) ------------------------------------------------
create or replace function public.send_smart_suggestions(p_limit integer DEFAULT 4000, p_only_users uuid[] DEFAULT NULL::uuid[], p_dry_run boolean DEFAULT false, p_now timestamp with time zone DEFAULT NULL::timestamp with time zone)
 returns integer
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  rec record;
  v_picks public.recommendation_picks;
  v_excluded uuid[];
  v_featured uuid[];
  v_candidate_id uuid;
  c record;
  v_both text;
  v_tease text;
  v_age integer;
  v_premium boolean;
  v_title text;
  v_body text;
  v_id uuid;
  v_sent integer := 0;
  v_legacy integer := 0;   -- members still on the old rules: the old per-run limit of 400 stays
begin
  if not p_dry_run and not public.try_acquire_worker_lock('smart-suggestions', 300) then
    return 0;
  end if;

  for rec in
    select p.id, p.first_name, p.gender, p.preference, p.country_code, p.min_age, p.max_age,
           p.interests, p.languages, p.pets, p.relationship_intent, z.tz, z.local_now
    from public.profiles p
    cross join lateral (
      select public.user_timezone(p.timezone, p.country_code) as tz,
             coalesce(p_now, now()) at time zone public.user_timezone(p.timezone, p.country_code) as local_now
    ) z
    where p.account_status = 'active'
      and p.is_admin is not true
      and p.smart_suggestions_enabled
      and coalesce(p.notification_permission, '') <> 'denied'
      and (p_only_users is null or p.id = any(p_only_users))
      and exists (select 1 from public.push_tokens pt where pt.user_id = p.id)
      -- live members: only while their local time is inside one of their group's interest-pick windows (the gatekeeper owns the rhythm);
      -- everyone else: the old 9-20 h rule
      and (case when public.notify_enabled(p.id, 'gate') then
                  exists (select 1 from public.notify_member_groups g
                          join public.notify_slots s on s.grp = g.grp and s.type = 'interest_pick'
                          where g.user_id = p.id
                            and z.local_now::time >= s.slot_time
                            and z.local_now::time < s.slot_time + make_interval(mins => s.window_minutes))
                else extract(hour from z.local_now) between 9 and 20 end)
      -- nothing from us in the last 3 hours (any push counts)
      and (public.notify_enabled(p.id, 'gate') or not exists (select 1 from public.push_delivery_log l
                      where l.user_id = p.id and l.decision = 'sent' and l.created_at > now() - interval '3 hours'))
      -- not in the app right now
      and (public.notify_enabled(p.id, 'gate') or coalesce(public.user_last_active_at(p.id) < now() - interval '30 minutes', true))
      -- at most 4 a day, 3 hours apart
      and (public.notify_enabled(p.id, 'gate') or ((select count(*) from public.smart_suggestions s
           where s.user_id = p.id and s.created_at >= (z.local_now::date::timestamp at time zone z.tz)) < 4
      and not exists (select 1 from public.smart_suggestions s
                      where s.user_id = p.id and s.created_at > now() - interval '3 hours')))
      -- live members: already at the day's interest-pick allowance
      and (not public.notify_enabled(p.id, 'gate') or (select count(*) from public.smart_suggestions s
           where s.user_id = p.id and s.created_at >= (z.local_now::date::timestamp at time zone z.tz)) < 3)
      -- a daily push is due within the hour: that one goes first
      and (public.notify_enabled(p.id, 'gate') or not exists (select 1 from public.broadcast_recipients r
                      where r.user_id = p.id and r.status in ('pending', 'processing')
                        and r.next_attempt_at between now() - interval '5 minutes' and now() + interval '60 minutes'))
    order by (select max(l.created_at) from public.push_delivery_log l where l.user_id = p.id and l.decision = 'sent') nulls first
    limit greatest(1, p_limit)
  loop
    begin
      if not public.notify_enabled(rec.id, 'gate') then
        v_legacy := v_legacy + 1;
        continue when v_legacy > 400;
      end if;
      v_excluded := public.recommendation_excluded_ids(rec.id);
      -- people already put in front of them today (daily picks pushes and earlier suggestions)
      select coalesce(array_agg(s.profile_id), '{}') into v_featured
      from public.smart_suggestions s
      where s.user_id = rec.id and s.created_at > now() - interval '7 days';

      -- 1) today's picks they haven't seen featured yet
      v_picks := public.ensure_recommendation_picks(rec.id);
      select x into v_candidate_id
      from unnest(coalesce(v_picks.in_range_ids, '{}'::uuid[]) || array_remove(array[v_picks.out_of_range_id], null)) with ordinality u(x, o)
      join public.profiles cp on cp.id = u.x
      where not (u.x = any(v_excluded))
        and not (u.x = any(v_featured))
        and u.x is distinct from v_picks.midday_profile_id
        and u.x is distinct from v_picks.evening_profile_id
        and cp.account_status = 'active' and cp.is_archived is not true
        and nullif(btrim(coalesce(cp.first_name, '')), '') is not null
      order by cardinality(array(select unnest(coalesce(cp.interests, '{}')) intersect select unnest(coalesce(rec.interests, '{}')))) desc, o
      limit 1;

      -- 2) otherwise someone fresh who fits: their country, the genders they want (and who want them back),
      --    their age range, a real photo; shared interests first, then the most recently active
      if v_candidate_id is null then
        select cp.id into v_candidate_id
        from public.profiles cp
        where cp.account_status = 'active' and cp.is_archived is not true and cp.is_admin is not true
          and cp.id <> rec.id
          and upper(cp.country_code) = upper(rec.country_code)
          and (lower(coalesce(rec.preference, 'everyone')) in ('everyone', 'both', '') or lower(cp.gender) = lower(rec.preference))
          and (lower(coalesce(cp.preference, 'everyone')) in ('everyone', 'both', '') or lower(cp.preference) = lower(coalesce(rec.gender, '')))
          and (cp.date_of_birth is null
               or extract(year from age(cp.date_of_birth))::int between coalesce(nullif(rec.min_age, 0), 18) and coalesce(nullif(rec.max_age, 0), 99))
          and nullif(btrim(coalesce(cp.first_name, '')), '') is not null
          and not (cp.id = any(v_excluded))
          and not (cp.id = any(v_featured))
          and exists (select 1 from public.user_images ui where ui.user_id = cp.id and ui.is_approved and ui.image_order <> -1)
        order by cardinality(array(select unnest(coalesce(cp.interests, '{}')) intersect select unnest(coalesce(rec.interests, '{}')))) desc,
                 coalesce(cp.last_login_at, cp.created_at) desc nulls last
        limit 1;
      end if;

      continue when v_candidate_id is null;  -- nobody real to suggest: say nothing rather than send fluff

      select first_name, date_of_birth, city, interests, languages, pets, relationship_intent into c
      from public.profiles where id = v_candidate_id;
      select t.both_phrase, t.tease into v_both, v_tease
      from public.smart_shared_trait(rec.interests, rec.languages, rec.pets, rec.relationship_intent,
                                     c.interests, c.languages, c.pets, c.relationship_intent) t;
      v_age := case when c.date_of_birth is not null then extract(year from age(c.date_of_birth))::int end;
      v_premium := public.user_is_premium_now(rec.id);

      select t.title, t.body into v_title, v_body
      from public.smart_suggestion_copy(v_premium,
                                        abs(hashtext(rec.id::text || rec.local_now::date::text))
                                        + (select count(*)::int from public.smart_suggestions s
                                           where s.user_id = rec.id and s.created_at >= (rec.local_now::date::timestamp at time zone rec.tz)),
                                        nullif(btrim(rec.first_name), ''), c.first_name, v_age, c.city, v_both, v_tease) t;

      -- the interest pick goes through the gatekeeper (live members only; others unchanged)
      continue when not public.notify_can_send(rec.id, 'recommendation', 'smart_suggestion', null,
        jsonb_build_object('name', public.push_name(c.first_name), 'age', v_age, 'interest', public.notify_shared_interest(rec.interests, c.interests),
                           'second_of_day', exists (select 1 from public.smart_suggestions s2 where s2.user_id = rec.id and s2.created_at >= (rec.local_now::date::timestamp at time zone rec.tz))),
        p_now);

      if p_dry_run then
        v_sent := v_sent + 1;
        raise notice 'smart suggestion -> % [%]: % / %', rec.id, case when v_premium then 'premium' else 'free' end, v_title, v_body;
        continue;
      end if;

      insert into public.smart_suggestions (user_id, profile_id, reason, tease, sent_premium)
      values (rec.id, v_candidate_id, v_both, v_tease, v_premium)
      returning id into v_id;

      perform net.http_post(
        url := 'https://tgjsyyihabsovironesw.supabase.co/functions/v1/send-push-notification',
        headers := jsonb_build_object(
          'Content-Type', 'application/json',
          'x-cron-secret', (select value from public.internal_secrets where key = 'worker_cron_secret'),
          'Authorization', 'Bearer ' || (select value from public.internal_secrets where key = 'notification_cron_anon_key')
        ),
        body := jsonb_build_object(
          'title', v_title,
          'body', v_body,
          'userId', rec.id,
          'type', 'system',
          'category', 'recommendation',
          'kind', 'smart_suggestion',
          'dedupeKey', 'smart:' || v_id::text,
          'vars', jsonb_build_object('name', public.push_name(c.first_name), 'age', v_age, 'interest', public.notify_shared_interest(rec.interests, c.interests)),
          'data', case when v_premium
                    then jsonb_build_object('action', 'open_circle_profile', 'profileId', v_candidate_id, 'suggestionId', v_id)
                    else jsonb_build_object('action', 'open_suggestion', 'suggestionId', v_id) end
        )
      );
      v_sent := v_sent + 1;
    exception when others then
      raise warning 'send_smart_suggestions: skipping user % after error: %', rec.id, sqlerrm;
    end;
  end loop;
  if not p_dry_run then
    update public.background_worker_locks set locked_until = now() - interval '1 second' where name = 'smart-suggestions';  -- done: release
  end if;
  return v_sent;
end;
$function$;
revoke all on function public.notify_gate_eval(uuid, text, text, text, jsonb, timestamptz) from public, anon, authenticated;

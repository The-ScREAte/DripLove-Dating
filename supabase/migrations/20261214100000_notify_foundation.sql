-- NOTIFICATIONS PLAN, part 1 of 8: FOUNDATION (switches, tables, member groups, plan numbers).
--
-- README
--  * Everything in the notifications plan is behind ONE switch kept in the existing key-value table public.deck_config:
--      key 'notify_rollout' = {mode, ab_pct, layers{...}}   (same shape as the matching 'rollout' switch)
--      key 'notify'         = every number of the plan (caps, windows, gaps) so it can be tuned without a release
--    mode 'shadow' (DEFAULT, written here) : nothing is live for anybody. The gatekeeper only EVALUATES each push the old
--                                            senders attempt and writes what it WOULD have done to notify_shadow_log. Behaviour
--                                            of every sender stays exactly as it is today.
--    mode 'test'   : live only for the test accounts (deck_config 'rollout'.test_emails); everybody else stays in shadow.
--    mode 'ab'     : test accounts + ab_pct % of members (stable hash) are live; the rest stay in shadow (the "old" half).
--    mode 'all'    : everybody live.
--    mode 'off'    : no logging, nothing live.
--    public.notify_enabled(uid, layer) is TRUE only when that layer is live for that member; with it FALSE every old code path
--    runs untouched. Layers: logging gate groups slots grouping wording email invite offers.
--  * Member groups (New / Active / Less active / Away / Long gone / Gone) live in notify_member_groups, recalculated hourly
--    (cron 'notify-recalc-groups'), New first. notify_group_of() holds the boundaries in one place.
--  * notify_types / notify_plan / notify_group_budget / notify_slots hold the spec's tables (who gets what, how many, when).
--  * notify_open_log remembers the hours a member opens the app (for "Daily drop moves to the hour they usually open").
--  * notify_liked_me_seen + mark_liked_me_seen() remember when the member last looked at Liked Me: the plan sends a Liked Me
--    reminder only for REAL likes that are unseen for 24 h. (The client calls mark_liked_me_seen() when Liked Me opens.)
--  * Decisions are logged in public.push_delivery_log (live members) or public.notify_shadow_log (shadow); new columns on
--    push_delivery_log are ADDITIVE and old rows/readers are unaffected (decision still sent / suppressed / failed).
--  * Idempotent: running this file twice changes nothing.
--
-- WHAT SHADOW MODE (the default) WRITES, for everybody: notify_shadow_log (one row per push attempt), notify_open_log (one row per member per
--   hour of app use), notify_member_groups (hourly, changed rows only), and the extra columns on push_delivery_log rows. It sends, holds,
--   drops and changes nothing. Seven NEW cron jobs: notify-recalc-groups, notify-flush-grouped, invite-process, send-your-turn-reminders,
--   send-profile-tips, send-premium-offers, send-invite-asks (the last four do nothing for non-live members); the streak-restart job
--   becomes hourly but still acts on non-live members only in the 00 UTC hour. Set layers.logging=false or mode='off' to stop all of it.
--
-- ROLLBACK
--   select cron.unschedule('notify-recalc-groups');
--   drop table if exists public.notify_shadow_log, public.notify_member_groups, public.notify_daily_lock, public.notify_group_pending,
--     public.notify_candidates, public.notify_open_log, public.notify_liked_me_seen, public.notify_slots, public.notify_plan,
--     public.notify_group_budget, public.notify_types cascade;
--   drop function if exists public.notify_enabled(uuid, text), public.notify_shadow_on(uuid), public.notify_cfg(text, numeric),
--     public.notify_group_of(timestamptz, timestamptz, timestamptz), public.notify_recalc_groups(), public.mark_liked_me_seen();
--   delete from public.deck_config where key in ('notify_rollout', 'notify');
--   alter table public.push_delivery_log drop column if exists notify_type, drop column if exists gate_decision, ... (see section 4);
--   (record_app_open: re-create from 20261211130000 / the live body without the notify_open_log insert.)

-- 1) Switches and numbers --------------------------------------------------------------------------------------------------
create table if not exists public.deck_config (
  key        text primary key,
  value      jsonb not null,
  updated_at timestamptz not null default now()
);
alter table public.deck_config enable row level security;
revoke all on public.deck_config from public, anon, authenticated;

create or replace function public.deck_cfg(p_key text)
returns jsonb language sql stable security definer set search_path = '' as
$$ select value from public.deck_config where key = p_key $$;
revoke all on function public.deck_cfg(text) from public, anon, authenticated;

insert into public.deck_config (key, value) values
('notify_rollout', jsonb_build_object(
  'mode', 'shadow',                    -- 'off' | 'shadow' | 'test' | 'ab' | 'all'
  'ab_pct', 0,
  'layers', jsonb_build_object('logging', true, 'gate', true, 'groups', true, 'slots', true, 'grouping', true,
                               'wording', true, 'email', true, 'invite', true, 'offers', true)
)),
('notify', jsonb_build_object(
  'new_days', 10,                      -- New = joined in the last 10 days
  'active_hours', 24,                  -- Active = opened the app in the last 24 h
  'less_active_max_days', 10,          -- Less active = up to 10 days since the last open
  'away_max_days', 30,                 -- Away = 11-30 days
  'long_gone_max_days', 90,            -- Long gone = 31-90 days; Gone = more than 90
  'hard_week_cap', 30,                 -- budgeted + streak pushes in any 7 days
  'min_gap_hours', 2,                  -- two budgeted pushes are never closer than this
  'quiet_start_hour', 22, 'quiet_end_hour', 8,
  'group_window_minutes', 10,          -- one push per chat / likes combined within this
  'in_app_minutes', 3,                 -- budgeted pushes: in the app within this many minutes = in-app banner instead
  'in_app_always_seconds', 60,         -- always-sent types: same, but only this fresh
  'fatigue_run', 5,                    -- 5 budgeted pushes in a row unopened ...
  'fatigue_days', 14,                  -- ... halves the budget for 14 days
  'fatigue_unopened_after_hours', 6,   -- a push counts as unopened once it is this old and still not opened
  'repeat_days', 7, 'repeat_days_away', 14,
  'explore_pct', 20,                   -- wording: 80% best performing, 20% another
  'title_max', 30, 'body_max', 90,
  'open_window_hours', 2,              -- "works" = opened within 2 h
  'usual_hour_days', 14, 'usual_hour_min_opens', 3,
  'candidate_wait_minutes', 10,
  'email', jsonb_build_object(
    'complaint_cutback_pct', 0.2,      -- at this complaint rate marketing email is cut back automatically
    'cutback_cap_days', 14,            -- ... to one marketing email per member per this many days
    'unengaged_cap_days', 7,           -- not opened in 30 days: at most 1 marketing email a week
    'engaged_days', 30,
    'stop_after_days', 90)
))
on conflict (key) do nothing;

create or replace function public.notify_cfg(p_key text, p_default numeric default null)
returns numeric language sql stable security definer set search_path = '' as
$$ select coalesce((public.deck_cfg('notify') ->> p_key)::numeric, p_default) $$;
revoke all on function public.notify_cfg(text, numeric) from public, anon, authenticated;

-- LIVE for this member? (false in shadow / off / for members outside test or the A/B share)
create or replace function public.notify_enabled(p_user uuid, p_layer text)
returns boolean language plpgsql stable security definer set search_path = '' as
$$
declare
  r jsonb := public.deck_cfg('notify_rollout');
  m text;
begin
  if p_user is null or r is null then return false; end if;
  if not coalesce((r->'layers'->>p_layer)::boolean, false) then return false; end if;
  m := coalesce(r->>'mode', 'off');
  return case m
    when 'all'  then true
    when 'test' then public.is_test_member(p_user)
    when 'ab'   then public.is_test_member(p_user)
                     or (abs(hashtextextended(p_user::text, 11)) % 100) < coalesce((r->>'ab_pct')::int, 0)
    else false end;
end;
$$;
revoke all on function public.notify_enabled(uuid, text) from public, anon, authenticated;

-- Is this member in SHADOW (evaluated and logged, but nothing changes)?  Everyone who is not live, while logging is on.
create or replace function public.notify_shadow_on(p_user uuid)
returns boolean language sql stable security definer set search_path = '' as
$$
  select p_user is not null
     and coalesce((public.deck_cfg('notify_rollout')->'layers'->>'logging')::boolean, false)
     and coalesce(public.deck_cfg('notify_rollout')->>'mode', 'off') in ('shadow', 'test', 'ab')
     and not public.notify_enabled(p_user, 'gate');
$$;
revoke all on function public.notify_shadow_on(uuid) from public, anon, authenticated;

-- 2) What a push is: the types, who gets them, how many, when -----------------------------------------------------------
create table if not exists public.notify_types (
  type          text primary key,
  always_sent   boolean not null,          -- never blocked by a budget; grouped, silent at night
  priority      integer,                   -- budgeted only: 1 = highest value, wins when several compete
  pref_group    text,                      -- the member-facing switch (notification_group_for names); NULL = no switch
  needs_offers  boolean not null default false,   -- Apple 4.5.4: only for members who opted in to "Offers and news"
  in_app_only   boolean not null default false,   -- never a push (profile views): stays in the inbox
  expiry_hours  numeric,                   -- a budgeted push still waiting after this long goes to the inbox
  grouped       boolean not null default false,   -- one push per chat / likes combined within the window
  channel       text not null,             -- Android channel id (8 channels)
  level         text not null default 'active'     -- iOS interruption level: active | passive | time-sensitive
);

create table if not exists public.notify_group_budget (
  grp           text primary key,
  per_day       integer,                   -- budgeted pushes per local day (NULL = no daily limit)
  per_week      integer,                   -- ... per rolling 7 days
  per_14d       integer,                   -- ... per rolling 14 days
  min_gap_hours integer not null default 2 -- hours between two budgeted pushes
);

-- A row = this group may get this type.  per_day = once-a-day lock allowance; per_window / window_days = e.g. 1 per 7 days;
-- from_day = member day (0 = signup day) the type may start; once = only ever once.
create table if not exists public.notify_plan (
  grp         text not null,
  type        text not null references public.notify_types(type),
  per_day     integer,
  per_window  integer,
  window_days integer,
  from_day    integer,
  to_day      integer,
  primary key (grp, type)
);

-- Daily rhythm: local clock times a budgeted type may go out for a group (+ how long the slot stays open).
create table if not exists public.notify_slots (
  grp            text not null,
  type           text not null references public.notify_types(type),
  slot_time      time not null,
  window_minutes integer not null default 180,
  primary key (grp, type, slot_time)
);

-- 3) Per-member state ------------------------------------------------------------------------------------------------------
create table if not exists public.notify_member_groups (
  user_id          uuid primary key references public.profiles(id) on delete cascade,
  grp              text not null check (grp in ('new', 'active', 'less_active', 'away', 'long_gone', 'gone')),
  grp_since        timestamptz not null default now(),
  last_open_at     timestamptz,
  usual_open_hour  smallint,
  computed_at      timestamptz not null default now()
);
create index if not exists notify_member_groups_grp_idx on public.notify_member_groups (grp);

-- Once a day per (member, type, local date): a budgeted type is locked to its daily allowance, so a re-run cannot double-send.
create table if not exists public.notify_daily_lock (
  user_id    uuid not null,
  type       text not null,
  local_date date not null,
  n          integer not null default 1,
  primary key (user_id, type, local_date)
);

-- Messages / likes that came in inside the grouping window; one combined push goes when the window closes.
create table if not exists public.notify_group_pending (
  user_id    uuid not null,
  group_key  text not null,                -- 'msg:<match id>' | 'like'
  type       text not null,
  n          integer not null default 1,
  first_at   timestamptz not null default now(),
  due_at     timestamptz not null,
  ctx        jsonb not null default '{}'::jsonb,
  done_at    timestamptz,
  primary key (user_id, group_key)
);
create index if not exists notify_group_pending_due_idx on public.notify_group_pending (due_at) where done_at is null;

-- A budgeted push that is waiting (held): lets a higher-value push go first when several compete.
create table if not exists public.notify_candidates (
  user_id     uuid not null,
  type        text not null,
  priority    integer not null,
  created_at  timestamptz not null default now(),
  valid_until timestamptz not null,
  status      text not null default 'open' check (status in ('open', 'done')),
  primary key (user_id, type)
);
create index if not exists notify_candidates_open_idx on public.notify_candidates (user_id) where status = 'open';

-- The hours a member opens the app (one row per member per hour at most), pruned after 30 days.
create table if not exists public.notify_open_log (
  user_id    uuid not null,
  opened_at  timestamptz not null default now(),
  local_hour smallint not null
);
create index if not exists notify_open_log_user_idx on public.notify_open_log (user_id, opened_at desc);

create table if not exists public.notify_liked_me_seen (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  seen_at timestamptz not null default now()
);

-- What the gatekeeper WOULD have done for members who are not live (shadow), plus what the old path did.
create table if not exists public.notify_shadow_log (
  id             bigint generated always as identity primary key,
  created_at     timestamptz not null default now(),
  user_id        uuid not null,
  grp            text,
  notify_type    text,
  category       text,
  kind           text,
  would_decision text not null,            -- send | silent | inbox | drop | hold
  would_reason   text,
  legacy_allowed boolean,                  -- what the old gate decided for the same push
  legacy_reason  text,
  local_hour     integer
);
create index if not exists notify_shadow_log_created_idx on public.notify_shadow_log (created_at desc);
create index if not exists notify_shadow_log_user_idx on public.notify_shadow_log (user_id, created_at desc);

alter table public.notify_types enable row level security;
alter table public.notify_group_budget enable row level security;
alter table public.notify_plan enable row level security;
alter table public.notify_slots enable row level security;
alter table public.notify_member_groups enable row level security;
alter table public.notify_daily_lock enable row level security;
alter table public.notify_group_pending enable row level security;
alter table public.notify_candidates enable row level security;
alter table public.notify_open_log enable row level security;
alter table public.notify_liked_me_seen enable row level security;
alter table public.notify_shadow_log enable row level security;
revoke all on public.notify_types, public.notify_group_budget, public.notify_plan, public.notify_slots, public.notify_member_groups,
  public.notify_daily_lock, public.notify_group_pending, public.notify_candidates, public.notify_open_log,
  public.notify_liked_me_seen, public.notify_shadow_log from public, anon, authenticated;

-- 4) The delivery log learns what the gatekeeper decided (additive; old readers only look at decision/reason) -------------
alter table public.push_delivery_log add column if not exists notify_type   text;
alter table public.push_delivery_log add column if not exists gate_decision text;     -- sent | silent | held | inbox | dropped
alter table public.push_delivery_log add column if not exists grp           text;
alter table public.push_delivery_log add column if not exists wording_id    text;
alter table public.push_delivery_log add column if not exists first_word    text;     -- first word of the title (no two the same in a day)
alter table public.push_delivery_log add column if not exists group_key     text;
alter table public.push_delivery_log add column if not exists silent        boolean;
alter table public.push_delivery_log add column if not exists fcm_error     text;     -- first failure code, for failed sends
create index if not exists push_delivery_log_notify_idx
  on public.push_delivery_log (user_id, created_at desc) where decision = 'sent' and notify_type is not null;

-- 5) The numbers of the spec -----------------------------------------------------------------------------------------------
insert into public.notify_types (type, always_sent, priority, pref_group, needs_offers, in_app_only, expiry_hours, grouped, channel, level) values
  ('message',          true,  null, 'messages',    false, false, null, true,  'messages',      'active'),
  ('match',            true,  null, 'matches',     false, false, null, false, 'matches',       'active'),
  ('like',             true,  null, 'likes',       false, false, null, true,  'likes',         'active'),
  ('profile_view',     true,  null, 'likes',       false, true,  null, false, 'likes',         'active'),
  ('streak_risk',      true,  null, 'streak',      false, false, null, false, 'streak',        'active'),
  ('streak_restart',   true,  null, 'streak',      false, false, null, false, 'streak',        'active'),
  ('boost_result',     true,  null, 'boost',       false, false, null, false, 'reminders',     'active'),
  ('invite_reward',    true,  null, 'boost',       false, false, null, false, 'reminders',     'active'),
  ('account',          true,  null, null,          false, false, null, false, 'account_safety','active'),
  ('liked_me_reminder',false, 1,    'likes',       false, false, 6,    false, 'likes',         'active'),
  ('your_turn',        false, 2,    'matches',     false, false, 12,   false, 'reminders',     'active'),
  ('daily_drop',       false, 3,    'suggestions', false, false, 24,   false, 'daily_picks',   'active'),
  ('welcome',          false, 4,    null,          false, false, 6,    false, 'reminders',     'active'),
  ('profile_tip',      false, 4,    'news',        false, false, 24,   false, 'reminders',     'active'),
  ('interest_pick',    false, 5,    'suggestions', false, false, 12,   false, 'daily_picks',   'active'),
  ('invite',           false, 6,    'news',        false, false, 24,   false, 'reminders',     'active'),
  ('game',             false, 7,    'games',       false, false, 24,   false, 'reminders',     'passive'),
  ('premium_offer',    false, 8,    'news',        true,  false, 24,   false, 'offers_news',   'passive'),
  ('broadcast',        false, 9,    'news',        true,  false, 24,   false, 'offers_news',   'passive'),
  -- legacy senders the plan retires (kept as types so the shadow log can say "not in the plan" with a name)
  ('similar_retired',  false, 99,   'suggestions', false, false, null, false, 'daily_picks',   'active'),
  ('boost_nudge',      false, 99,   'boost',       false, false, null, false, 'reminders',     'active'),
  ('unplanned',        false, 99,   'news',        false, false, null, false, 'offers_news',   'passive')
on conflict (type) do update set always_sent = excluded.always_sent, priority = excluded.priority, pref_group = excluded.pref_group,
  needs_offers = excluded.needs_offers, in_app_only = excluded.in_app_only, expiry_hours = excluded.expiry_hours,
  grouped = excluded.grouped, channel = excluded.channel, level = excluded.level;

-- Budgeted limit: New 5 a day; Active 5 a day, 30 a week; Less active 3 a day, 20 a week; Away 2 a week (3 days apart);
-- Long gone 1 every 2 weeks.  Gone: nothing budgeted.  (hard cap 30/week for budgeted + streak is in 'notify'.hard_week_cap)
insert into public.notify_group_budget (grp, per_day, per_week, per_14d, min_gap_hours) values
  ('new',         5,    30,   null, 2),
  ('active',      5,    30,   null, 2),
  ('less_active', 3,    20,   null, 2),
  ('away',        null, 2,    null, 72),
  ('long_gone',   null, null, 1,    336),
  ('gone',        0,    0,    0,    2)
on conflict (grp) do update set per_day = excluded.per_day, per_week = excluded.per_week, per_14d = excluded.per_14d,
  min_gap_hours = excluded.min_gap_hours;

-- Push plan (columns New / Active / Less active / Away / Long gone / Gone).  Always-sent real activity + account: every group.
insert into public.notify_plan (grp, type, per_day, per_window, window_days, from_day, to_day)
select g, t, null, null, null, null, null
from unnest(array['new','active','less_active','away','long_gone','gone']) g
cross join unnest(array['message','match','like','profile_view','account','invite_reward']) t
on conflict (grp, type) do nothing;

insert into public.notify_plan (grp, type, per_day, per_window, window_days, from_day, to_day) values
  -- streak at risk: New from day 3, Active daily if due.  Streak restart: New, Active, Less active (once, the morning after)
  ('new',         'streak_risk',       1, null, null, 3,    null),
  ('active',      'streak_risk',       1, null, null, null, null),
  ('new',         'streak_restart',    1, null, null, null, null),
  ('active',      'streak_restart',    1, null, null, null, null),
  ('less_active', 'streak_restart',    1, null, null, null, null),
  -- Boost result: when it ends (New, Active, Less active, Away)
  ('new',         'boost_result',      null, null, null, null, null),
  ('active',      'boost_result',      null, null, null, null, null),
  ('less_active', 'boost_result',      null, null, null, null, null),
  ('away',        'boost_result',      null, null, null, null, null),
  -- Daily drop (Drip Pick + Recommended): daily; Away shares the 2 a week; Long gone none
  ('new',         'daily_drop',        1, null, null, null, null),
  ('active',      'daily_drop',        1, null, null, null, null),
  ('less_active', 'daily_drop',        1, null, null, null, null),
  ('away',        'daily_drop',        1, null, null, null, null),
  -- Interest pick: 1 a day New/Active, 2 a day Less active, Away shares the 2 a week, Long gone 1 every 2 weeks
  ('new',         'interest_pick',     1, null, null, null, null),
  ('active',      'interest_pick',     1, null, null, null, null),
  ('less_active', 'interest_pick',     2, null, null, null, null),
  ('away',        'interest_pick',     1, null, null, null, null),
  ('long_gone',   'interest_pick',     1, null, null, null, null),
  -- Liked Me reminder (real likes unseen for 24 h): 1 a day; Away shares the 2 a week
  ('new',         'liked_me_reminder', 1, null, null, null, null),
  ('active',      'liked_me_reminder', 1, null, null, null, null),
  ('less_active', 'liked_me_reminder', 1, null, null, null, null),
  ('away',        'liked_me_reminder', 1, null, null, null, null),
  -- Your turn + first-message reminders: up to 2 a day New/Active, 1 a day Less active
  ('new',         'your_turn',         2, null, null, null, null),
  ('active',      'your_turn',         2, null, null, null, null),
  ('less_active', 'your_turn',         1, null, null, null, null),
  -- Premium offer (opted in, not paying): New 1 from day 3, Active / Less active 1 a week
  ('new',         'premium_offer',     1, 1, 7, 3,    null),
  ('active',      'premium_offer',     1, 1, 7, null, null),
  ('less_active', 'premium_offer',     1, 1, 7, null, null),
  -- Game: Active / Less active 1 a week
  ('active',      'game',              1, 1, 7, null, null),
  ('less_active', 'game',              1, 1, 7, null, null),
  -- Broadcast (opted in): Active / Less active 2 a week
  ('active',      'broadcast',         1, 2, 7, null, null),
  ('less_active', 'broadcast',         1, 2, 7, null, null),
  -- Invite a friend: New 1 on days 8-10 (after a match); Active 1 every 2 weeks (after a match or Boost)
  ('new',         'invite',            1, 1, 14, 8,    10),
  ('active',      'invite',            1, 1, 14, null, null),
  -- Welcome: New only, once.  Profile tip: New, day 1 if the profile is incomplete
  ('new',         'welcome',           1, 1, 3650, null, null),
  ('new',         'profile_tip',       1, 1, 3650, 1,    1)
on conflict (grp, type) do update set per_day = excluded.per_day, per_window = excluded.per_window,
  window_days = excluded.window_days, from_day = excluded.from_day, to_day = excluded.to_day;

-- Daily rhythm (member's own clock).  Default day New/Active; Less active 12:00, 15:00, 19:00; Away 19:00.
insert into public.notify_slots (grp, type, slot_time, window_minutes)
select g, 'streak_restart', time '08:30', 120 from unnest(array['new','active','less_active']) g
union all select g, 'liked_me_reminder', time '09:00', 180 from unnest(array['new','active']) g
union all select g, 'your_turn', t, 180 from unnest(array['new','active']) g cross join unnest(array[time '09:00', time '17:00']) t
union all select g, 'interest_pick', time '12:00', 180 from unnest(array['new','active']) g
union all select g, t, time '15:00', 180 from unnest(array['new','active','less_active']) g
                                        cross join unnest(array['invite','game','premium_offer','broadcast']) t
union all select g, 'daily_drop', time '19:00', 180 from unnest(array['new','active','less_active','away']) g
union all select g, 'streak_risk', time '21:00', 60 from unnest(array['new','active']) g
union all select 'less_active', t, s, 180
          from unnest(array['liked_me_reminder','your_turn']) t cross join unnest(array[time '12:00', time '15:00', time '19:00']) s
union all select 'less_active', 'interest_pick', s, 180 from unnest(array[time '12:00', time '15:00']) s
union all select 'away', t, time '19:00', 240 from unnest(array['interest_pick','liked_me_reminder']) t
union all select 'long_gone', 'interest_pick', time '19:00', 240
on conflict (grp, type, slot_time) do update set window_minutes = excluded.window_minutes;

-- 6) Member groups --------------------------------------------------------------------------------------------------------
-- One group per member.  New comes first (however often a new member opens the app).  Boundaries (whole days since the last open):
--   Active      opened in the last 24 h
--   Less active last open 24 h .. 10 days ago
--   Away        11-30 days        Long gone 31-90 days        Gone more than 90 days
create or replace function public.notify_group_of(p_created timestamptz, p_last_open timestamptz, p_now timestamptz default now())
returns text language sql stable security definer set search_path = '' as
$$
  select case
    when p_created > p_now - make_interval(days => public.notify_cfg('new_days', 10)::int) then 'new'
    when coalesce(p_last_open, p_created) > p_now - make_interval(hours => public.notify_cfg('active_hours', 24)::int) then 'active'
    when floor(extract(epoch from (p_now - coalesce(p_last_open, p_created))) / 86400) <= public.notify_cfg('less_active_max_days', 10) then 'less_active'
    when floor(extract(epoch from (p_now - coalesce(p_last_open, p_created))) / 86400) <= public.notify_cfg('away_max_days', 30) then 'away'
    when floor(extract(epoch from (p_now - coalesce(p_last_open, p_created))) / 86400) <= public.notify_cfg('long_gone_max_days', 90) then 'long_gone'
    else 'gone'
  end;
$$;
revoke all on function public.notify_group_of(timestamptz, timestamptz, timestamptz) from public, anon, authenticated;

-- Hourly recalculation (set based; also prunes the open log).
create or replace function public.notify_recalc_groups()
returns integer language plpgsql security definer set search_path = '' as
$$
declare
  v_n integer;
  v_days integer := public.notify_cfg('usual_hour_days', 14)::int;
  v_min integer := public.notify_cfg('usual_hour_min_opens', 3)::int;
begin
  -- off / logging layer off: no work at all
  if coalesce(public.deck_cfg('notify_rollout') -> 'layers' ->> 'logging', 'false') <> 'true'
     or coalesce(public.deck_cfg('notify_rollout') ->> 'mode', 'off') = 'off' then return 0; end if;
  if not public.try_acquire_worker_lock('notify-recalc-groups', 600) then return 0; end if;
  begin
    with usual as (
      select o.user_id, mode() within group (order by o.local_hour)::smallint as hr
      from public.notify_open_log o
      where o.opened_at > now() - make_interval(days => v_days)
      group by o.user_id
      having count(*) >= v_min
    ), calc as (
      select p.id as user_id,
             public.user_last_open_at(p.id) as last_open,
             public.notify_group_of(p.created_at, public.user_last_open_at(p.id), now()) as grp,
             u.hr
      from public.profiles p
      left join usual u on u.user_id = p.id
      where coalesce(p.account_status, 'active') = 'active'
    )
    insert into public.notify_member_groups as g (user_id, grp, grp_since, last_open_at, usual_open_hour, computed_at)
    select c.user_id, c.grp, now(), c.last_open, c.hr, now() from calc c
    on conflict (user_id) do update set
      grp_since = case when g.grp is distinct from excluded.grp then now() else g.grp_since end,
      grp = excluded.grp,
      last_open_at = excluded.last_open_at,
      usual_open_hour = excluded.usual_open_hour,
      computed_at = now()
    -- cheap: rows that did not change are not rewritten
    where g.grp is distinct from excluded.grp or g.last_open_at is distinct from excluded.last_open_at
       or g.usual_open_hour is distinct from excluded.usual_open_hour;
    get diagnostics v_n = row_count;

    delete from public.notify_open_log where opened_at < now() - interval '30 days';
    delete from public.notify_daily_lock where local_date < current_date - 14;
    delete from public.notify_group_pending where done_at < now() - interval '2 days';
    delete from public.notify_candidates where valid_until < now() - interval '1 day';
    delete from public.notify_shadow_log where created_at < now() - interval '45 days';
  exception when others then
    perform public.release_worker_lock('notify-recalc-groups');
    raise;
  end;
  perform public.release_worker_lock('notify-recalc-groups');
  return v_n;
end;
$$;
revoke all on function public.notify_recalc_groups() from public, anon, authenticated;

-- The first interest two members both list (for the wording library and the picks emails)
create or replace function public.notify_shared_interest(p_a text[], p_b text[])
returns text language sql immutable set search_path = '' as
$$ select i from unnest(coalesce(p_a, '{}'::text[])) i where i = any (coalesce(p_b, '{}'::text[])) order by i limit 1 $$;

-- "Completes a profile": name, birthday, a bio, at least one approved photo and 3 interests (profiles.profile_completion is not
-- maintained by the app - it is 0 for everybody - so it cannot be used).
create or replace function public.notify_profile_complete(p_user uuid)
returns boolean language sql stable security definer set search_path = '' as
$$
  select coalesce((
    select nullif(btrim(coalesce(p.first_name, '')), '') is not null and p.date_of_birth is not null
       and nullif(btrim(coalesce(p.bio, '')), '') is not null and cardinality(coalesce(p.interests, '{}')) >= 3
       and exists (select 1 from public.user_images i where i.user_id = p.id and i.is_approved and i.image_order <> -1)
    from public.profiles p where p.id = p_user), false);
$$;
revoke all on function public.notify_profile_complete(uuid) from public, anon, authenticated;

-- 7) The app tells us when Liked Me has been looked at ----------------------------------------------------------------------
create or replace function public.mark_liked_me_seen()
returns void language plpgsql security definer set search_path = '' as
$$
begin
  if auth.uid() is null then return; end if;
  insert into public.notify_liked_me_seen (user_id, seen_at) values (auth.uid(), now())
  on conflict (user_id) do update set seen_at = now();
end;
$$;
revoke all on function public.mark_liked_me_seen() from public, anon;
grant execute on function public.mark_liked_me_seen() to authenticated;

-- 8) record_app_open (live body + ONE marked block): remember the hour a member opens the app ---------------------------------
create or replace function public.record_app_open(p_timezone text DEFAULT NULL::text, p_notification_permission text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_uid uuid := auth.uid(); v_tz text; v_perm text; v_local_hour integer;
begin
  if v_uid is null then return; end if;
  if p_timezone is not null and length(p_timezone) <= 64
     and exists (select 1 from pg_catalog.pg_timezone_names z where z.name = p_timezone) then
    v_tz := p_timezone;
  end if;
  if p_notification_permission in ('granted', 'denied', 'prompt') then
    v_perm := p_notification_permission;
  end if;
  update public.profiles set
    last_app_open_at = now(),
    timezone = coalesce(v_tz, timezone),
    notification_permission = coalesce(v_perm, notification_permission),
    notification_permission_updated_at = case when v_perm is not null then now() else notification_permission_updated_at end
  where id = v_uid;
  update public.push_tokens set last_seen_at = now() where user_id = v_uid;

  -- NOTIFICATIONS PLAN: the hour of the day this member opens the app (at most one row an hour).
  begin
    if coalesce(public.deck_cfg('notify_rollout') -> 'layers' ->> 'logging', 'false') = 'true'
       and coalesce(public.deck_cfg('notify_rollout') ->> 'mode', 'off') <> 'off'
       and not exists (select 1 from public.notify_open_log o where o.user_id = v_uid and o.opened_at > now() - interval '55 minutes') then
      select extract(hour from (now() at time zone public.user_timezone(p.timezone, p.country_code)))::integer
        into v_local_hour from public.profiles p where p.id = v_uid;
      insert into public.notify_open_log (user_id, local_hour) values (v_uid, coalesce(v_local_hour, 0));
    end if;
  exception when others then
    null;   -- never let this bookkeeping break an app open
  end;
end;
$function$;

-- 9) Cron: groups hourly (at :05, before the hourly senders) --------------------------------------------------------------------
do $$
begin
  if exists (select 1 from cron.job where jobname = 'notify-recalc-groups') then
    perform cron.unschedule('notify-recalc-groups');
  end if;
  perform cron.schedule('notify-recalc-groups', '5 * * * *', 'select public.notify_recalc_groups();');
end $$;

-- First fill, so shadow evaluation has groups from the moment this is applied.
select public.notify_recalc_groups();

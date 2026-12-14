-- Matching & visibility system: FOUNDATION (config, rollout switches, tables). Purely additive: nothing here changes what any
-- member sees until a layer is switched on in deck_config 'rollout' (default: logging for everyone, everything else only for
-- the test accounts). Every number of the system lives in deck_config so it can be tuned without an app release.

-- 1) Config ----------------------------------------------------------------------------------------------------------------
create table if not exists public.deck_config (
  key        text primary key,
  value      jsonb not null,
  updated_at timestamptz not null default now()
);
alter table public.deck_config enable row level security;
revoke all on public.deck_config from public, anon, authenticated;

insert into public.deck_config (key, value) values
('rollout', jsonb_build_object(
  'mode', 'test',                      -- 'off' | 'test' (test_emails only) | 'ab' (test + ab_pct % of members) | 'all'
  'ab_pct', 0,
  'layers', jsonb_build_object('logging', true, 'slots', true, 'multipliers', true, 'floor', true, 'boost', true, 'drip_pick', true),
  'test_emails', jsonb_build_array(
    'be@gmail.com','cc@gmail.com','jj@gmail.com','dd@gmail.com','gg@gmail.com','mm@gmail.com','pp@gmail.com','qq@ail.com',
    'rr@gmail.com','ss@gmail.com','ab@gamil.com','ba@gmail.com','bondahdean@gmail.com','screateworld@gmail.com','demo@gmail.com',
    'sam@gmail.com','ar@gmail.com','jam@gmail.com','joy@gmail.com','fran@gmail.com')
)),
('deck', jsonb_build_object(
  'deck_size', 50,
  'model_phase', 1,
  'candidate_cache_size', 500,
  'active_days', 14,                   -- not active in the last 14 days: never in a deck
  'fallback_ms', 300,
  -- cards per mode (each must total 50)
  'slots', jsonb_build_object(
    'normal_boosters',      jsonb_build_object('best_fit', 30, 'fair_share', 8, 'boost', 6, 'liked_you', 4, 'explore', 2),
    'normal_no_boosters',   jsonb_build_object('best_fit', 36, 'fair_share', 8, 'boost', 0, 'liked_you', 4, 'explore', 2),
    'dry_boosters',         jsonb_build_object('best_fit', 26, 'fair_share', 8, 'boost', 6, 'liked_you', 8, 'explore', 2),
    'dry_no_boosters',      jsonb_build_object('best_fit', 32, 'fair_share', 8, 'boost', 0, 'liked_you', 8, 'explore', 2)),
  'positions', jsonb_build_object(
    'boost',      jsonb_build_array(3, 11, 19, 27, 35, 43),
    'liked_you',  jsonb_build_array(6, 16, 30, 40),
    'liked_you_dry_extra', jsonb_build_array(9, 22, 33, 46),
    'explore',    jsonb_build_array(24, 48),
    'fair_share', jsonb_build_array(8, 13, 18, 25, 32, 37, 44, 49)),
  'active_factor', jsonb_build_array(                      -- days since last active -> factor
    jsonb_build_object('max_days', 0, 'factor', 1.0), jsonb_build_object('max_days', 3, 'factor', 0.8),
    jsonb_build_object('max_days', 7, 'factor', 0.5), jsonb_build_object('max_days', 14, 'factor', 0.2)),
  'fit_points', jsonb_build_object('intent', 30, 'interests', 25, 'distance', 20, 'age', 15, 'other', 10),
  'multiplier_bounds', jsonb_build_array(0.25, 2.0),
  'effort', jsonb_build_object('min', 0.7, 'max', 1.5, 'activity_pts', 35, 'quality_pts', 25, 'responsiveness_pts', 25, 'conduct_pts', 15),
  'need', jsonb_build_object('low', 1.3, 'high', 0.8, 'low_below_median_share', 0.5, 'high_above_median_share', 2.0, 'dry_spell', 1.3),
  'help', jsonb_build_object('new_member', jsonb_build_array(1.5, 1.25, 1.1), 'new_member_hours', 72, 'comeback', 1.25, 'comeback_days_away', 14, 'comeback_hours', 24),
  'overload', jsonb_build_object('likes_waiting', 100, 'likes_clear', 50, 'replies_waiting', 8, 'likes_mult', 0.5, 'replies_mult', 0.3),
  'dry_spell', jsonb_build_object('swipes', 40, 'active_days', 3),
  'floor', jsonb_build_object('max_views', 20, 'share_of_local_average', 0.4, 'eligible_active_hours', 72, 'capacity_share', 0.16, 'capacity_days', 3, 'lower_by', 2, 'min_pool', 100),
  'explore', jsonb_build_object('new_hours', 72),
  'like_rate_cap', 0.9,
  'tips', jsonb_build_object('views', 200, 'like_share_below', 0.02)
)),
('boost', jsonb_build_object(
  'minutes', 30, 'target_multiple', 8, 'guarantee_multiple', 3, 'extend_minutes_max', 30,
  'card_share', 0.12, 'queue_minutes', 10, 'baseline_days', 7, 'cards_per_viewer_per_30min', 15)),
('drip_pick', jsonb_build_object('hour_local', 19, 'list_size', 20, 'min_fit', 0.30, 'active_hours', 48, 'expires_hours', 24))
on conflict (key) do nothing;

create or replace function public.deck_cfg(p_key text)
returns jsonb language sql stable security definer set search_path = '' as
$$ select value from public.deck_config where key = p_key $$;
revoke all on function public.deck_cfg(text) from public, anon, authenticated;

-- 2) Rollout switches ------------------------------------------------------------------------------------------------------
create or replace function public.is_test_member(p_user uuid)
returns boolean language sql stable security definer set search_path = '' as
$$
  select exists (
    select 1 from public.profiles p
    where p.id = p_user
      and lower(btrim(p.email)) in (select lower(btrim(x)) from jsonb_array_elements_text(coalesce(public.deck_cfg('rollout')->'test_emails', '[]'::jsonb)) x)
  );
$$;
revoke all on function public.is_test_member(uuid) from public, anon, authenticated;

create or replace function public.matching_enabled(p_user uuid, p_layer text)
returns boolean language plpgsql stable security definer set search_path = '' as
$$
declare
  r jsonb := public.deck_cfg('rollout');
  m text;
begin
  if p_user is null or r is null then return false; end if;
  if not coalesce((r->'layers'->>p_layer)::boolean, false) then return false; end if;
  if p_layer = 'logging' then return true; end if;
  m := coalesce(r->>'mode', 'off');
  return case m
    when 'all'  then true
    when 'test' then public.is_test_member(p_user)
    when 'ab'   then public.is_test_member(p_user)
                     or (abs(hashtextextended(p_user::text, 7)) % 100) < coalesce((r->>'ab_pct')::int, 0)
    else false end;
end;
$$;
revoke all on function public.matching_enabled(uuid, text) from public, anon, authenticated;

-- What the app asks once per session: which deck to use.
create or replace function public.deck_mode()
returns text language sql stable security definer set search_path = '' as
$$ select case when public.matching_enabled(auth.uid(), 'slots') then 'v2' else 'legacy' end $$;
revoke all on function public.deck_mode() from public, anon;
grant execute on function public.deck_mode() to authenticated;

-- 3) Tables ----------------------------------------------------------------------------------------------------------------
-- Every swipe with where the card came from (the model's training data; chance_shown corrects exposure bias later).
create table if not exists public.deck_swipes (
  id            bigint generated always as identity primary key,
  viewer_id     uuid not null,
  shown_id      uuid not null,
  liked         boolean not null,
  slot_type     text,
  position      int,
  chance_shown  real,
  deck_id       uuid,
  is_test       boolean not null default false,
  created_at    timestamptz not null default now()
);
create index if not exists deck_swipes_viewer_idx on public.deck_swipes (viewer_id, created_at desc);
create index if not exists deck_swipes_shown_idx  on public.deck_swipes (shown_id, created_at desc);

-- A card that was ON SCREEN (counted = on screen for at least 1 second). Downloaded or preloaded cards are never logged.
create table if not exists public.card_views (
  id            bigint generated always as identity primary key,
  viewer_id     uuid not null,
  shown_id      uuid not null,
  position      int,
  slot_type     text,
  deck_id       uuid,
  shown_at      timestamptz not null default now(),
  on_screen_ms  int not null default 0,
  counted       boolean generated always as (on_screen_ms >= 1000) stored,
  is_test       boolean not null default false
);
create index if not exists card_views_shown_idx  on public.card_views (shown_id, shown_at desc) where counted;
create index if not exists card_views_viewer_idx on public.card_views (viewer_id, shown_at desc);

-- One row per member per day.
create table if not exists public.member_stats (
  member_id          uuid not null,
  stat_date          date not null,
  group_id           text,
  views_today        int not null default 0,
  views_7d           int not null default 0,
  likes_waiting      int not null default 0,
  replies_waiting    int not null default 0,
  swipes_since_match int not null default 0,
  last_match_at      timestamptz,
  active_days_7d     int not null default 0,
  effort_score       int not null default 50,
  effort_mult        real not null default 1.0,
  need_mult          real not null default 1.0,
  help_mult          real not null default 1.0,
  overload_mult      real not null default 1.0,
  dry_spell          boolean not null default false,
  below_floor        boolean not null default false,
  primary key (member_id, stat_date)
);
create index if not exists member_stats_group_idx on public.member_stats (group_id, stat_date);

create table if not exists public.group_stats (
  group_id         text not null,
  stat_date        date not null,
  members          int not null default 0,
  avg_daily_views  real not null default 0,
  median_views_7d  real not null default 0,
  floor            real not null default 0,
  floor_shortfall  real not null default 0,
  floor_adjust     int not null default 0,
  needs_alert      boolean not null default false,
  primary key (group_id, stat_date)
);

create table if not exists public.boost_sessions (
  id               uuid primary key default gen_random_uuid(),
  member_id        uuid not null,
  boost_id         uuid,
  status           text not null default 'live',     -- 'queued' | 'live' | 'done'
  baseline_views   real not null default 1,
  scheduled_for    timestamptz,
  started_at       timestamptz,
  ended_at         timestamptz,
  views_delivered  int not null default 0,
  likes_received   int not null default 0,
  extended         boolean not null default false,
  refunded         boolean not null default false,
  result           jsonb,
  created_at       timestamptz not null default now()
);
create index if not exists boost_sessions_member_idx on public.boost_sessions (member_id, created_at desc);
create index if not exists boost_sessions_open_idx   on public.boost_sessions (status) where status <> 'done';

create table if not exists public.drip_picks (
  id            uuid primary key default gen_random_uuid(),
  pick_date     date not null,
  member_a      uuid not null,
  member_b      uuid not null,
  mutual_fit    real not null,
  proposer_side text,
  outcome       text not null default 'open',          -- 'open' | 'liked_by_a' | 'liked_by_b' | 'matched' | 'passed' | 'expired'
  expires_at    timestamptz not null,
  created_at    timestamptz not null default now()
);
create unique index if not exists drip_picks_day_a on public.drip_picks (pick_date, member_a);
create unique index if not exists drip_picks_day_b on public.drip_picks (pick_date, member_b);
-- a pair is never picked twice, in either order
create unique index if not exists drip_picks_pair on public.drip_picks (least(member_a, member_b), greatest(member_a, member_b));

create table if not exists public.candidate_cache (
  viewer_id     uuid not null,
  candidate_id  uuid not null,
  mutual_fit    real not null,
  computed_at   timestamptz not null default now(),
  primary key (viewer_id, candidate_id)
);
create index if not exists candidate_cache_rank_idx on public.candidate_cache (viewer_id, mutual_fit desc);

create table if not exists public.deck_builds (
  id         bigint generated always as identity primary key,
  viewer_id  uuid not null,
  deck_id    uuid,
  mode       text,
  built_ms   int,
  cards      int,
  fallback   boolean not null default false,
  error      text,
  slots      jsonb,
  built_at   timestamptz not null default now()
);
create index if not exists deck_builds_at_idx on public.deck_builds (built_at desc);

-- Nothing here is readable or writable from the app: only the SECURITY DEFINER functions touch these tables.
do $$
declare t text;
begin
  foreach t in array array['deck_swipes','card_views','member_stats','group_stats','boost_sessions','drip_picks','candidate_cache','deck_builds'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from public, anon, authenticated', t);
  end loop;
end $$;

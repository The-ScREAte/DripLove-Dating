-- Matching & visibility, WP-A1 part 1: helper functions and small additions to the foundation tables.
-- Idempotent. Nothing here changes what any member sees (no screen reads these yet).

-- 1) Columns the stats / cache jobs need on top of the foundation tables --------------------------------------------------------
alter table public.member_stats add column if not exists computed_at         timestamptz not null default now();
alter table public.member_stats add column if not exists last_active_at      timestamptz;      -- last real activity at the time of the refresh
alter table public.member_stats add column if not exists comeback_until      timestamptz;      -- Help 1.25x until then (24 h after a 14+ day absence)
alter table public.member_stats add column if not exists overload_likes      boolean not null default false;   -- hysteresis: stays on until under 50 likes waiting
alter table public.member_stats add column if not exists like_rate           real;             -- likes / (likes + passes), last 30 days (null under 20 swipes)
alter table public.member_stats add column if not exists active_days_since_match int not null default 0;
alter table public.member_stats add column if not exists effort_parts        jsonb;            -- {"activity":..,"quality":..,"responsiveness":..,"conduct":..} points
alter table public.group_stats  add column if not exists over_capacity       boolean not null default false;   -- shortfall over the Fair-share capacity today
alter table public.group_stats  add column if not exists small_pool          boolean not null default false;   -- fewer than floor.min_pool eligible people

alter table public.candidate_cache add column if not exists base_fit real;   -- sqrt(P*P) without the Active factor (the deck re-applies Active live)

-- The truth about every served deck (deck_builds.served): {shown_id: {position, slot, chance, rank, placement, mutual_fit}}. log_card_views / discover_swipe trust THIS, never the client.
alter table public.deck_builds add column if not exists served jsonb;   -- (deck_builds.cards is the card COUNT)
create index if not exists deck_builds_deck_idx on public.deck_builds (deck_id, viewer_id) where deck_id is not null;
-- one counted row per (viewer, deck, card); for the old deck (no deck id) one row per viewer, card and UTC day
create unique index if not exists card_views_deck_once on public.card_views (viewer_id, deck_id, shown_id) where deck_id is not null;
create unique index if not exists card_views_legacy_once on public.card_views (viewer_id, shown_id, ((shown_at at time zone 'UTC')::date)) where deck_id is null;
create index if not exists card_views_shown_at_idx on public.card_views (shown_at);   -- retention

-- Marks "this viewer's cache was computed at <time> for these settings" (also when the cache is legitimately empty).
create table if not exists public.candidate_cache_meta (
  viewer_id   uuid primary key,
  computed_at timestamptz not null default now(),
  sig         text,
  n           int not null default 0
);
alter table public.candidate_cache_meta enable row level security;
revoke all on public.candidate_cache_meta from public, anon, authenticated;

-- Config the foundation did not carry (tunable without an app release). 'on conflict do nothing': an edited value is kept.
insert into public.deck_config (key, value) values
('deck_extra', jsonb_build_object(
  'boost_min_fit', 0.2,              -- a booster must fit the viewer at least this much to take a Boost slot
  'liked_you_min_photos', 2,         -- same quality bar the old like-back reveal used (2+ approved photos)
  'explore_fit_min', 0.3,            -- "good fit slightly outside the usual type": fit at least this, ranked 40%..70% of the viewer's fits
  'explore_band_top', 0.7,
  'fair_share_top_share', 0.4,       -- Fair share = viewer's top 40% by fit
  'no_photo_weight', 0.35,           -- a member without a live photo keeps the old weight 0.35 (shown further down, never in a special slot)
  'responsiveness_hours', 48,
  'reply_window_days', 30,
  'swipe_window_days', 30,
  'like_rate_min_swipes', 20,
  'cache_stale_hours', 36,
  'stats_stale_hours', 6,
  'placement_in_rank', true,         -- Gold 1.5 / Silver 1.25 (placement_weight) orders BEST FIT only; never part of mutual_fit, effort, Fair share or the floor
  'cache_score_cap', 1000,           -- at most this many survivors are scored per viewer when the cache is built (nearest / most recently active first)
  'cache_batch_size', 150,           -- viewers the cache job rebuilds per tick
  'cache_job_stale_hours', 20,
  'fresh_hours', 72,                 -- members this new (or just back after 14+ days away) are scored live and merged with the cached candidates
  'card_views_keep_days', 60, 'deck_builds_keep_days', 14,
  'legacy_views_per_day', 300,       -- log_card_views rows a viewer may add per day for the OLD deck (no deck id)
  'archived_fill', true))            -- last resort: when fewer than 50 active people exist, append archived members who pass every other hard rule
on conflict (key) do update set value = excluded.value || public.deck_config.value;   -- adds missing keys, keeps any edited value

-- 2) Indexes for the "last real activity" lookups and the stats jobs ---------------------------------------------------------
create index if not exists likes_liker_created_idx on public.likes (liker_id, created_at desc);
create index if not exists chats_sender_created_idx on public.chats (sender_id, created_at desc);

-- 3) Small helpers ---------------------------------------------------------------------------------------------------------------
-- Empty / "not_specified" answers count as missing.
create or replace function public.deck_clean(p_text text)
returns text language sql immutable security definer set search_path = '' as
$$ select nullif(nullif(lower(btrim(p_text)), ''), 'not_specified') $$;

-- great-circle distance in km (NULL when any coordinate is missing)
create or replace function public.deck_distance_km(lat1 double precision, lon1 double precision, lat2 double precision, lon2 double precision)
returns double precision language sql immutable security definer set search_path = '' as
$$
  select case when lat1 is null or lon1 is null or lat2 is null or lon2 is null then null
  else 12742.0 * asin(least(1.0, sqrt(power(sin(radians(lat2 - lat1) / 2), 2)
                                       + cos(radians(lat1)) * cos(radians(lat2)) * power(sin(radians(lon2 - lon1) / 2), 2)))) end
$$;

create or replace function public.deck_age_band(p_dob date)
returns text language sql stable security definer set search_path = '' as
$$
  select case when p_dob is null then 'na'
              when a < 25 then '18-24' when a < 30 then '25-29' when a < 35 then '30-34'
              when a < 40 then '35-39' when a < 50 then '40-49' else '50+' end
  from (select extract(year from age(current_date, p_dob))::int as a) s
$$;

-- Group = members seeking the same kind of person, in the same area (1 degree cell, ~110 km) and age band.
create or replace function public.deck_group_id(p public.profiles)
returns text language sql stable security definer set search_path = '' as
$$
  select coalesce(nullif(upper(btrim(p.country_code)), ''), '??') || ':'
      || coalesce(nullif(lower(btrim(p.preference)), ''), 'everyone') || ':'
      || case when p.latitude is not null and p.longitude is not null
              then round(p.latitude)::int::text || '/' || round(p.longitude)::int::text else 'x' end || ':'
      || public.deck_age_band(p.date_of_birth)
$$;

-- Active(c): today 1.0; 1-3 days 0.8; 4-7 days 0.5; 8-14 days 0.2 (config 'deck'.active_factor), 0 beyond. p_cfg = the 'deck' config
-- (pass it when calling in bulk so the config row is read once).
create or replace function public.deck_active_factor(p_last timestamptz, p_cfg jsonb default null)
returns numeric language plpgsql stable security definer set search_path = '' as
$$
declare
  d int;
  e jsonb;
begin
  if p_last is null then return 0; end if;
  d := greatest(0, floor(extract(epoch from (now() - p_last)) / 86400)::int);
  for e in select x from jsonb_array_elements(coalesce(p_cfg, public.deck_cfg('deck')) -> 'active_factor') x loop
    if d <= (e ->> 'max_days')::int then return (e ->> 'factor')::numeric; end if;
  end loop;
  return 0;
end;
$$;

-- Member-local calendar date / start of the member's local day (an unknown or missing time zone means UTC).
create or replace function public.deck_local_date(p_tz text)
returns date language plpgsql stable security definer set search_path = '' as
$$
begin
  return (now() at time zone coalesce(nullif(btrim(p_tz), ''), 'UTC'))::date;
exception when others then
  return (now() at time zone 'UTC')::date;
end;
$$;

create or replace function public.deck_local_date(p_user uuid)
returns date language sql stable security definer set search_path = '' as
$$ select public.deck_local_date((select p.timezone from public.profiles p where p.id = p_user)) $$;

create or replace function public.deck_local_day_start(p_tz text)
returns timestamptz language plpgsql stable security definer set search_path = '' as
$$
begin
  return date_trunc('day', now() at time zone coalesce(nullif(btrim(p_tz), ''), 'UTC')) at time zone coalesce(nullif(btrim(p_tz), ''), 'UTC');
exception when others then
  return date_trunc('day', now() at time zone 'UTC') at time zone 'UTC';
end;
$$;

-- Last REAL activity: the greatest of last login, last app open, last like / pass / message the member sent.
create or replace function public.deck_last_active(p_id uuid)
returns timestamptz language sql stable security definer set search_path = '' as
$$
  select coalesce(greatest(p.last_login_at, p.last_app_open_at,
                           (select max(l.created_at) from public.likes l where l.liker_id = p.id),
                           (select max(ps.passed_at) from public.passes ps where ps.passer_id = p.id),
                           (select max(c.created_at) from public.chats c where c.sender_id = p.id)),
                  p.created_at)
  from public.profiles p where p.id = p_id
$$;

-- A short fingerprint of everything that decides WHO may be shown (and how well they fit) for this viewer. When it changes, the
-- viewer's candidate cache is rebuilt ("after big setting changes").
create or replace function public.deck_settings_sig(v public.profiles, p_entitled text[])
returns text language sql stable security definer set search_path = '' as
$$
  select md5(concat_ws('|',
    coalesce(v.gender, ''), coalesce(v.preference, ''), coalesce(v.min_age, 0)::text, coalesce(v.max_age, 0)::text,
    coalesce(v.max_distance, v.distance_preference, 0)::text, coalesce(upper(btrim(v.country_code)), ''),
    coalesce(array_to_string(p_entitled, ','), ''), coalesce(round(v.latitude, 1)::text, ''), coalesce(round(v.longitude, 1)::text, ''),
    coalesce(v.relationship_intent, ''), coalesce(array_to_string(v.interests, ','), ''), coalesce(v.date_of_birth::text, '')))
$$;

-- jsonb [3,11,19] -> int[] (p_default when the config has no such list)
create or replace function public.deck_pos_array(p_arr jsonb, p_default int[] default '{}'::int[])
returns int[] language sql immutable security definer set search_path = '' as
$$
  select case when p_arr is null or jsonb_typeof(p_arr) <> 'array' then p_default
         else coalesce((select array_agg(t.x::int order by t.ord) from jsonb_array_elements_text(p_arr) with ordinality t(x, ord)), '{}'::int[]) end
$$;

-- The SAFE card profile: exactly the columns the app's toPotentialMatch needs. Never email, face_descriptor, notification,
-- login-count or subscription data.
create or replace function public.deck_safe_profile(p public.profiles)
returns jsonb language sql stable security definer set search_path = '' as
$$
  select jsonb_build_object(
    'id', p.id, 'first_name', p.first_name, 'last_name', p.last_name, 'bio', p.bio, 'city', p.city, 'country', p.country,
    'country_code', p.country_code, 'occupation', p.occupation, 'education_level', p.education_level, 'date_of_birth', p.date_of_birth,
    'interests', p.interests, 'favorites', p.favorites, 'gender', p.gender, 'preference', p.preference,
    'max_distance', p.max_distance, 'distance_preference', p.distance_preference, 'is_verified', p.is_verified,
    'latitude', p.latitude, 'longitude', p.longitude, 'fun_fact', p.fun_fact, 'perfect_first_date', p.perfect_first_date,
    'last_googled', p.last_googled, 'relationship_intent', p.relationship_intent, 'smoking', p.smoking, 'drinking', p.drinking,
    'exercise_level', p.exercise_level, 'sleeping_schedule', p.sleeping_schedule, 'introvert_extrovert', p.introvert_extrovert,
    'spontaneous_planner', p.spontaneous_planner, 'messy_organized', p.messy_organized, 'adinkra_symbols', p.adinkra_symbols,
    'created_at', p.created_at, 'last_login_at', p.last_login_at, 'current_streak', p.current_streak, 'height_cm', p.height_cm,
    'languages', p.languages, 'family_plans', p.family_plans, 'communication_style', p.communication_style,
    'love_style', p.love_style, 'pets', p.pets, 'social_media', p.social_media)
$$;

-- Nothing in this file is callable from the app.
do $$
declare f text;
begin
  foreach f in array array[
    'public.deck_clean(text)', 'public.deck_distance_km(double precision,double precision,double precision,double precision)',
    'public.deck_age_band(date)', 'public.deck_group_id(public.profiles)', 'public.deck_active_factor(timestamptz,jsonb)',
    'public.deck_local_date(text)', 'public.deck_local_date(uuid)', 'public.deck_local_day_start(text)', 'public.deck_last_active(uuid)',
    'public.deck_settings_sig(public.profiles,text[])', 'public.deck_pos_array(jsonb,integer[])', 'public.deck_safe_profile(public.profiles)']
  loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
  end loop;
end $$;

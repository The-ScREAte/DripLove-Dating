-- Applied 2026-11-29 after rolled-back tests (free, Premium, Premium ended; Circle).
--
-- Unlocked countries: the server is now the authority, and Circle rows get the same fair order as the DripCheck deck.
--
-- Before (proved in a rolled-back test, see the agent report):
--   * profiles.unlocked_countries could be written by anyone - a free member could save 6 countries (their own
--     included) straight to the table;
--   * get_random_discover_profiles / get_circle_category_profiles returned whatever countries the app asked for, so
--     a free member (or one whose Premium had ended) who asked for US+GH+NG got GH and NG people;
--   * every Circle row was ordered by the one shared profiles.feed_random_weight: all viewers of a circle saw the
--     same first people on a given day.
--
-- Now:
--   1. entitled_country_codes(user): home country, plus - only while Premium - up to 3 unlocked countries
--      (real 2-letter codes, no duplicates, never the home country). One definition used everywhere below.
--   2. A trigger on profiles keeps the stored list honest: a non-Premium member cannot change it (the old list is
--      kept untouched, so it is back if they re-subscribe; it is simply not used while they are free); a Premium
--      member's list is trimmed to 3 valid codes. It never raises, so profile saves from every installed app
--      version (they all send unlocked_countries with the rest of the profile) keep working.
--   3. The deck and Circle functions only return people from entitled countries. Same parameters, same return
--      type: installed app versions are unaffected (they already send only what the member is entitled to).
--   4. Circle rows: per-viewer daily random order, lifted for less-seen and recently active people.
-- Not changed: tile COUNTS (count_circle_profiles / count_circle_verified_profiles) - the locked tiles
-- deliberately show app-wide totals as a teaser.

-- ---------------------------------------------------------------- 1. one definition of "countries I may see"
create or replace function public.entitled_country_codes(p_user uuid)
returns text[]
language sql
stable security definer
set search_path to ''
as $$
  select case
           when h.home is null then '{}'::text[]
           when not public._is_premium_now(p_user) then array[h.home]
           else array[h.home] || coalesce((
                  select array_agg(t.c order by t.o)
                  from (select s.c, min(s.o) as o
                        from (select upper(btrim(x)) as c, o from unnest(h.unlocked) with ordinality u(x, o)) s
                        where s.c ~ '^[A-Z]{2}$' and s.c <> h.home
                        group by s.c
                        order by min(s.o)
                        limit 3) t), '{}'::text[])
         end
  from (select nullif(upper(btrim(p.country_code)), '') as home,
               coalesce(p.unlocked_countries, '{}'::text[]) as unlocked
        from public.profiles p where p.id = p_user) h;
$$;
revoke all on function public.entitled_country_codes(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------- 2. the stored list
create or replace function public.profile_unlocked_countries_guard()
returns trigger
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_home text := nullif(upper(btrim(coalesce(new.country_code, ''))), '');
begin
  if tg_op = 'UPDATE'
     and new.unlocked_countries is not distinct from old.unlocked_countries
     and new.country_code is not distinct from old.country_code then
    return new;
  end if;
  -- service role / cron / SQL editor are trusted, and so are admins (the admin panel edits a member's countries)
  if auth.role() is null or auth.role() not in ('anon', 'authenticated') then
    return new;
  end if;
  if exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin is true) then
    return new;
  end if;

  if not public._is_premium_now(new.id) then
    -- not Premium: the list cannot be changed. No error (older app versions send it with every profile save).
    new.unlocked_countries := case when tg_op = 'UPDATE' then old.unlocked_countries else '{}'::text[] end;
    return new;
  end if;

  -- Premium: at most 3, real 2-letter codes, no duplicates, never the home country
  new.unlocked_countries := coalesce((
    select array_agg(t.c order by t.o)
    from (select s.c, min(s.o) as o
          from (select upper(btrim(x)) as c, o
                from unnest(coalesce(new.unlocked_countries, '{}'::text[])) with ordinality u(x, o)) s
          where s.c ~ '^[A-Z]{2}$' and s.c is distinct from v_home
          group by s.c
          order by min(s.o)
          limit 3) t), '{}'::text[]);
  return new;
end;
$$;
revoke all on function public.profile_unlocked_countries_guard() from public, anon, authenticated;

drop trigger if exists ac_profile_unlocked_countries_guard on public.profiles;
-- "ac_": after aa_protect_profile_privileged_columns and ab_fill_missing_profile_coordinates (which may fill country_code)
create trigger ac_profile_unlocked_countries_guard
  before insert or update of unlocked_countries, country_code on public.profiles
  for each row execute function public.profile_unlocked_countries_guard();

-- ---------------------------------------------------------------- 3. DripCheck deck (live definition + country gate)
CREATE OR REPLACE FUNCTION public.get_random_discover_profiles(p_country_codes text[], p_allowed_genders text[], p_archived boolean, p_excluded_ids uuid[] DEFAULT '{}'::uuid[], p_limit integer DEFAULT 100, p_lat double precision DEFAULT NULL::double precision, p_lon double precision DEFAULT NULL::double precision, p_radius_degrees double precision DEFAULT NULL::double precision, p_allowed_ids uuid[] DEFAULT NULL::uuid[])
 RETURNS SETOF profiles
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  with viewer as materialized (
    select v.id,
           upper(trim(v.country_code)) as home,
           coalesce(p_lat, v.latitude::double precision) as lat,
           coalesce(p_lon, v.longitude::double precision) as lon
    from public.profiles v
    where v.id = auth.uid()
  ),
  codes as materialized (
    -- The server decides which countries this member may see: their home country, plus (Premium only) up to
    -- 3 unlocked countries. Anything else the app asks for is ignored. Callers without an app session
    -- (service role, SQL editor) are not restricted.
    select case
             when coalesce(auth.role(), '') not in ('anon', 'authenticated') then p_country_codes
             else coalesce((select array_agg(c) from unnest(p_country_codes) c
                            where upper(btrim(c)) = any (coalesce(public.entitled_country_codes(auth.uid()), '{}'::text[]))),
                           '{}'::text[])
           end as list
  ),
  ex as materialized (
    select distinct x as id from unnest(coalesce(p_excluded_ids, '{}'::uuid[])) x
  ),
  live_boosted as materialized (
    select p as prof, p.id, p.feed_random_weight as weight
    from (select distinct on (pb.user_id) pb.user_id, pb.kind
          from public.profile_boosts pb
          where pb.ends_at > now() and pb.started_at <= now()
          order by pb.user_id, pb.ends_at desc) lb
    join public.profiles p on p.id = lb.user_id
    cross join viewer vw
    where p.country_code = any((select c.list from codes c)::text[])
      and p.gender = any(p_allowed_genders)
      and p.account_status = 'active'
      and p.is_admin = false
      and p.is_archived = p_archived
      and not exists (select 1 from ex where ex.id = p.id)
      and (p_allowed_ids is null or p.id = any(p_allowed_ids))
      and (
        p_lat is null or p_lon is null or p_radius_degrees is null
        or (
          p.latitude between p_lat - p_radius_degrees and p_lat + p_radius_degrees
          and p.longitude between p_lon - p_radius_degrees and p_lon + p_radius_degrees
        )
      )
      -- free booster: viewers in their own country; premium: also their selected countries
      and (upper(p.country_code) = vw.home
           or (lb.kind = 'premium'
               and exists (select 1 from unnest(p.unlocked_countries) uc where upper(trim(uc)) = vw.home)))
    order by p.feed_random_weight
    limit greatest(1, p_limit / 2)
  ),
  pool as materialized (
    select p as prof, p.id,
           p.latitude::double precision as lat,
           p.longitude::double precision as lon,
           coalesce(p.last_login_at, p.created_at) as last_seen
    from public.profiles p
    where p.country_code = any((select c.list from codes c)::text[])
      and p.gender = any(p_allowed_genders)
      and p.account_status = 'active'
      and p.is_admin = false
      and p.is_archived = p_archived
      and not exists (select 1 from ex where ex.id = p.id)
      and not exists (select 1 from live_boosted lb where lb.id = p.id)
      and (p_allowed_ids is null or p.id = any(p_allowed_ids))
      and (
        p_lat is null or p_lon is null or p_radius_degrees is null
        or (
          p.latitude between p_lat - p_radius_degrees and p_lat + p_radius_degrees
          and p.longitude between p_lon - p_radius_degrees and p_lon + p_radius_degrees
        )
      )
  ),
  scored as (
    select pl.prof,
           -- fixed per (viewer, person, day), in (0,1)
           (( ('x' || substr(md5(coalesce((select vw.id::text from viewer vw), 'anon') || ':' || pl.id::text || ':' || current_date::text), 1, 12))::bit(48)::bigint
              + 0.5) / 281474976710656.0) as u,
           (
             -- distance
             (select case
                       when vw.lat is null or vw.lon is null or pl.lat is null or pl.lon is null then 0.5
                       else greatest(0.2, 1.0 / (1.0 + (6371.0 * acos(least(1.0, greatest(-1.0,
                              cos(radians(vw.lat)) * cos(radians(pl.lat)) * cos(radians(pl.lon) - radians(vw.lon))
                              + sin(radians(vw.lat)) * sin(radians(pl.lat)))))) / 25.0))
                     end
              from (select 1) one left join viewer vw on true)
             -- exposure: the less someone has been seen, the higher they come
             * coalesce((select case when pe.swipes_30d = 0 then 1.5
                                     when pe.swipes_30d < 10 then 1.25
                                     when pe.swipes_30d < 40 then 1.0
                                     else 0.85 end
                         from public.profile_exposure pe where pe.profile_id = pl.id), 1.5)
             -- activity
             * case when pl.last_seen > now() - interval '3 days' then 1.0
                    when pl.last_seen > now() - interval '14 days' then 0.8
                    when pl.last_seen > now() - interval '60 days' then 0.6
                    else 0.45 end
             -- admin feed boost
             * case when exists (select 1 from public.feed_boosts fb
                                 where fb.user_id = pl.id and fb.boost_until > now() and fb.reason = 'admin')
                    then 2.5 else 1.0 end
           ) as w
    from pool pl
  )
  select (picked.prof).*
  from (
    select lb.prof, 0 as tier, -lb.weight as k
    from live_boosted lb
    union all
    select s.prof, 1, ln(s.u) / s.w
    from scored s
  ) picked
  order by picked.tier, picked.k desc
  limit p_limit;
$function$;

-- ---------------------------------------------------------------- 4. Circle rows (live definitions + country gate + fair order)
CREATE OR REPLACE FUNCTION public.get_circle_category_profiles(p_country_codes text[], p_allowed_genders text[], p_viewer_gender text, p_excluded_ids uuid[] DEFAULT '{}'::uuid[], p_limit integer DEFAULT 60, p_relationship_intent text DEFAULT NULL::text, p_family_plans text[] DEFAULT NULL::text[], p_is_verified boolean DEFAULT NULL::boolean, p_interest text DEFAULT NULL::text, p_has_music boolean DEFAULT NULL::boolean, p_has_social_media boolean DEFAULT NULL::boolean, p_has_pets boolean DEFAULT NULL::boolean)
 RETURNS SETOF profiles
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT p.*
  FROM public.profiles p
  WHERE p.country_code = ANY(p_country_codes)
    -- server authority on countries (see get_random_discover_profiles): home + (Premium) up to 3 unlocked
    AND (coalesce(auth.role(), '') NOT IN ('anon', 'authenticated')
         OR upper(btrim(p.country_code)) = ANY ((SELECT coalesce(public.entitled_country_codes(auth.uid()), '{}'::text[]))::text[]))
    AND p.gender = ANY(p_allowed_genders)
    AND p.account_status = 'active'
    AND p.is_admin = false
    AND NOT (p.id = ANY(COALESCE(p_excluded_ids, ARRAY[]::uuid[])))
    -- Reciprocal preference: p_allowed_genders above already covers "genders
    -- the viewer is interested in" - this covers the other direction, "this
    -- profile is open to the viewer's own gender."
    AND (p.preference = p_viewer_gender OR p.preference = 'everyone')
    AND (p_relationship_intent IS NULL OR p.relationship_intent = p_relationship_intent)
    AND (p_family_plans IS NULL OR p.family_plans = ANY(p_family_plans))
    AND (p_is_verified IS NULL OR public.is_circle_verified_profile(p) = p_is_verified)
    AND (p_interest IS NULL OR p.interests @> ARRAY[p_interest])
    AND (
      p_has_music IS NULL
      OR (COALESCE(p.favorites, '[]'::jsonb) @> '[{"category":"Music"}]'::jsonb) = p_has_music
    )
    AND (
      p_has_social_media IS NULL
      OR (p.social_media IS NOT NULL AND btrim(p.social_media) <> '') = p_has_social_media
    )
    AND (
      p_has_pets IS NULL
      OR (p.pets IS NOT NULL AND array_length(p.pets, 1) > 0) = p_has_pets
    )
  -- Fair order (same idea as the DripCheck deck, 20261128233000): every viewer gets their own random order that
  -- stays put for the day (so paging by p_excluded_ids continues it), less-seen and recently active people come
  -- up more often. Before, everyone was ordered by the one shared profiles.feed_random_weight, so on a given day
  -- every viewer of a circle saw the same first people and the rest were never reached.
  ORDER BY ln(( ('x' || substr(md5(coalesce(auth.uid()::text, 'anon') || ':circle:' || p.id::text || ':' || current_date::text), 1, 12))::bit(48)::bigint
                + 0.5) / 281474976710656.0)
           / (
             coalesce((select case when pe.swipes_30d = 0 then 1.5
                                   when pe.swipes_30d < 10 then 1.25
                                   when pe.swipes_30d < 40 then 1.0
                                   else 0.85 end
                       from public.profile_exposure pe where pe.profile_id = p.id), 1.5)
             * case when coalesce(p.last_login_at, p.created_at) > now() - interval '3 days' then 1.0
                    when coalesce(p.last_login_at, p.created_at) > now() - interval '14 days' then 0.8
                    when coalesce(p.last_login_at, p.created_at) > now() - interval '60 days' then 0.6
                    else 0.45 end
           ) DESC
  LIMIT p_limit;
$function$;

CREATE OR REPLACE FUNCTION public.get_circle_category_profiles(p_country_codes text[], p_allowed_genders text[], p_viewer_gender text, p_excluded_ids uuid[] DEFAULT '{}'::uuid[], p_limit integer DEFAULT 60, p_relationship_intent text DEFAULT NULL::text, p_family_plans text[] DEFAULT NULL::text[], p_is_verified boolean DEFAULT NULL::boolean, p_interest text DEFAULT NULL::text, p_has_music boolean DEFAULT NULL::boolean, p_has_social_media boolean DEFAULT NULL::boolean, p_has_pets boolean DEFAULT NULL::boolean, p_archived boolean DEFAULT false, p_lat double precision DEFAULT NULL::double precision, p_lon double precision DEFAULT NULL::double precision, p_radius_degrees double precision DEFAULT NULL::double precision)
 RETURNS SETOF profiles
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT p.*
  FROM public.profiles p
  WHERE p.country_code = ANY(p_country_codes)
    -- server authority on countries (see get_random_discover_profiles): home + (Premium) up to 3 unlocked
    AND (coalesce(auth.role(), '') NOT IN ('anon', 'authenticated')
         OR upper(btrim(p.country_code)) = ANY ((SELECT coalesce(public.entitled_country_codes(auth.uid()), '{}'::text[]))::text[]))
    AND p.gender = ANY(p_allowed_genders)
    AND p.account_status = 'active'
    AND p.is_admin = false
    AND p.is_archived = p_archived
    AND NOT (p.id = ANY(COALESCE(p_excluded_ids, ARRAY[]::uuid[])))
    AND (p.preference = p_viewer_gender OR p.preference = 'everyone')
    AND (p_relationship_intent IS NULL OR p.relationship_intent = p_relationship_intent)
    AND (p_family_plans IS NULL OR p.family_plans = ANY(p_family_plans))
    AND (p_is_verified IS NULL OR public.is_circle_verified_profile(p) = p_is_verified)
    AND (p_interest IS NULL OR p.interests @> ARRAY[p_interest])
    AND (
      p_has_music IS NULL
      OR (COALESCE(p.favorites, '[]'::jsonb) @> '[{"category":"Music"}]'::jsonb) = p_has_music
    )
    AND (
      p_has_social_media IS NULL
      OR (p.social_media IS NOT NULL AND btrim(p.social_media) <> '') = p_has_social_media
    )
    AND (
      p_has_pets IS NULL
      OR (p.pets IS NOT NULL AND array_length(p.pets, 1) > 0) = p_has_pets
    )
    AND (
      p_lat IS NULL OR p_lon IS NULL OR p_radius_degrees IS NULL
      OR (
        p.latitude BETWEEN p_lat - p_radius_degrees AND p_lat + p_radius_degrees
        AND p.longitude BETWEEN p_lon - p_radius_degrees AND p_lon + p_radius_degrees
      )
    )
  -- Fair order (same idea as the DripCheck deck, 20261128233000): every viewer gets their own random order that
  -- stays put for the day (so paging by p_excluded_ids continues it), less-seen and recently active people come
  -- up more often. Before, everyone was ordered by the one shared profiles.feed_random_weight, so on a given day
  -- every viewer of a circle saw the same first people and the rest were never reached.
  ORDER BY ln(( ('x' || substr(md5(coalesce(auth.uid()::text, 'anon') || ':circle:' || p.id::text || ':' || current_date::text), 1, 12))::bit(48)::bigint
                + 0.5) / 281474976710656.0)
           / (
             coalesce((select case when pe.swipes_30d = 0 then 1.5
                                   when pe.swipes_30d < 10 then 1.25
                                   when pe.swipes_30d < 40 then 1.0
                                   else 0.85 end
                       from public.profile_exposure pe where pe.profile_id = p.id), 1.5)
             * case when coalesce(p.last_login_at, p.created_at) > now() - interval '3 days' then 1.0
                    when coalesce(p.last_login_at, p.created_at) > now() - interval '14 days' then 0.8
                    when coalesce(p.last_login_at, p.created_at) > now() - interval '60 days' then 0.6
                    else 0.45 end
           ) DESC
  LIMIT p_limit;
$function$;

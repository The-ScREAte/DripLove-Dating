-- APPLIED 2026-12-02 after owner approval
--
-- Archived members: two tiers, and photos first (owner, 2026-12-01: "For archived users we need to classify them.
-- Let's have those who are really old and those who are recent. And out of these two categories, during injections
-- we inject more of those with images than those without.").
--
-- Archived = profiles.is_archived (inactive 30+ days, set nightly by auto_archive_inactive_users). They are still
-- mixed into DripCheck (For You top-up, Sign Match, My Energy), the Circle category decks and the daily picks so
-- decks never run dry. Active members keep exactly the place they had; only the ORDER AMONG ARCHIVED changes:
--
--   tier 0  active member                                  (unchanged, always ahead of archived as before)
--   tier 1  archived, RECENT, with an approved photo
--   tier 2  archived, REALLY OLD, with an approved photo
--   tier 3  archived, RECENT, no approved photo            (only to fill)
--   tier 4  archived, REALLY OLD, no approved photo        (only to fill)
--
--   "approved photo" = a user_images row with is_approved and image_order <> -1 (exactly what the deck shows;
--                       partial index idx_user_images_user_approved_visible covers it).
--   "recent"          = last activity within public.archived_recent_window() (120 days). Last activity =
--                       greatest(last_app_open_at, last_login_at, last_streak_date), else created_at. Push-token
--                       heartbeats were checked too: at 120 days they change nobody's tier (0 of 5,055), so they
--                       are left out and the tier costs nothing to compute.
--
-- Why 120 days (data on 2026-12-01, 5,055 archived): inactivity is two clear groups - 436 people inactive 30-90
-- days (archived Aug-Oct 2026) and ~4,300 inactive 225-405 days (the Dec 2025 - Feb 2026 signups) - with a near-empty
-- trough between (17-19 people per 15 days at 90-150 days). 120 days sits in the middle of that trough, so the split
-- matches the real groups and hardly anyone flips tier from one day to the next: 478 recent (451 with a photo),
-- 4,577 really old (4,243 with a photo). Tune it in ONE place: public.archived_recent_window().
--
-- Where the order is applied:
--   get_random_discover_profiles  every deck/Circle-pool query with p_archived = true now returns tier 1, 2, 3, 4 in
--                                 that order (within a tier: the same fair per-viewer order as before). The app
--                                 keeps the server order and takes the first N for its ~10% archived mix-in, so
--                                 photo-less people only appear when there are not enough archived people with photos.
--                                 Active calls (p_archived = false) are unchanged: every row is tier 0.
--   get_circle_category_profiles  (the 16-argument version the app uses) same for its archived top-up page.
--   get_sign_match_pool /         rank: closeness score first exactly as before, then active before archived,
--   get_energy_match_pool         recent before old, then nearest; archived people WITHOUT a photo are moved to the
--                                 very end of the list. They now also return each person's tier so the app can keep
--                                 photo-less archived people last inside a tab (rankByCategoryPool).
--   compute_recommendation_picks  already only picks people with a photo; a really old archived member now gets a
--                                 slightly bigger penalty (-0.4) than a recent one (-0.3, as before).
--
-- Speed (EXPLAIN ANALYZE medians, old and new versions run side by side inside rolled-back transactions,
-- 2026-12-01; "GH" = a Ghana viewer, the largest archived pool):
--   * get_sign_match_pool / get_energy_match_pool called entitled_country_codes() once PER ROW (the codes CTE was
--     inlined into the WHERE clause): ~270-300 ms per call. It is now MATERIALIZED (one call): 8-29 ms.
--   * get_random_discover_profiles expanded every candidate's whole profile row before sorting ((picked.prof).*).
--     It now sorts ids and reads only the rows it returns, which more than pays for the photo check:
--     archived deck 38 -> 24 ms (GH), 9.4 -> 7.7 ms (US); active deck 4.0 -> 4.2 ms (same rows, same order).
--   * get_circle_category_profiles: same "ids first" shape, and the viewer id / role are read once per call instead
--     of once per row: archived page 20.0 -> 18.7 ms (GH), 4.9 -> 5.2 ms (US); active page 2.1 -> 2.5 ms.
--   No new index or cached column is needed: the photo check is one probe of the existing partial index
--   idx_user_images_user_approved_visible per archived candidate, and recency uses profile columns only.
--
-- Not changed (they only EXCLUDE archived, or only count): find_matches_by_location, count_circle_profiles,
-- count_circle_verified_profiles, get_my_daily_picks, get_smart_suggestion, send_smart_suggestions,
-- send_recommendation_notifications, send_reengagement_notifications, undecided_likers,
-- auto_archive_inactive_users, and the legacy 12-argument get_circle_category_profiles (no archived split at all;
-- the current app calls the 16-argument one).

-- 1. The one setting -------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.archived_recent_window()
 RETURNS interval
 LANGUAGE sql
 IMMUTABLE PARALLEL SAFE
 SET search_path TO ''
AS $function$
  -- Archived members active within this window are "recent", the rest "really old". See the migration header.
  SELECT interval '120 days';
$function$;

COMMENT ON FUNCTION public.archived_recent_window() IS
  'Archived members whose last activity is within this window are the "recent" tier (shown before "really old" ones). Single tuning point for archived ordering.';

REVOKE ALL ON FUNCTION public.archived_recent_window() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.archived_recent_window() TO authenticated, service_role;

-- 2. DripCheck deck (and Circle pool): archived rows in tier order ------------------------------------------------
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
    select p.id, p.feed_random_weight as weight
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
    select p.id,
           p.latitude::double precision as lat,
           p.longitude::double precision as lon,
           coalesce(p.last_login_at, p.created_at) as last_seen,
           -- 0 for active members (their order is untouched); archived: 1 recent + photo, 2 old + photo,
           -- 3 recent without photo, 4 old without photo (see public.archived_recent_window()).
           case when not p.is_archived then 0
                else case when exists (select 1 from public.user_images ui
                                       where ui.user_id = p.id and ui.is_approved = true and ui.image_order <> -1)
                          then 1 else 3 end
                     + case when coalesce(greatest(p.last_app_open_at, p.last_login_at,
                                                   p.last_streak_date::timestamp at time zone 'UTC'),
                                          p.created_at) >= now() - (select public.archived_recent_window())
                            then 0 else 1 end
           end as archived_tier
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
    select pl.id,
           pl.archived_tier,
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
  ),
  -- Pick the ids first and read the full profile only for the rows returned (the whole row of every candidate
  -- used to be expanded before sorting).
  picked as materialized (
    select x.id, x.tier, x.archived_tier, x.k
    from (
      select lb.id, 0 as tier, 0 as archived_tier, -lb.weight as k
      from live_boosted lb
      union all
      select s.id, 1, s.archived_tier, ln(s.u) / s.w
      from scored s
    ) x
    order by x.tier, x.archived_tier, x.k desc
    limit p_limit
  )
  select p.*
  from picked
  cross join lateral (select pr.* from public.profiles pr where pr.id = picked.id) p
  order by picked.tier, picked.archived_tier, picked.k desc;
$function$;

-- 3. Circle category decks: the archived top-up page in tier order --------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_circle_category_profiles(p_country_codes text[], p_allowed_genders text[], p_viewer_gender text, p_excluded_ids uuid[] DEFAULT '{}'::uuid[], p_limit integer DEFAULT 60, p_relationship_intent text DEFAULT NULL::text, p_family_plans text[] DEFAULT NULL::text[], p_is_verified boolean DEFAULT NULL::boolean, p_interest text DEFAULT NULL::text, p_has_music boolean DEFAULT NULL::boolean, p_has_social_media boolean DEFAULT NULL::boolean, p_has_pets boolean DEFAULT NULL::boolean, p_archived boolean DEFAULT false, p_lat double precision DEFAULT NULL::double precision, p_lon double precision DEFAULT NULL::double precision, p_radius_degrees double precision DEFAULT NULL::double precision)
 RETURNS SETOF profiles
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  -- Pick the page (ids + sort keys) first, then read the full rows of just those people.
  SELECT p.*
  FROM (
    SELECT p.id,
           -- Archived page: 1 recent + photo, 2 old + photo, 3 recent without photo, 4 old without photo
           -- (see public.archived_recent_window()). Active page: always 0, so its order is untouched.
           CASE WHEN NOT p.is_archived THEN 0
                ELSE CASE WHEN EXISTS (SELECT 1 FROM public.user_images ui
                                       WHERE ui.user_id = p.id AND ui.is_approved = true AND ui.image_order <> -1)
                          THEN 1 ELSE 3 END
                     + CASE WHEN coalesce(greatest(p.last_app_open_at, p.last_login_at,
                                                   p.last_streak_date::timestamp AT TIME ZONE 'UTC'),
                                          p.created_at) >= now() - (SELECT public.archived_recent_window())
                            THEN 0 ELSE 1 END
           END AS archived_tier,
           -- Fair order (same idea as the DripCheck deck, 20261128233000): every viewer gets their own random order
           -- that stays put for the day (so paging by p_excluded_ids continues it), less-seen and recently active
           -- people come up more often. (The viewer id and role are now read once per call instead of once per row.)
           ln(( ('x' || substr(md5((SELECT coalesce(auth.uid()::text, 'anon')) || ':circle:' || p.id::text || ':' || current_date::text), 1, 12))::bit(48)::bigint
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
           ) AS k
    FROM public.profiles p
    WHERE p.country_code = ANY(p_country_codes)
      -- server authority on countries (see get_random_discover_profiles): home + (Premium) up to 3 unlocked
      AND ((SELECT coalesce(auth.role(), '')) NOT IN ('anon', 'authenticated')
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
    ORDER BY 2, 3 DESC
    LIMIT p_limit
  ) picked
  JOIN public.profiles p ON p.id = picked.id
  ORDER BY picked.archived_tier, picked.k DESC;
$function$;

-- 4. Match tabs: closeness first as before, photo-less archived last, and the tier returned -----------------------
-- New result column (tier), so each function is dropped and recreated; same arguments, same grants. Older app
-- builds read only id and score and are unaffected.
DROP FUNCTION IF EXISTS public.get_sign_match_pool(text[], integer[], text[], integer, integer, integer);

CREATE FUNCTION public.get_sign_match_pool(
  p_signs text[],
  p_scores integer[],
  p_allowed_genders text[],
  p_limit integer DEFAULT 2000,
  p_default_score integer DEFAULT 40,
  p_nosign_score integer DEFAULT 30
)
 RETURNS TABLE(id uuid, score integer, tier smallint)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  WITH viewer AS (
    SELECT v.id, v.latitude::double precision AS lat, v.longitude::double precision AS lon
    FROM public.profiles v
    WHERE v.id = auth.uid()
  ),
  -- MATERIALIZED: computed once. Inlined, entitled_country_codes() ran once per profile (~0.8 s per call).
  codes AS MATERIALIZED (
    SELECT coalesce(public.entitled_country_codes(auth.uid()), '{}'::text[]) AS list
  ),
  cand AS (
    SELECT p.id,
           -- 0 active; archived: 1 recent + photo, 2 old + photo, 3 recent no photo, 4 old no photo
           (CASE WHEN NOT p.is_archived THEN 0
                 ELSE CASE WHEN EXISTS (SELECT 1 FROM public.user_images ui
                                        WHERE ui.user_id = p.id AND ui.is_approved = true AND ui.image_order <> -1)
                           THEN 1 ELSE 3 END
                      + CASE WHEN coalesce(greatest(p.last_app_open_at, p.last_login_at,
                                                    p.last_streak_date::timestamp AT TIME ZONE 'UTC'),
                                           p.created_at) >= now() - (SELECT public.archived_recent_window())
                             THEN 0 ELSE 1 END
            END)::smallint AS tier,
           nullif(btrim(coalesce(p.adinkra_symbols[1], '')), '') AS sign,
           CASE WHEN vw.lat IS NULL OR vw.lon IS NULL OR p.latitude IS NULL OR p.longitude IS NULL THEN 1e9
                ELSE power(p.latitude::double precision - vw.lat, 2)
                     + power((p.longitude::double precision - vw.lon) * cos(radians(vw.lat)), 2)
           END AS d2
    FROM public.profiles p
    CROSS JOIN viewer vw
    CROSS JOIN codes c
    WHERE p.id <> vw.id
      AND p.account_status = 'active'
      AND p.is_admin = false
      AND p.gender = ANY (p_allowed_genders)
      AND upper(btrim(p.country_code)) = ANY (c.list)
  ),
  scored AS (
    SELECT cand.id, cand.tier, cand.d2,
           CASE WHEN cand.sign IS NULL THEN coalesce(p_nosign_score, 30)
                ELSE coalesce(p_scores[array_position(p_signs, cand.sign)], p_default_score, 40) END AS score
    FROM cand
  )
  SELECT s.id, s.score, s.tier
  FROM scored s
  ORDER BY (s.tier >= 3), s.score DESC, s.tier, s.d2
  LIMIT least(greatest(coalesce(p_limit, 2000), 1), 3000);
$function$;

REVOKE ALL ON FUNCTION public.get_sign_match_pool(text[], integer[], text[], integer, integer, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_sign_match_pool(text[], integer[], text[], integer, integer, integer) TO authenticated, service_role;

DROP FUNCTION IF EXISTS public.get_energy_match_pool(text[], integer);

CREATE FUNCTION public.get_energy_match_pool(p_allowed_genders text[], p_limit integer DEFAULT 2000)
 RETURNS TABLE(id uuid, score integer, tier smallint)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  WITH viewer AS (
    SELECT v.id, v.latitude::double precision AS lat, v.longitude::double precision AS lon,
           CASE lower(btrim(coalesce(v.relationship_intent, '')))
             WHEN 'long-term' THEN 'serious' WHEN 'not-sure' THEN 'open_to_anything'
             ELSE lower(btrim(coalesce(v.relationship_intent, ''))) END AS goal,
           (v.introvert_extrovert IS NOT NULL AND v.spontaneous_planner IS NOT NULL AND v.messy_organized IS NOT NULL
            AND NOT (v.introvert_extrovert = 50 AND v.spontaneous_planner = 50 AND v.messy_organized = 50)) AS has_p,
           v.introvert_extrovert AS ie, v.spontaneous_planner AS sp, v.messy_organized AS mo,
           coalesce(v.communication_style, '{}'::text[]) AS cs, coalesce(v.love_style, '{}'::text[]) AS ls
    FROM public.profiles v
    WHERE v.id = auth.uid()
  ),
  -- MATERIALIZED: computed once. Inlined, entitled_country_codes() ran once per profile (~0.8 s per call).
  codes AS MATERIALIZED (
    SELECT coalesce(public.entitled_country_codes(auth.uid()), '{}'::text[]) AS list
  ),
  cand AS (
    SELECT p.id,
           -- 0 active; archived: 1 recent + photo, 2 old + photo, 3 recent no photo, 4 old no photo
           (CASE WHEN NOT p.is_archived THEN 0
                 ELSE CASE WHEN EXISTS (SELECT 1 FROM public.user_images ui
                                        WHERE ui.user_id = p.id AND ui.is_approved = true AND ui.image_order <> -1)
                           THEN 1 ELSE 3 END
                      + CASE WHEN coalesce(greatest(p.last_app_open_at, p.last_login_at,
                                                    p.last_streak_date::timestamp AT TIME ZONE 'UTC'),
                                           p.created_at) >= now() - (SELECT public.archived_recent_window())
                             THEN 0 ELSE 1 END
            END)::smallint AS tier,
           CASE lower(btrim(coalesce(p.relationship_intent, '')))
             WHEN 'long-term' THEN 'serious' WHEN 'not-sure' THEN 'open_to_anything'
             ELSE lower(btrim(coalesce(p.relationship_intent, ''))) END AS goal,
           (p.introvert_extrovert IS NOT NULL AND p.spontaneous_planner IS NOT NULL AND p.messy_organized IS NOT NULL
            AND NOT (p.introvert_extrovert = 50 AND p.spontaneous_planner = 50 AND p.messy_organized = 50)) AS has_p,
           p.introvert_extrovert AS ie, p.spontaneous_planner AS sp, p.messy_organized AS mo,
           coalesce(p.communication_style, '{}'::text[]) AS cs, coalesce(p.love_style, '{}'::text[]) AS ls,
           CASE WHEN vw.lat IS NULL OR vw.lon IS NULL OR p.latitude IS NULL OR p.longitude IS NULL THEN 1e9
                ELSE power(p.latitude::double precision - vw.lat, 2)
                     + power((p.longitude::double precision - vw.lon) * cos(radians(vw.lat)), 2)
           END AS d2
    FROM public.profiles p
    CROSS JOIN viewer vw
    CROSS JOIN codes c
    WHERE p.id <> vw.id
      AND p.account_status = 'active'
      AND p.is_admin = false
      AND p.gender = ANY (p_allowed_genders)
      AND upper(btrim(p.country_code)) = ANY (c.list)
  ),
  scored AS (
    SELECT cand.id, cand.tier, cand.d2,
           CASE
             WHEN vw.goal NOT IN ('serious', 'casual', 'open_to_anything') THEN 30
             WHEN cand.goal = vw.goal THEN 40
             WHEN cand.goal = 'open_to_anything' OR vw.goal = 'open_to_anything' THEN 30
             WHEN cand.goal NOT IN ('serious', 'casual', 'open_to_anything') THEN 20
             ELSE 10    -- serious with casual: last, but still shown
           END AS goal_pts,
           CASE WHEN vw.has_p AND cand.has_p
                THEN 60 * (1 - (2 * abs(cand.ie - vw.ie) + abs(cand.sp - vw.sp) + abs(cand.mo - vw.mo)) / 400.0)
                ELSE 30 END AS pers_pts,
           least(4, 2 * cardinality(ARRAY(SELECT unnest(cand.cs) INTERSECT SELECT unnest(vw.cs))))
           + least(4, 2 * cardinality(ARRAY(SELECT unnest(cand.ls) INTERSECT SELECT unnest(vw.ls)))) AS style_pts
    FROM cand CROSS JOIN viewer vw
  )
  SELECT s.id, least(100, round(s.goal_pts + s.pers_pts + s.style_pts))::int AS score, s.tier
  FROM scored s
  ORDER BY (s.tier >= 3), least(100, round(s.goal_pts + s.pers_pts + s.style_pts)) DESC, s.tier, s.d2
  LIMIT least(greatest(coalesce(p_limit, 2000), 1), 3000);
$function$;

REVOKE ALL ON FUNCTION public.get_energy_match_pool(text[], integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_energy_match_pool(text[], integer) TO authenticated, service_role;

-- 5. Daily picks: already photo-only; a really old archived member now ranks a little below a recent one ---------
CREATE OR REPLACE FUNCTION public.compute_recommendation_picks(p_user_id uuid, p_day date DEFAULT NULL::date)
 RETURNS TABLE(profile_id uuid, slot integer, is_out_of_range boolean, out_of_range_reason text, score numeric, age integer, distance_km numeric, shared_trait text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
#variable_conflict use_column
declare
  v_self public.profiles;
  v_day date;
  v_countries text[];
  v_home text;
  v_max_km numeric;
  v_min_age integer;
  v_max_age integer;
  v_self_age integer;
  v_excluded uuid[];
  v_recent uuid[];
  v_archived_recent_since timestamptz := now() - public.archived_recent_window();
begin
  select * into v_self from public.profiles where id = p_user_id;
  if not found then
    return;
  end if;
  v_day := coalesce(p_day, (now() at time zone public.user_timezone(v_self.timezone, v_self.country_code))::date);

  v_home := upper(nullif(trim(coalesce(v_self.country_code, '')), ''));
  -- Same countries as the deck and Circle: home, plus up to 3 unlocked ones while Premium
  -- (_is_premium_now: active / cancelled / payment_pending, 30-minute grace).
  v_countries := coalesce(public.entitled_country_codes(p_user_id), '{}'::text[]);
  if cardinality(v_countries) = 0 then
    return;
  end if;

  v_max_km := least(greatest(coalesce(v_self.max_distance, v_self.distance_preference, 50), 1), 5000);
  v_min_age := greatest(coalesce(v_self.min_age, 18), 18);
  v_max_age := coalesce(v_self.max_age, 99);
  v_self_age := case when v_self.date_of_birth is not null then extract(year from age(v_self.date_of_birth))::int end;
  v_excluded := public.recommendation_excluded_ids(p_user_id);

  select coalesce(array_agg(distinct x), '{}') into v_recent
  from public.recommendation_picks rp, unnest(rp.profile_ids) x
  where rp.user_id = p_user_id and rp.pick_date >= v_day - 6 and rp.pick_date < v_day;

  return query
  with base as (
    select c.*,
           extract(year from age(c.date_of_birth))::int as c_age,
           case
             when upper(c.country_code) = v_home
              and v_self.latitude is not null and v_self.longitude is not null
              and c.latitude is not null and c.longitude is not null
             then round(public.calculate_distance(v_self.latitude, v_self.longitude, c.latitude, c.longitude), 1)
           end as c_dist
    from public.profiles c
    where c.id <> p_user_id
      and not (c.id = any(v_excluded))
      and c.account_status = 'active'
      and c.is_admin is not true
      -- Archived (away 30+ days) people are allowed, like Discover's archived
      -- mix-in, but rank far below anyone current - see the score below.
      and nullif(trim(coalesce(c.first_name, '')), '') is not null
      and c.date_of_birth is not null
      and upper(c.country_code) = any(v_countries)
      and (lower(coalesce(v_self.preference, 'everyone')) in ('everyone', 'both')
           or lower(c.gender) = lower(v_self.preference))
      and (lower(coalesce(c.preference, 'everyone')) in ('everyone', 'both')
           or v_self.gender is null
           or lower(c.preference) = lower(v_self.gender))
      and exists (
        select 1 from public.user_images ui
        where ui.user_id = c.id and ui.is_approved = true and ui.image_order <> -1
      )
  ), classified as (
    select b.*,
           (b.c_age between v_min_age and v_max_age) as age_ok,
           (b.c_dist is null or b.c_dist <= v_max_km) as dist_ok,
           case when b.c_age < v_min_age then v_min_age - b.c_age
                when b.c_age > v_max_age then b.c_age - v_max_age else 0 end as age_gap,
           case when b.c_dist is not null and b.c_dist > v_max_km then b.c_dist - v_max_km else 0 end as dist_over
    from base b
  ), scored as (
    select cl.*,
           public.recommendation_compat_score(
             v_self.interests, v_self.languages, v_self.relationship_intent, v_self.favorites,
             v_self.introvert_extrovert, v_self.spontaneous_planner, v_self.messy_organized,
             cl.interests, cl.languages, cl.relationship_intent, cl.favorites,
             cl.introvert_extrovert, cl.spontaneous_planner, cl.messy_organized,
             cl.c_dist)
           -- around right now beats a great match who left months ago
           + case when greatest(cl.last_app_open_at, cl.last_login_at) > now() - interval '14 days' then 0.15
                  when greatest(cl.last_app_open_at, cl.last_login_at) < now() - interval '60 days'
                       or greatest(cl.last_app_open_at, cl.last_login_at) is null then -0.2
                  else 0 end
           -- archived: recent (see public.archived_recent_window()) -0.3 as before, really old -0.4
           + case when not cl.is_archived then 0
                  when coalesce(greatest(cl.last_app_open_at, cl.last_login_at,
                                         cl.last_streak_date::timestamp at time zone 'UTC'),
                                cl.created_at) >= v_archived_recent_since then -0.3
                  else -0.4 end
           -- the viewer fits THEIR age range too
           + case when v_self_age is null then 0
                  when v_self_age between coalesce(cl.min_age, 18) and coalesce(cl.max_age, 99) then 0.05
                  else -0.05 end
           -- not the same faces every day
           + case when cl.id = any(v_recent) then -0.35 else 0 end
           -- small stable per-day shuffle so equal scores rotate
           + (mod(abs(hashtext(p_user_id::text || v_day::text || cl.id::text)), 1000))::numeric / 1000 * 0.08
             as total
    from classified cl
    where (cl.age_ok and cl.dist_ok)
       or (not cl.age_ok and cl.dist_ok and cl.age_gap between 1 and 3)
       or (cl.age_ok and not cl.dist_ok and cl.dist_over <= greatest(25, v_max_km * 0.5))
  ), in_range as (
    select s.*, row_number() over (order by s.total desc, s.id) as rn
    from scored s where s.age_ok and s.dist_ok
  ), top_in as (
    select * from in_range where rn <= 4
  ), stretch as (
    select s.*,
           case when not s.age_ok then 'age' else 'distance' end as reason,
           s.total - s.age_gap * 0.04 - (s.dist_over / v_max_km) * 0.3 as stretch_total
    from scored s
    where not (s.age_ok and s.dist_ok)
    order by stretch_total desc, s.id
    limit 1
  ), backfill as (
    -- Nobody just outside their range: a 5th in-range person instead.
    select * from in_range where rn = 5 and not exists (select 1 from stretch)
  )
  select t.id, t.rn::int, false, null::text, round(t.total, 3), t.c_age, t.c_dist,
         public.pick_shared_trait(v_self.interests, v_self.languages, v_self.pets, v_self.relationship_intent,
                                  t.interests, t.languages, t.pets, t.relationship_intent)
  from top_in t
  union all
  select st.id, 5, true, st.reason, round(st.stretch_total, 3), st.c_age, st.c_dist,
         public.pick_shared_trait(v_self.interests, v_self.languages, v_self.pets, v_self.relationship_intent,
                                  st.interests, st.languages, st.pets, st.relationship_intent)
  from stretch st
  union all
  select bf.id, 5, false, null::text, round(bf.total, 3), bf.c_age, bf.c_dist,
         public.pick_shared_trait(v_self.interests, v_self.languages, v_self.pets, v_self.relationship_intent,
                                  bf.interests, bf.languages, bf.pets, bf.relationship_intent)
  from backfill bf
  order by 2;
end;
$function$;

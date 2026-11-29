-- My Energy: people whose energy fits the viewer's, closest first (a DripCheck tab next to Sign Match).
--
-- Energy = what they want + who they are, out of 100:
--   Goal (relationship_intent), up to 40:
--     same goal                                   40
--     'open_to_anything' with serious or casual   30
--     viewer has no goal                          30 for everyone
--     serious with casual                         left out
--     (old values: 'long-term' = serious, 'not-sure' = open_to_anything)
--   Personality, up to 60: the three profile sliders (0-100) - introvert_extrovert counted twice,
--     spontaneous_planner, messy_organized: 60 * (1 - weighted average gap / 100). When either side never
--     set their sliders (all three at the default 50, or empty - 71% of members on 2026-11-29) it's a neutral
--     30, so they still show, just after the people whose personality really fits.
--   +2 for each shared communication / love style (up to +4 each), capped at 100.
-- Ranked by score, then active before archived, then nearest. Like get_sign_match_pool this only picks WHO;
-- the deck fetches them through get_random_discover_profiles(p_allowed_ids), so every normal deck rule
-- (countries, gender, age, distance, blocks, already swiped) still applies.
CREATE OR REPLACE FUNCTION public.get_energy_match_pool(
  p_allowed_genders text[],
  p_limit integer DEFAULT 600
)
 RETURNS TABLE(id uuid, score integer)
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
  codes AS (
    SELECT coalesce(public.entitled_country_codes(auth.uid()), '{}'::text[]) AS list
  ),
  cand AS (
    SELECT p.id, p.is_archived,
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
    SELECT cand.id, cand.is_archived, cand.d2,
           CASE
             WHEN vw.goal NOT IN ('serious', 'casual', 'open_to_anything') THEN 30
             WHEN cand.goal = vw.goal THEN 40
             WHEN cand.goal = 'open_to_anything' OR vw.goal = 'open_to_anything' THEN 30
             WHEN cand.goal NOT IN ('serious', 'casual', 'open_to_anything') THEN 20
             ELSE NULL  -- serious with casual: left out
           END AS goal_pts,
           CASE WHEN vw.has_p AND cand.has_p
                THEN 60 * (1 - (2 * abs(cand.ie - vw.ie) + abs(cand.sp - vw.sp) + abs(cand.mo - vw.mo)) / 400.0)
                ELSE 30 END AS pers_pts,
           least(4, 2 * cardinality(ARRAY(SELECT unnest(cand.cs) INTERSECT SELECT unnest(vw.cs))))
           + least(4, 2 * cardinality(ARRAY(SELECT unnest(cand.ls) INTERSECT SELECT unnest(vw.ls)))) AS style_pts
    FROM cand CROSS JOIN viewer vw
  )
  SELECT s.id, least(100, round(s.goal_pts + s.pers_pts + s.style_pts))::int AS score
  FROM scored s
  WHERE s.goal_pts IS NOT NULL
  ORDER BY least(100, round(s.goal_pts + s.pers_pts + s.style_pts)) DESC, s.is_archived, s.d2
  LIMIT least(greatest(coalesce(p_limit, 600), 1), 1000);
$function$;

REVOKE ALL ON FUNCTION public.get_energy_match_pool(text[], integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_energy_match_pool(text[], integer) TO authenticated, service_role;

-- Sign Match and My Energy rank EVERYONE (owner, 2026-11-29: "as long as there are users for you there should
-- be users for sign match ... match the most and close compatible until there is none ... include the archive
-- users"). Nobody is filtered out any more - they are ordered, closest first, then active before archived,
-- then nearest. Up to 3000 people per viewer.
--
-- get_sign_match_pool: the app sends the closeness (0-100) of every sign in the catalogue to the viewer's
-- own sign (signMatchScore in src/utils/signCompatibility.ts: same sign, the curated list, zodiac elements /
-- trines, the wider graph, same culture). A sign not in that list scores p_default_score (40), no sign at all
-- p_nosign_score (30). New signature (two optional arguments), so the old one is dropped first - it was only
-- ever used by this same, not yet released, app version.
-- get_energy_match_pool: serious with casual is no longer left out; it scores lowest (10 goal points).
DROP FUNCTION IF EXISTS public.get_sign_match_pool(text[], integer[], text[], integer);

CREATE FUNCTION public.get_sign_match_pool(
  p_signs text[],
  p_scores integer[],
  p_allowed_genders text[],
  p_limit integer DEFAULT 2000,
  p_default_score integer DEFAULT 40,
  p_nosign_score integer DEFAULT 30
)
 RETURNS TABLE(id uuid, score integer)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  WITH viewer AS (
    SELECT v.id, v.latitude::double precision AS lat, v.longitude::double precision AS lon
    FROM public.profiles v
    WHERE v.id = auth.uid()
  ),
  codes AS (
    SELECT coalesce(public.entitled_country_codes(auth.uid()), '{}'::text[]) AS list
  ),
  cand AS (
    SELECT p.id,
           p.is_archived,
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
    SELECT cand.id, cand.is_archived, cand.d2,
           CASE WHEN cand.sign IS NULL THEN coalesce(p_nosign_score, 30)
                ELSE coalesce(p_scores[array_position(p_signs, cand.sign)], p_default_score, 40) END AS score
    FROM cand
  )
  SELECT s.id, s.score
  FROM scored s
  ORDER BY s.score DESC, s.is_archived, s.d2
  LIMIT least(greatest(coalesce(p_limit, 2000), 1), 3000);
$function$;

REVOKE ALL ON FUNCTION public.get_sign_match_pool(text[], integer[], text[], integer, integer, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_sign_match_pool(text[], integer[], text[], integer, integer, integer) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.get_energy_match_pool(
  p_allowed_genders text[],
  p_limit integer DEFAULT 2000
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
             ELSE 10    -- serious with casual: last, but still shown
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
  ORDER BY least(100, round(s.goal_pts + s.pers_pts + s.style_pts)) DESC, s.is_archived, s.d2
  LIMIT least(greatest(coalesce(p_limit, 2000), 1), 3000);
$function$;

REVOKE ALL ON FUNCTION public.get_energy_match_pool(text[], integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_energy_match_pool(text[], integer) TO authenticated, service_role;

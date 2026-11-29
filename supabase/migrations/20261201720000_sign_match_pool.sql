-- Sign Match: the people whose cultural sign is compatible with the viewer's, closest match first.
--
-- Before, Sign Match took a random slice of the normal deck and dropped everyone incompatible, so most
-- slices came back nearly empty and the order was random. Now the app sends the viewer's compatible signs
-- with a closeness score (3 = same sign, 2 = each lists the other, 1 = one lists the other; computed from
-- src/constants/signCompatibility.ts) and this returns who has them - ranked by that score, then nearest
-- first. The deck then fetches only these people through get_random_discover_profiles(p_allowed_ids), so
-- every normal rule (countries, gender, age, distance, blocks, already swiped) still applies.
--
-- One sign per member: only the first sign of an older multi-sign profile counts.
CREATE OR REPLACE FUNCTION public.get_sign_match_pool(
  p_signs text[],
  p_scores integer[],
  p_allowed_genders text[],
  p_limit integer DEFAULT 400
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
           array_position(p_signs, btrim(p.adinkra_symbols[1])) AS pos,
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
      AND btrim(p.adinkra_symbols[1]) = ANY (p_signs)
  )
  SELECT cand.id, coalesce(p_scores[cand.pos], 1) AS score
  FROM cand
  ORDER BY coalesce(p_scores[cand.pos], 1) DESC, cand.is_archived, cand.d2
  LIMIT least(greatest(coalesce(p_limit, 400), 1), 1000);
$function$;

REVOKE ALL ON FUNCTION public.get_sign_match_pool(text[], integer[], text[], integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_sign_match_pool(text[], integer[], text[], integer) TO authenticated, service_role;

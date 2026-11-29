-- Liked Me teaser (free): locked cards show "City, Country" (e.g. "Provo, USA"), like Circle's cards.
-- Adds a `city` column to get_likers_teaser(); everything else is 20261201700000 unchanged. Still never
-- who they are: no id, name or photo URL for free members.
DROP FUNCTION IF EXISTS public.get_likers_teaser(integer, integer);

CREATE FUNCTION public.get_likers_teaser(p_limit integer DEFAULT 30, p_offset integer DEFAULT 0)
 RETURNS TABLE(liker_id uuid, liked_at timestamp with time zone, age_bucket text, is_premium boolean, country text, age integer, city text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  WITH me AS (SELECT public._is_premium_now(auth.uid()) AS prem)
  SELECT CASE WHEN me.prem THEN l.liker_id ELSE NULL END,
         l.created_at,
         CASE WHEN p.date_of_birth IS NULL THEN NULL
              ELSE (floor(extract(year FROM age(p.date_of_birth)) / 5) * 5)::int::text || 's' END,
         me.prem,
         nullif(btrim(p.country), ''),
         CASE WHEN p.date_of_birth IS NULL THEN NULL ELSE extract(year FROM age(p.date_of_birth))::int END,
         nullif(btrim(p.city), '')
  FROM me, public.likes l
  LEFT JOIN public.profiles p ON p.id = l.liker_id
  WHERE auth.uid() IS NOT NULL
    AND l.liked_id = auth.uid()
    AND l.liker_id <> auth.uid()
    AND NOT EXISTS (SELECT 1 FROM public.blocks b WHERE (b.blocker_id = auth.uid() AND b.blocked_id = l.liker_id) OR (b.blocker_id = l.liker_id AND b.blocked_id = auth.uid()))
    AND NOT EXISTS (SELECT 1 FROM public.matches m WHERE (m.user1_id = auth.uid() AND m.user2_id = l.liker_id) OR (m.user2_id = auth.uid() AND m.user1_id = l.liker_id))
  ORDER BY l.created_at DESC
  LIMIT least(greatest(p_limit, 1), 100) OFFSET greatest(p_offset, 0);
$function$;

REVOKE ALL ON FUNCTION public.get_likers_teaser(integer, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_likers_teaser(integer, integer) TO authenticated, service_role;


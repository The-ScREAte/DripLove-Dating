-- Liked Me teaser for free members: each locked card shows the liker's age and country (never who they are)
-- instead of "Liked you 5 min ago". Adds `country` and `age` columns to get_likers_teaser(); everything else is the
-- live definition unchanged. Adding an output column needs DROP + CREATE; installed app versions read the
-- columns they know and ignore the new one.
DROP FUNCTION IF EXISTS public.get_likers_teaser(integer, integer);

CREATE FUNCTION public.get_likers_teaser(p_limit integer DEFAULT 30, p_offset integer DEFAULT 0)
 RETURNS TABLE(liker_id uuid, liked_at timestamp with time zone, age_bucket text, is_premium boolean, country text, age integer)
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
         CASE WHEN p.date_of_birth IS NULL THEN NULL ELSE extract(year FROM age(p.date_of_birth))::int END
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

-- Each teaser row's first approved photo, same rows and order as get_likers_teaser(). Service role only:
-- the liked-teaser-previews edge function turns these into 12x16 previews, so a free member's device
-- only ever receives an unrecognisable blur (never a photo URL, which contains the liker's user id).
CREATE OR REPLACE FUNCTION public.likers_teaser_photos(p_user_id uuid, p_limit integer DEFAULT 30, p_offset integer DEFAULT 0)
 RETURNS TABLE(liked_at timestamp with time zone, image_url text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT l.created_at,
         (SELECT ui.image_url FROM public.user_images ui
           WHERE ui.user_id = l.liker_id
             AND ui.is_approved IS NOT FALSE
             AND coalesce(ui.moderation_status, 'approved') NOT IN ('rejected', 'pending')
           ORDER BY ui.image_order NULLS LAST, ui.created_at
           LIMIT 1)
  FROM public.likes l
  WHERE p_user_id IS NOT NULL
    AND l.liked_id = p_user_id
    AND l.liker_id <> p_user_id
    AND NOT EXISTS (SELECT 1 FROM public.blocks b WHERE (b.blocker_id = p_user_id AND b.blocked_id = l.liker_id) OR (b.blocker_id = l.liker_id AND b.blocked_id = p_user_id))
    AND NOT EXISTS (SELECT 1 FROM public.matches m WHERE (m.user1_id = p_user_id AND m.user2_id = l.liker_id) OR (m.user2_id = p_user_id AND m.user1_id = l.liker_id))
  ORDER BY l.created_at DESC
  LIMIT least(greatest(p_limit, 1), 100) OFFSET greatest(p_offset, 0);
$function$;

REVOKE ALL ON FUNCTION public.likers_teaser_photos(uuid, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.likers_teaser_photos(uuid, integer, integer) TO service_role;

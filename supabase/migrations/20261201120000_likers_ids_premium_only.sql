-- APPLIED 2026-11-29 after review (written by the final sweep, agent "rules"; the lead applies it after review).
--
-- Liked page privacy: who liked you is a Premium feature, so the server stops handing liker ids to
-- members without Premium.
--
-- * get_likers_page(): returns no rows when an app session without Premium asks (Premium, and the
--   service role / server jobs, unchanged). The current app no longer calls it for free members - they
--   get get_likers_teaser(), which never returns ids to them. Installed older versions that still call it
--   for a free member get an empty list, and their Liked page shows its empty state ("No new likes yet"
--   with the Upgrade button in the header) instead of blurred real photos/initials/cities.
--   TRADE-OFF for the lead/owner: until those members update, their Liked page says "No new likes yet"
--   even when they have likes. If that is not acceptable yet, apply this file later (after most free
--   members are on the new version); the client change works with or without it.
-- * get_boost_wins(): for a member without Premium, a like that arrived during their Boost comes back
--   with an opaque per-like id (md5 of the like's own id) instead of the liker's id, so the
--   "N new likes during your Boost" toast and the end-of-Boost count keep working in every installed
--   version while nobody is identified. Messages are unchanged (the sender is already in their chats).
-- Not changed here (owner decision, see the report): the likes table's read policy still lets a member
-- read likes they received, because the free DripCheck like-back (useLikeBackInjection) and the deck
-- builder rely on it.

CREATE OR REPLACE FUNCTION public.get_likers_page(p_user_id uuid, p_limit integer DEFAULT 30, p_offset integer DEFAULT 0)
 RETURNS TABLE(liker_id uuid, liked_at timestamp with time zone)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT l.liker_id, l.created_at AS liked_at
  FROM public.likes l
  WHERE l.liked_id = p_user_id
    AND (coalesce(auth.role(), '') NOT IN ('anon','authenticated')
         -- own list only, and only with Premium (free members get get_likers_teaser: no ids)
         OR (auth.uid() = p_user_id AND public._is_premium_now(p_user_id)))
    AND l.liker_id <> p_user_id
    AND NOT EXISTS (SELECT 1 FROM public.blocks b WHERE (b.blocker_id = p_user_id AND b.blocked_id = l.liker_id) OR (b.blocker_id = l.liker_id AND b.blocked_id = p_user_id))
    AND NOT EXISTS (SELECT 1 FROM public.matches m WHERE (m.user1_id = p_user_id AND m.user2_id = l.liker_id) OR (m.user2_id = p_user_id AND m.user1_id = l.liker_id))
  ORDER BY l.created_at DESC
  LIMIT least(greatest(p_limit, 1), 100) OFFSET greatest(p_offset, 0);
$function$;

CREATE OR REPLACE FUNCTION public.get_boost_wins(p_since timestamp with time zone DEFAULT (now() - '1 day'::interval))
 RETURNS TABLE(kind text, from_user uuid, created_at timestamp with time zone, boost_id uuid, match_id uuid)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  with my_boosts as (
    select b.id, b.started_at, least(b.ends_at, now()) as until
    from public.profile_boosts b
    where b.user_id = auth.uid()
      and b.ends_at > coalesce(p_since, now() - interval '1 day')
      and b.started_at <= now()
  ), me as (
    select public._is_premium_now(auth.uid()) as prem
  ), wins as (
    select 'like'::text as kind, l.liker_id as from_user, l.created_at, mb.id as boost_id, null::uuid as match_id,
           l.id as like_id
    from my_boosts mb
    join public.likes l on l.liked_id = auth.uid()
                       and l.created_at >= mb.started_at and l.created_at <= mb.until
    union all
    select 'message'::text, c.sender_id, c.created_at, mb.id, c.match_id, null::uuid
    from my_boosts mb
    join public.chats c on c.recipient_id = auth.uid()
                       and c.created_at >= mb.started_at and c.created_at <= mb.until
    where c.sender_id <> auth.uid()
      and not exists (select 1 from public.chats c2
                      where c2.match_id = c.match_id and c2.sender_id = c.sender_id
                        and (c2.created_at < c.created_at or (c2.created_at = c.created_at and c2.id < c.id)))
  )
  select w.kind,
         -- who liked you is Premium: without it, a like is an opaque per-like id (counts and toasts still work)
         case when w.kind = 'like' and not me.prem then md5('boost-like:' || w.like_id::text)::uuid
              else w.from_user end,
         w.created_at, w.boost_id, w.match_id
  from wins w, me
  where w.created_at >= coalesce(p_since, now() - interval '1 day')
    and not exists (select 1 from public.blocks bl
                    where (bl.blocker_id = auth.uid() and bl.blocked_id = w.from_user)
                       or (bl.blocker_id = w.from_user and bl.blocked_id = auth.uid()))
  order by w.created_at desc
  limit 500;
$function$;

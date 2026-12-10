-- =====================================================================================
-- PEOPLE WITH A PHOTO COME FIRST (DripCheck deck + Circle) and an admin list of members without one
-- (owner, 2026-12-09: "report all users with no profile images to the admin content page ... prioritize those with
-- profile images ... on discover and circle").
--
-- WHAT WAS WRONG (checked on the live database): only the ARCHIVED page looked at photos. For active members a profile
-- with no live photo ranked exactly like one with six, so ~7% of the members (376 of 5,134, most never uploaded one)
-- were shown at the same rate and the decks felt empty-handed.
--
-- WHAT THIS CHANGES
--   1. get_random_discover_profiles and both get_circle_category_profiles overloads: a member WITHOUT a live photo
--      (user_images.is_approved = true and image_order <> -1, the rule the archived tier already used and the existing
--      partial index idx_user_images_user_approved_visible serves) gets 0.35 of the normal weight. They are NOT hidden
--      and not removed: they still appear, further down and less often, so nobody disappears and nothing paid changes
--      (live boosts keep their own tier). Everything else in the ranking is untouched.
--      The patches are exact-text replacements of the live bodies and abort, changing nothing, if a body is not what
--      was reviewed; running the file twice is harmless.
--   2. admin_users_without_photos(limit, offset, search): the Content tab's "No photos" list - everyone without a live
--      photo, with why (never uploaded / photos removed / one waiting for approval). Admin only.
--      Nothing is written to any table: the list is always the current truth, and a member leaves it the moment
--      they have a live photo.
--
-- UNDO: remove the "* CASE WHEN EXISTS (... user_images ...) THEN 1.0 ELSE 0.35 END" line from the three functions
-- (or restore them from 20261128233000_fair_nearby_deck_order.sql + the queue-rules migration) and
--   drop function if exists public.admin_users_without_photos(integer, integer, text);
-- =====================================================================================

create or replace function pg_temp.patch_photo_weight(p_sig text, p_anchor text, p_replacement text)
returns void
language plpgsql
as $$
declare
  v_def  text;
  v_hits int;
begin
  select pg_get_functiondef(p_sig::regprocedure) into v_def;
  if position(p_replacement in v_def) > 0 then
    return;  -- already applied
  end if;
  v_hits := (length(v_def) - length(replace(v_def, p_anchor, ''))) / length(p_anchor);
  if v_hits <> 1 then
    raise exception 'photos first: expected exactly 1 anchor in %, found % - the live function is not what was reviewed', p_sig, v_hits;
  end if;
  execute replace(v_def, p_anchor, p_replacement);
end;
$$;

-- DripCheck deck: one more factor in the weight of the scored pool
select pg_temp.patch_photo_weight(
  'public.get_random_discover_profiles(text[],text[],boolean,uuid[],integer,double precision,double precision,double precision,uuid[])',
  $a$-- admin feed boost$a$,
  $b$-- a live photo comes first: without one the weight is 0.35 (still shown, further down)
             * case when exists (select 1 from public.user_images ui
                                 where ui.user_id = pl.id and ui.is_approved = true and ui.image_order <> -1)
                    then 1.0 else 0.35 end
             -- admin feed boost$b$
);

-- Circle, current overload (the key is ln(u) / weight, so a smaller weight sorts later)
select pg_temp.patch_photo_weight(
  'public.get_circle_category_profiles(text[],text[],text,uuid[],integer,text,text[],boolean,text,boolean,boolean,boolean,boolean,double precision,double precision,double precision)',
  $a$) AS k$a$,
  $b$* CASE WHEN EXISTS (SELECT 1 FROM public.user_images ui2
                      WHERE ui2.user_id = p.id AND ui2.is_approved = true AND ui2.image_order <> -1)
                THEN 1.0 ELSE 0.35 END
           ) AS k$b$
);

-- Circle, older overload (same rule)
select pg_temp.patch_photo_weight(
  'public.get_circle_category_profiles(text[],text[],text,uuid[],integer,text,text[],boolean,text,boolean,boolean,boolean)',
  $a$) DESC
  LIMIT p_limit;$a$,
  $b$* CASE WHEN EXISTS (SELECT 1 FROM public.user_images ui2
                      WHERE ui2.user_id = p.id AND ui2.is_approved = true AND ui2.image_order <> -1)
                THEN 1.0 ELSE 0.35 END
           ) DESC
  LIMIT p_limit;$b$
);

-- ---------- the admin list ---------------------------------------------------------------------------------------
create or replace function public.admin_users_without_photos(
  p_limit  integer default 50,
  p_offset integer default 0,
  p_search text    default null
)
returns table (
  id              uuid,
  first_name      text,
  last_name       text,
  email           text,
  country         text,
  account_status  text,
  is_archived     boolean,
  created_at      timestamptz,
  last_seen       timestamptz,
  reason          text,      -- 'never_uploaded' | 'removed' | 'pending'
  removed_count   integer,
  total_count     bigint
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_q text := nullif(btrim(coalesce(p_search, '')), '');
begin
  if not exists (select 1 from public.profiles a where a.id = auth.uid() and a.is_admin) then
    raise exception 'Admin access required' using errcode = '42501';
  end if;

  return query
  with lacking as (
    select p.id, p.first_name::text, p.last_name::text, p.email::text, p.country::text, p.account_status::text,
           coalesce(p.is_archived, false) as is_archived, p.created_at,
           coalesce(greatest(p.last_app_open_at, p.last_login_at), p.created_at) as last_seen
    from public.profiles p
    where coalesce(p.is_admin, false) = false
      and not exists (select 1 from public.user_images ui
                      where ui.user_id = p.id and ui.is_approved = true and ui.image_order <> -1)
      and (v_q is null
           or p.first_name ilike '%' || v_q || '%'
           or p.last_name  ilike '%' || v_q || '%'
           or p.email      ilike '%' || v_q || '%')
  ),
  counted as (select count(*) as n from lacking)
  select l.id, l.first_name, l.last_name, l.email, l.country, l.account_status, l.is_archived, l.created_at, l.last_seen,
         case when exists (select 1 from public.user_images u where u.user_id = l.id and u.moderation_status = 'pending') then 'pending'
              when exists (select 1 from public.user_images u where u.user_id = l.id) then 'removed'
              else 'never_uploaded' end as reason,
         (select count(*)::integer from public.user_images u where u.user_id = l.id and u.is_approved = false and u.moderation_status = 'rejected') as removed_count,
         (select n from counted) as total_count
  from lacking l
  order by l.created_at desc, l.id
  limit greatest(1, least(coalesce(p_limit, 50), 200))
  offset greatest(0, coalesce(p_offset, 0));
end;
$$;

revoke all on function public.admin_users_without_photos(integer, integer, text) from public, anon;
grant execute on function public.admin_users_without_photos(integer, integer, text) to authenticated, service_role;

notify pgrst, 'reload schema';

-- VERIFY (after applying)
--   -- three builders carry the photo weight (expect 3):
--   select count(*) from pg_proc p where p.pronamespace = 'public'::regnamespace
--     and p.proname in ('get_random_discover_profiles','get_circle_category_profiles')
--     and pg_get_functiondef(p.oid) like '%user_images%' and pg_get_functiondef(p.oid) like '%0.35%';
--   -- the list matches the count on the Users tab (expect 376 at the time of writing, as admin):
--   select (admin_users_without_photos(1, 0)).total_count;

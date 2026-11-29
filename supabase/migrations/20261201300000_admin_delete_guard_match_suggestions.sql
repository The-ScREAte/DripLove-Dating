-- APPLIED 2026-11-29 after review (written 2026-11-29 by the admin sweep; the lead applies after review).
-- Admin area, round 2.
--
-- 1. delete_user_and_data: an admin could delete ANOTHER ADMIN's account by calling the RPC directly
--    (the Users list hides admins, but nothing on the server stopped it). Now refused, with a clear
--    message. Deleting your own account and an admin deleting a normal member work exactly as before.
--    Body = live definition (pg_get_functiondef) + the one guard block.
-- 2. admin_match_suggestions(p_limit) - NEW, read-only, admin-only. The Dashboard's "Smart Suggest
--    Matches" read an arbitrary 1,000 of the ~41,000 likes (no order, PostgREST's default cap) and every
--    match row, then paired only people that happened to be in the bulk-loaded user list. This returns
--    the newest one-way likes that are not matched, not mutual and not blocked either way, between two
--    active, non-archived, non-admin members, with the profile fields the screen scores on.
-- 3. admin_boost_unseen_now(): retired (refuses). The deck ignores 'unseen_weekly' boosts since
--    20261128233000, and the underlying boost_unseen_profiles() overwrites an existing ADMIN boost's
--    reason with 'unseen_weekly' on conflict - so the old "Boost all unseen now" button could only
--    switch real admin boosts off. The button is gone from the admin screen; this stops direct calls.

-- ---------------------------------------------------------------------------------------------- 1
CREATE OR REPLACE FUNCTION public.delete_user_and_data(user_id_to_delete uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_email TEXT;
  v_country_code TEXT;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Not authorized to delete this account';
  END IF;

  IF auth.uid() != user_id_to_delete AND NOT EXISTS (
    SELECT 1 FROM public.profiles WHERE id = auth.uid() AND is_admin = TRUE
  ) THEN
    RAISE EXCEPTION 'Not authorized to delete this account';
  END IF;

  -- An admin may delete members, never another admin (remove their admin access first).
  IF auth.uid() != user_id_to_delete AND EXISTS (
    SELECT 1 FROM public.profiles WHERE id = user_id_to_delete AND is_admin = TRUE
  ) THEN
    RAISE EXCEPTION 'Admin accounts cannot be deleted from the admin screen. Remove their admin access first.'
      USING ERRCODE = '42501';
  END IF;

  -- Capture the email (and country, for basic segmentation later) before anything
  -- about this account is deleted.
  SELECT email, country_code INTO v_email, v_country_code
  FROM public.profiles
  WHERE id = user_id_to_delete;

  IF v_email IS NOT NULL THEN
    INSERT INTO public.deleted_account_emails (email, former_user_id, country_code)
    VALUES (v_email, user_id_to_delete, v_country_code);
  END IF;

  -- Mark any referral(s) that brought this user in as "the lead deleted
  -- their account" BEFORE the profile delete below nulls out user_id via
  -- the FK's ON DELETE SET NULL - otherwise there'd be no way to tell this
  -- case apart from a referral whose user_id was simply never set.
  UPDATE public.referrals
  SET user_deleted_at = now()
  WHERE user_id = user_id_to_delete AND user_deleted_at IS NULL;

  -- Delete user images from storage and database
  DELETE FROM public.user_images WHERE user_id = user_id_to_delete;

  -- Delete chats where user is involved
  DELETE FROM public.chats WHERE sender_id = user_id_to_delete;

  -- Delete matches where user is involved
  DELETE FROM public.matches WHERE user1_id = user_id_to_delete OR user2_id = user_id_to_delete;

  -- Delete likes given and received by user
  DELETE FROM public.likes WHERE liker_id = user_id_to_delete OR liked_id = user_id_to_delete;

  -- Delete blocks involving user
  DELETE FROM public.blocks WHERE blocker_id = user_id_to_delete OR blocked_id = user_id_to_delete;

  -- Delete user profile
  DELETE FROM public.profiles WHERE id = user_id_to_delete;

  -- Finally delete the auth user (this will cascade to other tables if needed)
  DELETE FROM auth.users WHERE id = user_id_to_delete;
END;
$function$;

-- ---------------------------------------------------------------------------------------------- 2
create or replace function public.admin_match_suggestions(p_limit integer default 200)
returns jsonb
language plpgsql
stable
security definer
set search_path to ''
as $$
declare
  v jsonb;
begin
  if not exists (select 1 from public.profiles where id = auth.uid() and is_admin is true) then
    raise exception 'Admin access required' using errcode = '42501';
  end if;

  with cand as (
    select l.liker_id, l.liked_id, l.created_at
    from public.likes l
    join public.profiles a on a.id = l.liker_id
    join public.profiles b on b.id = l.liked_id
    where a.is_admin is not true and b.is_admin is not true
      and coalesce(a.account_status, 'active') = 'active' and coalesce(b.account_status, 'active') = 'active'
      and coalesce(a.is_archived, false) = false and coalesce(b.is_archived, false) = false
      and not exists (select 1 from public.likes r where r.liker_id = l.liked_id and r.liked_id = l.liker_id)
      and not exists (select 1 from public.matches m
                      where (m.user1_id = l.liker_id and m.user2_id = l.liked_id)
                         or (m.user1_id = l.liked_id and m.user2_id = l.liker_id))
      and not exists (select 1 from public.blocks bl
                      where (bl.blocker_id = l.liker_id and bl.blocked_id = l.liked_id)
                         or (bl.blocker_id = l.liked_id and bl.blocked_id = l.liker_id))
    order by l.created_at desc
    limit greatest(1, least(coalesce(p_limit, 200), 500))
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'liked_at', c.created_at,
           'liker', jsonb_build_object('id', a.id, 'first_name', a.first_name, 'last_name', a.last_name, 'email', a.email,
                                       'gender', a.gender, 'preference', a.preference, 'date_of_birth', a.date_of_birth,
                                       'min_age', a.min_age, 'max_age', a.max_age, 'country', a.country, 'city', a.city),
           'liked', jsonb_build_object('id', b.id, 'first_name', b.first_name, 'last_name', b.last_name, 'email', b.email,
                                       'gender', b.gender, 'preference', b.preference, 'date_of_birth', b.date_of_birth,
                                       'min_age', b.min_age, 'max_age', b.max_age, 'country', b.country, 'city', b.city))
           order by c.created_at desc), '[]'::jsonb)
    into v
  from cand c
  join public.profiles a on a.id = c.liker_id
  join public.profiles b on b.id = c.liked_id;
  return v;
end;
$$;
revoke all on function public.admin_match_suggestions(integer) from public, anon;
grant execute on function public.admin_match_suggestions(integer) to authenticated;

-- ---------------------------------------------------------------------------------------------- 3
create or replace function public.admin_boost_unseen_now()
returns integer
language plpgsql
security definer
set search_path to ''
as $function$
begin
  if not exists (select 1 from public.profiles where id = auth.uid() and is_admin) then
    raise exception 'Admin access required';
  end if;
  raise exception 'Retired: automatic "unseen" boosts no longer change the feed. Boost people from the Users list instead (admin boost).'
    using errcode = '0A000';
end;
$function$;

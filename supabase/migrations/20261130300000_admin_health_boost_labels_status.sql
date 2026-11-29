-- Applied 2026-11-29.
-- Admin area: health snapshot, honest boost labels, device counts the admin can actually see, safer status change.
--
-- 1. admin_health_snapshot()  - NEW, read-only, admin-only. One small JSON for the Dashboard "Health" card:
--      pushes sent / failed / held back in the last 24 hours and the last hour (push_delivery_log, read through
--      its created_at index - never the whole 1.1M-row table), phones registered for pushes, smart suggestions
--      sent / opened in 24 hours, photo thumbnail coverage, emails on hold, broadcast messages still waiting.
--      push_delivery_log, smart_suggestions and push_tokens have no admin read policy, so the admin screen could
--      not see any of this before (the Debugger's "push tokens" figure only ever counted the admin's own phone).
-- 2. smart_suggestions(created_at) index - the 24-hour count above (and any future "recent suggestions" list)
--      would otherwise scan the whole table once it fills up. The table is empty today, so this is instant.
-- 3. push_tokens: admins may READ every row (nobody else gains anything). The Broadcast > Push list marks who
--      has app notifications from this table; with only the "own rows" policy every member showed as "no app
--      notifications" to the admin.
-- 4. admin_search_users_page / admin_user_activity: "boosted" now means an ADMIN boost only (feed_boosts.reason =
--      'admin'). The deck order (20261128233000) ignores the old automatic 'unseen_weekly' rows, but the Users list
--      still showed all ~4,200 of them as "Boosted" - a label for something that no longer does anything.
--      Function bodies are the live definitions with only those two/one lines changed.
-- 5. admin_update_account_status: refuses unknown statuses, refuses a user id that does not exist, and logs the
--      status the account really had before (it always wrote 'active'). Live definition otherwise unchanged.

-- ---------------------------------------------------------------------------------------------- 1. health
create or replace function public.admin_health_snapshot()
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

  select jsonb_build_object(
    'generated_at', now(),
    'push_24h', (
      select jsonb_build_object(
        'sent', count(*) filter (where l.decision = 'sent'),
        'failed', count(*) filter (where l.decision = 'failed'),
        'held_back', count(*) filter (where l.decision = 'suppressed'),
        'people_reached', count(distinct l.user_id) filter (where l.decision = 'sent'))
      from public.push_delivery_log l
      where l.created_at > now() - interval '24 hours'),
    'push_1h', (
      select jsonb_build_object(
        'sent', count(*) filter (where l.decision = 'sent'),
        'failed', count(*) filter (where l.decision = 'failed'))
      from public.push_delivery_log l
      where l.created_at > now() - interval '1 hour'),
    'devices', (
      select jsonb_build_object(
        'ios', count(*) filter (where t.platform = 'ios'),
        'android', count(*) filter (where t.platform = 'android'),
        'people', count(distinct t.user_id))
      from public.push_tokens t),
    'smart_suggestions_24h', (
      select jsonb_build_object(
        'sent', count(*),
        'opened', count(*) filter (where s.opened_at is not null))
      from public.smart_suggestions s
      where s.created_at > now() - interval '24 hours'),
    'thumbnails', (
      select jsonb_build_object(
        'photos', count(*),
        'with_thumbnail', count(*) filter (where exists (
          select 1 from storage.objects o
          where o.bucket_id = 'user-photos'
            and o.name = regexp_replace(ph.path, '/([^/]+)$', '/thumbs/\1'))))
      from (
        select split_part(split_part(ui.image_url, '/storage/v1/object/public/user-photos/', 2), '?', 1) as path
        from public.user_images ui
        where coalesce(ui.image_order, 0) <> -1
          and ui.image_url like '%/storage/v1/object/public/user-photos/%'
      ) ph),
    'emails_on_hold', (select count(*) from public.email_suppression_list e where e.released_at is null),
    'broadcast_waiting', (select count(*) from public.broadcast_recipients r where r.status in ('pending', 'processing'))
  ) into v;
  return v;
end;
$$;
revoke all on function public.admin_health_snapshot() from public, anon;
grant execute on function public.admin_health_snapshot() to authenticated;

-- ---------------------------------------------------------------------------------------------- 2. index
create index if not exists smart_suggestions_created_idx on public.smart_suggestions (created_at desc);

-- ---------------------------------------------------------------------------------------------- 3. push_tokens
drop policy if exists "Admins can view push tokens" on public.push_tokens;
create policy "Admins can view push tokens" on public.push_tokens
  for select to authenticated
  using (exists (select 1 from public.profiles p where p.id = (select auth.uid()) and p.is_admin = true));

-- ---------------------------------------------------------------------------------------------- 4. boosts
CREATE OR REPLACE FUNCTION public.admin_search_users_page(p_search text DEFAULT NULL::text, p_status text DEFAULT 'all'::text, p_gender text DEFAULT 'all'::text, p_preference text DEFAULT 'all'::text, p_country text DEFAULT 'all'::text, p_relationship_intent text DEFAULT 'all'::text, p_premium text DEFAULT 'all'::text, p_activity text DEFAULT 'all'::text, p_archive text DEFAULT 'all'::text, p_limit integer DEFAULT 20, p_offset integer DEFAULT 0, p_photos text DEFAULT 'all'::text, p_completion text DEFAULT 'all'::text, p_seen text DEFAULT 'all'::text, p_boost text DEFAULT 'all'::text, p_sort text DEFAULT 'newest'::text)
 RETURNS TABLE(id uuid, first_name text, last_name text, email text, account_status text, created_at timestamp with time zone, city text, country text, date_of_birth date, is_admin boolean, gender text, preference text, relationship_intent text, last_login_at timestamp with time zone, login_count integer, is_archived boolean, is_premium boolean, total_count bigint, active_session_count integer, photo_count integer, profile_completion integer, likes_received bigint, passes_received bigint, boost_until timestamp with time zone)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if not exists (
    select 1 from public.profiles admin_check
    where admin_check.id = auth.uid() and admin_check.is_admin = true
  ) then
    raise exception 'Unauthorized: Admin access required';
  end if;

  return query
  with filtered as (
    select p.id as pid, p.created_at as p_created, p.last_login_at as p_last,
           coalesce(p.login_count, 0) as p_logins, coalesce(p.active_session_count, 0) as p_sessions,
           ph.photos, pc.completion,
           count(*) over () as total
    from public.profiles p
    left join (
      select ui.user_id, count(*)::integer as photos
      from public.user_images ui
      where ui.is_approved is distinct from false and coalesce(ui.image_order, 0) <> -1
      group by ui.user_id
    ) photo_counts on photo_counts.user_id = p.id
    cross join lateral (select coalesce(photo_counts.photos, 0) as photos) ph
    cross join lateral (select public.profile_completion_percent(p, ph.photos) as completion) pc
    where p.is_admin = false
      and (p_search is null or p_search = '' or (
        p.first_name ilike '%' || p_search || '%'
        or p.last_name ilike '%' || p_search || '%'
        or p.email ilike '%' || p_search || '%'
        or p.city ilike '%' || p_search || '%'
        or p.country ilike '%' || p_search || '%'
        or p.id::text ilike '%' || p_search || '%'
      ))
      and (p_status = 'all' or p.account_status = p_status)
      and (p_gender = 'all' or p.gender = p_gender)
      and (p_preference = 'all' or p.preference = p_preference)
      and (p_country = 'all' or p.country = p_country)
      and (p_relationship_intent = 'all' or p.relationship_intent = p_relationship_intent)
      and (p_archive = 'all' or (p_archive = 'archived' and p.is_archived = true)
           or (p_archive = 'active' and coalesce(p.is_archived, false) = false))
      and (
        p_activity = 'all' or (
          case p_activity
            when 'today' then coalesce(p.last_login_at, p.created_at) >= date_trunc('day', now())
            when '3_days' then coalesce(p.last_login_at, p.created_at) >= now() - interval '3 days'
            when '1_week' then coalesce(p.last_login_at, p.created_at) >= now() - interval '7 days'
            when '2_weeks' then coalesce(p.last_login_at, p.created_at) >= now() - interval '14 days'
            when '1_month' then coalesce(p.last_login_at, p.created_at) >= now() - interval '30 days'
            when '3_months' then coalesce(p.last_login_at, p.created_at) >= now() - interval '90 days'
            when 'inactive_month' then coalesce(p.last_login_at, p.created_at) < now() - interval '30 days'
            else true
          end
        )
      )
      and (
        p_premium = 'all' or (
          (p_premium = 'premium') = exists (
            select 1 from public.user_subscriptions us
            where us.user_id = p.id and us.plan_name = 'premium' and us.status = 'active'
          )
        )
      )
      and (p_photos = 'all' or (p_photos = 'with' and ph.photos > 0) or (p_photos = 'without' and ph.photos = 0))
      and (p_completion = 'all'
           or (p_completion = '0_25' and pc.completion < 25)
           or (p_completion = '25_50' and pc.completion >= 25 and pc.completion < 50)
           or (p_completion = '50_75' and pc.completion >= 50 and pc.completion < 75)
           or (p_completion = '75_100' and pc.completion >= 75)
           or (p_completion = 'incomplete' and pc.completion < 100))
      and (p_seen = 'all'
           or (p_seen = 'never'
               and not exists (select 1 from public.likes l where l.liked_id = p.id)
               and not exists (select 1 from public.passes ps where ps.passed_id = p.id))
           or (p_seen = 'not_30_days'
               and not exists (select 1 from public.likes l where l.liked_id = p.id and l.created_at > now() - interval '30 days')
               and not exists (select 1 from public.passes ps where ps.passed_id = p.id and ps.passed_at > now() - interval '30 days'))
           or (p_seen = 'seen'
               and (exists (select 1 from public.likes l where l.liked_id = p.id)
                    or exists (select 1 from public.passes ps where ps.passed_id = p.id))))
      and (p_boost = 'all'
           or (p_boost = 'boosted') = exists (
             select 1 from public.feed_boosts b where b.user_id = p.id and b.boost_until > now() and b.reason = 'admin'))
  ),
  page as (
    select f.*,
           row_number() over (
             order by
               case when p_sort = 'oldest' then f.p_created end asc,
               case when p_sort = 'last_active' then coalesce(f.p_last, f.p_created) end desc nulls last,
               case when p_sort = 'most_logins' then f.p_logins end desc,
               case when p_sort = 'most_active' then f.p_sessions end desc,
               case when p_sort = 'least_complete' then f.completion end asc,
               case when p_sort = 'most_complete' then f.completion end desc,
               f.p_created desc
           ) as rn
    from filtered f
  )
  select p.id, p.first_name, p.last_name, p.email, p.account_status, p.created_at,
         p.city::text, p.country, p.date_of_birth, p.is_admin, p.gender, p.preference,
         p.relationship_intent, p.last_login_at, p.login_count, p.is_archived,
         exists (
           select 1 from public.user_subscriptions us
           where us.user_id = p.id and us.plan_name = 'premium' and us.status = 'active'
         ) as is_premium,
         pg.total,
         pg.p_sessions, pg.photos, pg.completion,
         (select count(*) from public.likes l where l.liked_id = p.id),
         (select count(*) from public.passes ps where ps.passed_id = p.id),
         (select b.boost_until from public.feed_boosts b where b.user_id = p.id and b.boost_until > now() and b.reason = 'admin')
  from page pg
  join public.profiles p on p.id = pg.pid
  where pg.rn > p_offset and pg.rn <= p_offset + p_limit
  order by pg.rn;
end;
$function$;

CREATE OR REPLACE FUNCTION public.admin_user_activity(p_user_id uuid)
 RETURNS json
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_result json;
begin
  if not exists (select 1 from public.profiles where id = auth.uid() and is_admin) then
    raise exception 'Admin access required';
  end if;
  select json_build_object(
    'signed_up', p.created_at,
    'last_active', p.last_login_at,
    'last_sign_in', u.last_sign_in_at,
    'logins', coalesce(p.login_count, 0),
    'times_active', coalesce(p.active_session_count, 0),
    'photo_count', ph.photos,
    'profile_completion', public.profile_completion_percent(p, ph.photos),
    'likes_received', (select count(*) from public.likes l where l.liked_id = p.id),
    'passes_received', (select count(*) from public.passes ps where ps.passed_id = p.id),
    'likes_given', (select count(*) from public.likes l where l.liker_id = p.id),
    'matches', (select count(*) from public.matches m where m.user1_id = p.id or m.user2_id = p.id),
    'boost_until', (select b.boost_until from public.feed_boosts b where b.user_id = p.id and b.boost_until > now() and b.reason = 'admin'),
    'devices', (select coalesce(json_agg(t.platform), '[]'::json) from public.push_tokens t where t.user_id = p.id)
  ) into v_result
  from public.profiles p
  left join auth.users u on u.id = p.id
  cross join lateral (select count(*)::integer as photos from public.user_images ui
                      where ui.user_id = p.id and ui.is_approved is distinct from false
                        and coalesce(ui.image_order, 0) <> -1) ph
  where p.id = p_user_id;
  return v_result;
end;
$function$;

-- ---------------------------------------------------------------------------------------------- 5. status
CREATE OR REPLACE FUNCTION public.admin_update_account_status(target_user_id uuid, new_status text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_previous text;
BEGIN
  -- Check if caller is admin
  IF NOT EXISTS (
    SELECT 1 FROM public.profiles 
    WHERE id = auth.uid() AND is_admin = TRUE
  ) THEN
    RAISE EXCEPTION 'Unauthorized: Admin access required';
  END IF;
  
  -- Only the three statuses the app understands (anything else would lock the person out with no way back)
  IF new_status IS NULL OR new_status NOT IN ('active', 'on_hold', 'blocked') THEN
    RAISE EXCEPTION 'Unknown account status: %', coalesce(new_status, 'null') USING ERRCODE = '22023';
  END IF;

  SELECT account_status INTO v_previous FROM public.profiles WHERE id = target_user_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'User not found' USING ERRCODE = 'P0002';
  END IF;

  -- Update account status
  UPDATE public.profiles 
  SET account_status = new_status 
  WHERE id = target_user_id;
  
  -- Log the admin action (with the status the account really had before)
  INSERT INTO public.admin_actions (admin_id, action_type, target_user_id, details)
  VALUES (auth.uid(), new_status, target_user_id, json_build_object('previous_status', coalesce(v_previous, 'active')));
END;
$function$;

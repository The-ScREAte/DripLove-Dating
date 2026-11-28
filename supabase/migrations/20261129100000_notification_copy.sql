-- Notification copy refresh (wording only).
--
-- Each function below is the LIVE definition as read on 2026-11-28 with only
-- its user-facing strings changed: no emojis in pushes, no fake urgency
-- ("before someone else does", "don't leave them hanging"), no guilt, names
-- consistent (DripCheck, Boost, Liked Me), and facts corrected (Premium unlocks
-- up to 3 extra countries, not 4). No logic, signatures, grants or security
-- settings change. Re-check a function against the live database before
-- applying if it may have changed since that date.
--
-- The last section rewrites the weekly rotation pushes (scheduled_broadcasts
-- rows). Each UPDATE only applies if the row still has the title read on
-- 2026-11-28, so later edits from the admin screen are not overwritten.
--
-- NOT APPLIED. Review, then apply deliberately.

-- notify_like_received
CREATE OR REPLACE FUNCTION public.notify_like_received()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if coalesce(current_setting('app.icebreaker_accept', true), '') = '1'
     or coalesce(current_setting('app.icebreaker_send', true), '') = '1' then
    return new;
  end if;
  if exists (select 1 from public.likes l where l.liker_id = new.liked_id and l.liked_id = new.liker_id) then
    return new;
  end if;
  if exists (
    select 1 from public.blocks b
    where (b.blocker_id = new.liked_id and b.blocked_id = new.liker_id)
       or (b.blocker_id = new.liker_id and b.blocked_id = new.liked_id)
  ) then
    return new;
  end if;

  perform net.http_post(
    url := 'https://tgjsyyihabsovironesw.supabase.co/functions/v1/send-push-notification',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-cron-secret', (select value from public.internal_secrets where key = 'worker_cron_secret'), 'Authorization', 'Bearer ' || (select s.value from public.internal_secrets s where s.key = 'notification_cron_anon_key')
    ),
    body := jsonb_build_object(
      'title', 'Someone new likes you',
      'body', 'Open Liked Me to take a look',
      'userId', new.liked_id,
      'type', 'like',
      'category', 'event',
      'kind', 'like',
      'dedupeKey', 'like:' || new.liker_id,
      'data', jsonb_build_object('action', 'open_liked_me')
    )
  );
  return new;
exception when others then
  raise warning 'notify_like_received failed: %', sqlerrm;
  return new;
end;
$function$;

-- notify_match_created
CREATE OR REPLACE FUNCTION public.notify_match_created()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_trigger_user uuid;
  v_target uuid;
  v_other uuid;
  v_name text;
begin
  if coalesce(current_setting('app.icebreaker_send', true), '') = '1' then
    return new;
  end if;

  select l.liker_id into v_trigger_user
  from public.likes l
  where (l.liker_id = new.user1_id and l.liked_id = new.user2_id)
     or (l.liker_id = new.user2_id and l.liked_id = new.user1_id)
  order by l.created_at desc
  limit 1;

  for v_target in
    select u from unnest(array[new.user1_id, new.user2_id]) as u
    where v_trigger_user is null or u <> v_trigger_user
  loop
    v_other := case when v_target = new.user1_id then new.user2_id else new.user1_id end;
    select initcap(btrim(p.first_name)) into v_name from public.profiles p where p.id = v_other;

    perform net.http_post(
      url := 'https://tgjsyyihabsovironesw.supabase.co/functions/v1/send-push-notification',
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'x-cron-secret', (select value from public.internal_secrets where key = 'worker_cron_secret'), 'Authorization', 'Bearer ' || (select s.value from public.internal_secrets s where s.key = 'notification_cron_anon_key')
      ),
      body := jsonb_build_object(
        'title', 'It''s a match',
        'body', 'You and ' || coalesce(nullif(v_name, ''), 'someone new') || ' like each other. Say hello.',
        'userId', v_target,
        'type', 'match',
        'category', 'event',
        'kind', 'match',
        'dedupeKey', 'match:' || v_other,
        'data', jsonb_build_object('matchId', new.id, 'senderId', v_other)
      )
    );
  end loop;
  return new;
exception when others then
  raise warning 'notify_match_created failed: %', sqlerrm;
  return new;
end;
$function$;

-- notify_icebreaker_received
CREATE OR REPLACE FUNCTION public.notify_icebreaker_received()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_name text;
  v_preview text;
begin
  select initcap(btrim(p.first_name)) into v_name from public.profiles p where p.id = new.sender_id;
  v_preview := case when char_length(new.message) > 70 then left(new.message, 70) || '…' else new.message end;
  perform public.icebreaker_push(new.recipient_id, new.sender_id, new.match_id,
    coalesce(nullif(v_name, ''), 'Someone') || ' said hi',
    '"' || v_preview || '" · You have 24 hours to reply',
    'icebreaker:' || new.sender_id);
  return new;
exception when others then
  raise warning 'notify_icebreaker_received failed: %', sqlerrm;
  return new;
end;
$function$;

-- expire_icebreakers
CREATE OR REPLACE FUNCTION public.expire_icebreakers()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_n int := 0;
  r   record;
begin
  perform set_config('app.icebreaker_expiring', '1', true);
  for r in
    update public.icebreakers set status = 'expired', responded_at = now()
     where status = 'pending' and expires_at <= now()
    returning id, sender_id, recipient_id, match_id, created_like
  loop
    v_n := v_n + 1;
    -- they liked the sender too: that is a real match, keep the conversation
    if exists (select 1 from public.likes l where l.liker_id = r.recipient_id and l.liked_id = r.sender_id) then
      continue;
    end if;
    if r.match_id is not null then
      delete from public.chats c where c.match_id = r.match_id;
      delete from public.matches m where m.id = r.match_id;
    end if;
    if r.created_like then
      delete from public.likes l where l.liker_id = r.sender_id and l.liked_id = r.recipient_id;
    end if;
  end loop;
  perform set_config('app.icebreaker_expiring', '', true);

  -- a nudge when only 3 hours are left (once per hello)
  for r in
    update public.icebreakers set reminded_at = now()
     where status = 'pending' and reminded_at is null and expires_at > now() and expires_at <= now() + interval '3 hours'
    returning sender_id, recipient_id, match_id
  loop
    perform public.icebreaker_push(r.recipient_id, r.sender_id, r.match_id,
      coalesce((select initcap(btrim(p.first_name)) from public.profiles p where p.id = r.sender_id), 'Someone') || ' said hi',
      'You have 3 hours left to reply. Their message is in your chats.', 'icebreaker-reminder:' || r.match_id);
  end loop;
  return v_n;
end;
$function$;

-- activate_boost
CREATE OR REPLACE FUNCTION public.activate_boost()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_uid uuid := auth.uid();
  v_settings jsonb := public.boost_settings();
  v_active public.profile_boosts;
  v_premium boolean;
  v_kind text;
  v_minutes int;
  v_next timestamptz;
  v_row public.profile_boosts;
begin
  if v_uid is null then
    return jsonb_build_object('ok', false, 'error', 'not_authenticated');
  end if;

  -- One activation at a time per member (double taps, two devices).
  perform pg_advisory_xact_lock(hashtextextended('profile_boost:' || v_uid::text, 0));

  if not exists (select 1 from public.profiles p where p.id = v_uid and p.account_status = 'active') then
    return jsonb_build_object('ok', false, 'error', 'unavailable');
  end if;

  select * into v_active from public.profile_boosts b
  where b.user_id = v_uid and b.started_at <= now() and b.ends_at > now()
  order by b.ends_at desc limit 1;
  if found then
    return jsonb_build_object('ok', false, 'error', 'already_active', 'ends_at', v_active.ends_at,
                              'boost_id', v_active.id, 'kind', v_active.kind);
  end if;

  v_premium := public.user_is_premium_now(v_uid);
  if v_premium then
    v_kind := 'premium';
    v_minutes := (v_settings->>'premium_minutes')::int;
  else
    v_next := public.boost_next_free_at(v_uid);
    if v_next is not null then
      return jsonb_build_object('ok', false, 'error', 'free_used', 'next_free_at', v_next);
    end if;
    v_kind := 'free';
    v_minutes := (v_settings->>'free_minutes')::int;
  end if;

  insert into public.profile_boosts (user_id, kind, started_at, ends_at, start_push_at)
  values (v_uid, v_kind, now(), now() + make_interval(mins => v_minutes), now())
  returning * into v_row;

  -- Sent when this transaction commits (pg_net); never blocks the boost.
  perform public.boost_push(
    v_uid, 'Your Boost is on', 'You''re first in DripCheck for the next ' || v_minutes || ' minutes',
    'event', 'boost_started', 'boost_start:' || v_row.id,
    jsonb_build_object('action', 'open_boost', 'boostId', v_row.id));

  return jsonb_build_object(
    'ok', true,
    'boost_id', v_row.id,
    'kind', v_row.kind,
    'started_at', v_row.started_at,
    'ends_at', v_row.ends_at,
    'duration_minutes', v_minutes,
    'is_premium', v_premium,
    'server_now', now()
  );
end;
$function$;

-- send_boost_end_pushes
CREATE OR REPLACE FUNCTION public.send_boost_end_pushes(p_now timestamp with time zone DEFAULT NULL::timestamp with time zone, p_only_users uuid[] DEFAULT NULL::uuid[])
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_settings jsonb := public.boost_settings();
  v_now timestamptz := coalesce(p_now, now());
  v_live boolean := p_now is null or abs(extract(epoch from (p_now - now()))) < 120;
  rec record;
  v_hour int;
  v_result text;
  v_sent int := 0;
begin
  for rec in
    select b.id, b.user_id, b.kind, b.started_at, p.notification_permission,
           public.user_timezone(p.timezone, p.country_code) as tz
    from public.profile_boosts b
    join public.profiles p on p.id = b.user_id
    where b.end_push_at is null
      and b.ends_at <= v_now
      and b.ends_at > v_now - interval '30 minutes'
      and (p_only_users is null or b.user_id = any(p_only_users))
    for update of b skip locked
  loop
    begin
      v_result := null;
      begin
        v_hour := extract(hour from (v_now at time zone rec.tz))::int;
      exception when others then
        v_hour := extract(hour from (v_now at time zone 'UTC'))::int;
      end;

      if not coalesce((v_settings->>'end_push')::boolean, false) then
        v_result := 'disabled';
      elsif exists (select 1 from public.profile_boosts b2
                    where b2.user_id = rec.user_id and b2.started_at > rec.started_at and b2.started_at <= v_now) then
        v_result := 'boosted_again';
      elsif v_hour >= 22 or v_hour < 8 then
        v_result := 'quiet_hours';
      elsif coalesce(rec.notification_permission, '') = 'denied'
            or not exists (select 1 from public.push_tokens t where t.user_id = rec.user_id) then
        v_result := 'no_device';
      elsif v_live and public.user_last_active_at(rec.user_id)
                       > v_now - make_interval(mins => (v_settings->>'end_push_in_app_minutes')::int) then
        v_result := 'in_app';
      end if;

      if v_result is null then
        perform public.boost_push(
          rec.user_id, 'Your Boost has ended',
          case when rec.kind = 'premium' then 'Boost again any time.' else 'Your next free Boost is tomorrow.' end,
          'recommendation', 'boost_ended', 'boost_end:' || rec.id,
          jsonb_build_object('action', 'open_boost', 'boostId', rec.id));
        v_result := 'sent';
        v_sent := v_sent + 1;
      end if;

      update public.profile_boosts set end_push_at = v_now, end_push_result = v_result where id = rec.id;
    exception when others then
      raise warning 'send_boost_end_pushes: skipping boost % after error: %', rec.id, sqlerrm;
    end;
  end loop;
  return v_sent;
end;
$function$;

-- boost_nudge_copy
CREATE OR REPLACE FUNCTION public.boost_nudge_copy(p_variant integer, p_minutes integer)
 RETURNS TABLE(title text, body text)
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
  select v.title, v.body
  from (values
    (0, 'Evenings are busy', 'Boost now and be one of the first profiles people see.'),
    (1, 'Ready for a Boost?', 'Get seen first in DripCheck for ' || p_minutes || ' minutes.'),
    (2, 'Get seen first', 'Boost for ' || p_minutes || ' minutes and show up first in DripCheck.'),
    (3, 'Evening is a good time', 'Many people swipe in the evening. Boost to be seen first.')
  ) as v(n, title, body)
  where v.n = mod(abs(coalesce(p_variant, 0)), 4);
$function$;

-- like_reminder_copy
CREATE OR REPLACE FUNCTION public.like_reminder_copy(p_variant integer, p_premium boolean, p_name text, p_count integer)
 RETURNS TABLE(title text, body text)
 LANGUAGE plpgsql
 IMMUTABLE
 SET search_path TO ''
AS $function$
declare
  v integer := mod(abs(coalesce(p_variant, 0)), 4);
  n integer := greatest(coalesce(p_count, 1), 1);
  nm text := nullif(trim(coalesce(p_name, '')), '');
begin
  if p_premium and nm is not null then
    title := case v
      when 0 then nm || ' liked you'
      when 1 then nm || ' is curious about you'
      when 2 then 'You have a like from ' || nm
      else nm || ' likes you' end;
    body := case v
      when 0 then 'Like them back to start chatting.'
      when 1 then 'Like back to match. It only takes a second.'
      when 2 then 'Like back to match and say hello.'
      else case when n > 1 then 'And ' || (n - 1) || ' more ' || case when n = 2 then 'person likes' else 'people like' end || ' you too.'
                else 'Like back to start chatting.' end end;
  else
    title := case v
      when 0 then 'Someone new likes you'
      when 1 then 'Someone is curious about you'
      when 2 then case when n > 1 then n || ' people like you' else 'Someone likes you' end
      else 'You caught someone''s eye' end;
    body := case v
      when 0 then 'Open Liked Me to take a look.'
      when 1 then 'Open Liked Me to see your likes.'
      when 2 then 'Open Liked Me to take a look.'
      else 'Open Liked Me and make your move.' end;
  end if;
  return next;
end;
$function$;

-- recommendation_push_copy
CREATE OR REPLACE FUNCTION public.recommendation_push_copy(p_kind text, p_variant integer, p_viewer_name text, p_person text, p_count integer)
 RETURNS TABLE(title text, body text)
 LANGUAGE plpgsql
 IMMUTABLE
 SET search_path TO ''
AS $function$
declare
  v_name text := nullif(trim(coalesce(p_viewer_name, '')), '');
  v_n integer := greatest(coalesce(p_count, 1), 1);
  v_v integer := mod(abs(coalesce(p_variant, 0)), 4);
begin
  if p_kind = 'daily' then
    if v_n = 1 then
      title := case v_v
        when 0 then coalesce(v_name || ', your', 'Your') || ' pick for today is here'
        when 1 then 'Someone new picked for you'
        when 2 then 'Today''s pick is here'
        else coalesce(v_name || ', someone', 'Someone') || ' worth a hello' end;
      body := p_person || '. Take a look and say hi.';
    else
      title := case v_v
        when 0 then coalesce(v_name || ', your ', 'Your ') || v_n || ' picks are here'
        when 1 then v_n || ' people picked for you today'
        when 2 then 'Your daily picks are here'
        else coalesce(v_name || ', fresh', 'Fresh') || ' picks for you' end;
      body := case v_v
        when 0 then 'Starting with ' || p_person || '. Take a look.'
        when 1 then p_person || ' and ' || (v_n - 1) || ' more. Take a look.'
        when 2 then p_person || '. Take a look and say hi.'
        else p_person || ' • One hello is all it takes' end;
    end if;
  elsif p_kind = 'stretch' then
    title := case v_v
      when 0 then 'A little outside your usual'
      when 1 then 'Someone you might not expect'
      when 2 then coalesce(v_name || ', try', 'Try') || ' someone new tonight?'
      else 'Almost your type' end;
    body := case v_v
      when 0 then p_person || ' • Just outside your usual range'
      when 1 then p_person || '. Worth a hello?'
      when 2 then p_person || ' is just outside your filters. Worth a hello?'
      else p_person || '. A little outside your range, so why not say hi?' end;
  else
    title := case v_v
      when 0 then 'Your picks are still here'
      when 1 then 'Still deciding?'
      when 2 then coalesce(v_name || ', your', 'Your') || ' picks are ready when you are'
      else 'One hello could change your night' end;
    body := case v_v
      when 0 then p_person || '. Say hi when you''re ready.'
      when 1 then p_person || ' is one of today''s picks.'
      when 2 then p_person || ' • Tap to say hello'
      else p_person || ' is one of your picks today.' end;
  end if;
  return next;
end;
$function$;

-- send_recommendation_notifications
CREATE OR REPLACE FUNCTION public.send_recommendation_notifications(p_row_key text DEFAULT 'recommended'::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  rec record;
  v_picks public.recommendation_picks;
  v_excluded uuid[];
  v_open_in uuid[];
  v_stretch_ok boolean;
  v_candidate_id uuid;
  v_candidate record;
  v_kind text;
  v_count integer;
  v_trait text;
  v_age integer;
  v_title text;
  v_body text;
  v_data jsonb;
  v_name text;
  v_last_hour boolean;
  v_hold text;
  v_today date;
  v_first_hour integer;
  v_end_hour integer;
  v_min_gap interval := interval '3 hours';
begin
  if p_row_key not in ('recommended', 'similar') then
    raise exception 'send_recommendation_notifications: unsupported row key %', p_row_key;
  end if;
  v_first_hour := case p_row_key when 'recommended' then 11 else 18 end;
  v_end_hour := case p_row_key when 'recommended' then 14 else 20 end;

  for rec in
    select p.id, p.first_name, p.interests, p.languages, p.pets, p.relationship_intent,
           p.last_recommendation_sent_date, p.last_similar_sent_date, p.last_recommendation_sent_at,
           p.last_recommended_profile_id, z.tz, z.local_hour
    from public.profiles p
    cross join lateral (
      select public.user_timezone(p.timezone, p.country_code) as tz,
             extract(hour from (now() at time zone public.user_timezone(p.timezone, p.country_code)))::integer as local_hour
    ) z
    where p.account_status = 'active'
      and p.is_admin is not true
      and coalesce(p.notification_permission, '') <> 'denied'
      and exists (select 1 from public.push_tokens pt where pt.user_id = p.id)
      and z.local_hour between v_first_hour + mod(abs(hashtext(p.id::text || ((now() at time zone z.tz)::date)::text)), 2)
                           and v_end_hour
      and case p_row_key
            when 'recommended' then p.last_recommendation_sent_date is distinct from (now() at time zone z.tz)::date
            else p.last_similar_sent_date is distinct from (now() at time zone z.tz)::date
          end
      and (p.last_recommendation_sent_at is null
           or p.last_recommendation_sent_at < now() - v_min_gap
           or z.local_hour >= v_end_hour)
    order by p.last_recommendation_sent_at nulls first
    limit 20000
  loop
    begin
      v_today := (now() at time zone rec.tz)::date;
      v_last_hour := rec.local_hour >= v_end_hour;

      -- In the app right now, just got a like/match/message, or another push
      -- in the last 45 minutes: try next hour. The last hour sends regardless.
      if not v_last_hour then
        select h.hold_reason into v_hold from public.marketing_push_hold(rec.id, false, false, true) h;
        continue when v_hold is not null;
        continue when exists (
          select 1 from public.push_delivery_log l
          where l.user_id = rec.id and l.decision = 'sent' and l.created_at > now() - interval '45 minutes');
      end if;

      v_picks := public.ensure_recommendation_picks(rec.id);
      v_excluded := public.recommendation_excluded_ids(rec.id);
      -- Undecided picks, in order. The push only ever features someone current
      -- (active, not archived): the app's Circle deep link can't open archived
      -- profiles. Archived picks still count toward "your N picks".
      v_count := (
        select count(*) from unnest(coalesce(v_picks.profile_ids, '{}'::uuid[])) x
        join public.profiles cp on cp.id = x
        where not (x = any(v_excluded)) and cp.account_status = 'active');
      v_open_in := array(
        select x from unnest(coalesce(v_picks.in_range_ids, '{}'::uuid[])) with ordinality u(x, o)
        join public.profiles cp on cp.id = u.x
        where not (x = any(v_excluded)) and cp.account_status = 'active' and cp.is_archived is not true
        order by o);
      v_stretch_ok := v_picks.out_of_range_id is not null
        and not (v_picks.out_of_range_id = any(v_excluded))
        and exists (select 1 from public.profiles cp where cp.id = v_picks.out_of_range_id
                    and cp.account_status = 'active' and cp.is_archived is not true);

      v_candidate_id := null;
      v_kind := null;
      if p_row_key = 'recommended' then
        if cardinality(v_open_in) > 0 then
          v_candidate_id := v_open_in[1]; v_kind := 'daily';
        elsif v_stretch_ok then
          v_candidate_id := v_picks.out_of_range_id; v_kind := 'daily';
        end if;
      else
        if v_stretch_ok and v_picks.out_of_range_id is distinct from v_picks.midday_profile_id then
          v_candidate_id := v_picks.out_of_range_id; v_kind := 'stretch';
        else
          select x into v_candidate_id from unnest(v_open_in) x
          where x is distinct from v_picks.midday_profile_id limit 1;
          v_candidate_id := coalesce(v_candidate_id, v_open_in[1]);
          if v_candidate_id is not null then v_kind := 'reminder'; end if;
        end if;
      end if;

      v_name := nullif(trim(rec.first_name), '');
      if v_candidate_id is not null then
        select first_name, date_of_birth, city, interests, languages, pets, relationship_intent
        into v_candidate from public.profiles where id = v_candidate_id;
        if nullif(trim(coalesce(v_candidate.first_name, '')), '') is null then
          v_candidate_id := null;
        end if;
      end if;

      if v_candidate_id is not null then
        v_trait := public.pick_shared_trait(
          rec.interests, rec.languages, rec.pets, rec.relationship_intent,
          v_candidate.interests, v_candidate.languages, v_candidate.pets, v_candidate.relationship_intent);
        v_age := case when v_candidate.date_of_birth is not null
          then extract(year from age(v_candidate.date_of_birth))::int end;
        select c.title, c.body into v_title, v_body
        from public.recommendation_push_copy(
          v_kind,
          abs(hashtext(rec.id::text || v_today::text || p_row_key)),
          v_name,
          public.build_profile_push_body(v_candidate.first_name, v_age, v_candidate.city, v_trait),
          v_count) c;
        v_data := jsonb_build_object(
          'action', 'open_circle_profile',
          'profileId', v_candidate_id,
          'senderId', v_candidate_id,
          'picksDate', v_today::text,
          'pickKind', case when v_candidate_id = v_picks.out_of_range_id then 'out_of_range' else 'in_range' end);
      elsif p_row_key = 'similar' then
        v_title := coalesce(v_name || ', people', 'People') || ' you might click with';
        v_body := 'Take a look and see who catches your eye.';
        v_data := jsonb_build_object('action', 'open_discover');
      else
        v_title := coalesce(v_name || ', new', 'New') || ' people to meet';
        v_body := 'See who''s on DripLove today.';
        v_data := jsonb_build_object('action', 'open_discover');
      end if;

      perform net.http_post(
        url := 'https://tgjsyyihabsovironesw.supabase.co/functions/v1/send-push-notification',
        headers := jsonb_build_object(
          'Content-Type', 'application/json',
          'x-cron-secret', (select value from public.internal_secrets where key = 'worker_cron_secret'),
          'Authorization', 'Bearer ' || (select value from public.internal_secrets where key = 'notification_cron_anon_key')
        ),
        body := jsonb_build_object(
          'title', v_title,
          'body', v_body,
          'userId', rec.id,
          'type', 'system',
          'category', 'recommendation',
          'kind', p_row_key,
          'dedupeKey', p_row_key || ':' || v_today::text,
          'data', v_data
        )
      );

      if v_picks.user_id is not null then
        if p_row_key = 'recommended' then
          update public.recommendation_picks set midday_profile_id = v_candidate_id
          where user_id = v_picks.user_id and pick_date = v_picks.pick_date;
        else
          update public.recommendation_picks set evening_profile_id = v_candidate_id
          where user_id = v_picks.user_id and pick_date = v_picks.pick_date;
        end if;
      end if;

      if p_row_key = 'recommended' then
        update public.profiles
        set last_recommendation_sent_date = v_today,
            last_recommendation_sent_at = now(),
            last_recommended_profile_id = coalesce(v_candidate_id, last_recommended_profile_id)
        where id = rec.id;
      else
        update public.profiles
        set last_similar_sent_date = v_today,
            last_recommendation_sent_at = now(),
            last_recommended_profile_id = coalesce(v_candidate_id, last_recommended_profile_id)
        where id = rec.id;
      end if;
    exception when others then
      raise warning 'send_recommendation_notifications(%): skipping user % after error: %', p_row_key, rec.id, sqlerrm;
    end;
  end loop;
end;
$function$;

-- send_reengagement_notifications
CREATE OR REPLACE FUNCTION public.send_reengagement_notifications()
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  rec record;
  v_is_premium boolean;
  v_candidate_id uuid;
  v_candidate record;
  v_trait text;
  v_age integer;
  v_title text;
  v_body text;
  v_allowed boolean;
begin
  for rec in
    select p.id as user_id, p.first_name, p.interests, p.languages, p.pets,
           p.adinkra_symbols, p.communication_style, p.love_style,
           p.relationship_intent, p.family_plans,
           p.gender, p.preference, p.country_code, p.last_reengagement_sent_at
    from public.profiles p
    where p.account_status = 'active'
      and p.is_admin is not true
      and p.last_login_at is not null
      and p.last_login_at < now() - interval '24 hours'
      and exists (select 1 from public.push_tokens pt where pt.user_id = p.id)
      and (
        p.last_reengagement_sent_at is null
        or p.last_reengagement_sent_at < now() - interval '10 hours'
      )
      -- Gone 30+ days: push_eligibility never allows these, so don't try.
      and public.user_last_active_at(p.id) > now() - interval '30 days'
    order by p.last_reengagement_sent_at nulls first
    limit 2000
  loop
    -- Isolates one user's failure (a slow query, an unexpected null, a
    -- transient error) from the rest of the batch.
    begin
      select exists (
        select 1 from public.user_subscriptions us
        where us.user_id = rec.user_id
          and us.plan_name = 'premium'
          and us.status in ('active', 'cancelled')
          and (us.expires_at is null or us.expires_at > now())
      ) into v_is_premium;

      if v_is_premium then
        if rec.last_reengagement_sent_at is not null and rec.last_reengagement_sent_at > now() - interval '10 hours' then
          continue;
        end if;
      else
        if rec.last_reengagement_sent_at is not null and rec.last_reengagement_sent_at > now() - interval '24 hours' then
          continue;
        end if;
      end if;

      -- Night time, the daily budget or smart quiet: try again next hour.
      select e.allowed into v_allowed
      from public.push_eligibility(rec.user_id, 'engagement', 'reengagement', null) e;
      if not coalesce(v_allowed, false) then
        continue;
      end if;

      v_candidate_id := null;
      select pid into v_candidate_id
      from (
        select unnest(profile_ids) as pid
        from public.circle_row_batches
        where user_id = rec.user_id and row_key = 'recommended'
      ) candidates
      where not exists (select 1 from public.likes l where l.liker_id = rec.user_id and l.liked_id = candidates.pid)
        and not exists (select 1 from public.passes ps where ps.passer_id = rec.user_id and ps.passed_id = candidates.pid)
        and not exists (
          select 1 from public.matches m
          where (m.user1_id = rec.user_id and m.user2_id = candidates.pid)
             or (m.user2_id = rec.user_id and m.user1_id = candidates.pid)
        )
        and not exists (
          select 1 from public.blocks b
          where (b.blocker_id = rec.user_id and b.blocked_id = candidates.pid)
             or (b.blocker_id = candidates.pid and b.blocked_id = rec.user_id)
        )
      limit 1;

      if v_candidate_id is null then
        select cand.id into v_candidate_id
        from public.profiles cand
        where cand.account_status = 'active'
          and cand.is_admin is not true
          and cand.is_archived is not true
          and cand.id <> rec.user_id
          and cand.country_code = rec.country_code
          and (rec.preference = 'everyone' or cand.gender = rec.preference)
          and (cand.preference = 'everyone' or cand.preference = rec.gender)
          and exists (
            select 1 from public.user_images ui
            where ui.user_id = cand.id and ui.is_approved = true and ui.image_order <> -1
          )
          and not exists (select 1 from public.likes l where l.liker_id = rec.user_id and l.liked_id = cand.id)
          and not exists (select 1 from public.passes ps where ps.passer_id = rec.user_id and ps.passed_id = cand.id)
          and not exists (
            select 1 from public.matches m
            where (m.user1_id = rec.user_id and m.user2_id = cand.id)
               or (m.user2_id = rec.user_id and m.user1_id = cand.id)
          )
          and not exists (
            select 1 from public.blocks b
            where (b.blocker_id = rec.user_id and b.blocked_id = cand.id)
               or (b.blocker_id = cand.id and b.blocked_id = rec.user_id)
          )
        order by
          (coalesce(rec.interests, '{}'::text[]) && coalesce(cand.interests, '{}'::text[])) desc,
          cand.feed_random_weight
        limit 1;
      end if;

      if v_candidate_id is null then
        continue;
      end if;

      select first_name, date_of_birth, city, country, interests, languages,
             pets, adinkra_symbols, communication_style, love_style,
             relationship_intent, family_plans
      into v_candidate
      from public.profiles
      where id = v_candidate_id;

      if nullif(trim(v_candidate.first_name), '') is null then
        continue;
      end if;

      v_trait := public.pick_shared_trait(
        rec.interests, rec.languages, rec.pets, rec.relationship_intent,
        v_candidate.interests, v_candidate.languages, v_candidate.pets,
        v_candidate.relationship_intent
      );

      v_age := case when v_candidate.date_of_birth is not null
        then extract(year from age(v_candidate.date_of_birth))::int
        else null end;

      v_title := coalesce(nullif(trim(rec.first_name), '') || ', meet ', 'Meet ') || v_candidate.first_name;

      v_body := public.build_profile_push_body(
        v_candidate.first_name, v_age, v_candidate.city, v_trait
      );

      perform net.http_post(
        url := 'https://tgjsyyihabsovironesw.supabase.co/functions/v1/send-push-notification',
        headers := jsonb_build_object(
          'Content-Type', 'application/json',
          'x-cron-secret', (select value from public.internal_secrets where key = 'worker_cron_secret'), 'Authorization', 'Bearer ' || (select value from public.internal_secrets where key = 'notification_cron_anon_key')
        ),
        body := jsonb_build_object(
          'title', v_title,
          'body', v_body,
          'userId', rec.user_id,
          'type', 'system',
          'data', jsonb_build_object(
            'action', 'open_circle_profile',
            'profileId', v_candidate_id,
            'senderId', v_candidate_id
          )
        )
      );

      update public.profiles set last_reengagement_sent_at = now() where id = rec.user_id;
    exception when others then
      raise warning 'send_reengagement_notifications: skipping user % after error: %', rec.user_id, sqlerrm;
    end;
  end loop;
end;
$function$;

-- send_streak_reminder_notifications
CREATE OR REPLACE FUNCTION public.send_streak_reminder_notifications()
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  rec record;
  v_today date := (now() at time zone 'utc')::date;
  v_utc_hour integer := extract(hour from (now() at time zone 'utc'))::integer;
  v_allowed boolean;
begin
  for rec in
    select p.id as user_id, p.current_streak,
           extract(hour from (now() at time zone public.user_timezone(p.timezone, p.country_code)))::integer as local_hour
    from public.profiles p
    where p.account_status = 'active'
      and p.is_admin is not true
      and p.current_streak > 0
      and p.last_streak_date = v_today - 1
      and p.last_streak_reminder_sent_date is distinct from v_today
      and exists (select 1 from public.push_tokens pt where pt.user_id = p.id)
    limit 5000
  loop
    begin
      -- Their early evening; streaks run on UTC days, so in the day's last
      -- three UTC hours any local daytime hour will do.
      continue when not (rec.local_hour between 17 and 20
                         or (v_utc_hour >= 21 and rec.local_hour between 8 and 21));
      select e.allowed into v_allowed
      from public.push_eligibility(rec.user_id, 'engagement', 'streak_reminder', null) e;
      continue when not coalesce(v_allowed, false);

      perform net.http_post(
        url := 'https://tgjsyyihabsovironesw.supabase.co/functions/v1/send-push-notification',
        headers := jsonb_build_object(
          'Content-Type', 'application/json',
          'x-cron-secret', (select value from public.internal_secrets where key = 'worker_cron_secret'), 'Authorization', 'Bearer ' || (select value from public.internal_secrets where key = 'notification_cron_anon_key')
        ),
        body := jsonb_build_object(
          'title', 'Keep your ' || rec.current_streak || '-day streak going',
          'body', 'A quick visit today keeps it alive.',
          'userId', rec.user_id,
          'type', 'system',
          'data', jsonb_build_object('action', 'open_discover', 'showStreakBanner', true)
        )
      );

      update public.profiles set last_streak_reminder_sent_date = v_today where id = rec.user_id;
    exception when others then
      raise warning 'send_streak_reminder_notifications: skipping user % after error: %', rec.user_id, sqlerrm;
    end;
  end loop;
end;
$function$;

-- send_streak_broken_notifications
CREATE OR REPLACE FUNCTION public.send_streak_broken_notifications()
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  rec record;
  v_today date := (now() at time zone 'utc')::date;
  v_allowed boolean;
begin
  for rec in
    select p.id as user_id
    from public.profiles p
    where p.account_status = 'active'
      and p.is_admin is not true
      and p.current_streak > 0
      and p.last_streak_date <= v_today - 2
      and exists (select 1 from public.push_tokens pt where pt.user_id = p.id)
    limit 5000
  loop
    begin
      select e.allowed into v_allowed
      from public.push_eligibility(rec.user_id, 'engagement', 'streak_ended', null) e;
      if coalesce(v_allowed, false) then
        perform net.http_post(
          url := 'https://tgjsyyihabsovironesw.supabase.co/functions/v1/send-push-notification',
          headers := jsonb_build_object(
            'Content-Type', 'application/json',
            'x-cron-secret', (select value from public.internal_secrets where key = 'worker_cron_secret'), 'Authorization', 'Bearer ' || (select value from public.internal_secrets where key = 'notification_cron_anon_key')
          ),
          body := jsonb_build_object(
            'title', 'Start a fresh streak',
            'body', 'Your last streak ended. Open DripLove today to begin a new one.',
            'userId', rec.user_id,
            'type', 'system',
            'data', jsonb_build_object('action', 'open_discover')
          )
        );
      end if;
      update public.profiles set current_streak = 0 where id = rec.user_id;
    exception when others then
      raise warning 'send_streak_broken_notifications: skipping user % after error: %', rec.user_id, sqlerrm;
    end;
  end loop;
end;
$function$;

-- send_game_notifications
CREATE OR REPLACE FUNCTION public.send_game_notifications(p_remaining_days integer DEFAULT 1)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  rec record;
  v_title text;
  v_body text;
  v_pick integer;
  v_allowed boolean;
begin
  for rec in
    select p.id, p.gender, z.local_now, date_trunc('week', z.local_now)::date as week_start,
           -- Each member's own game day this week: Tue, Thu or Sun.
           (array[2, 4, 7])[1 + mod(abs(hashtext(p.id::text || date_trunc('week', z.local_now)::date::text)), 3)] as game_day
    from public.profiles p
    cross join lateral (
      select now() at time zone public.user_timezone(p.timezone, p.country_code) as local_now
    ) z
    where p.account_status = 'active'
      and p.is_admin is not true
      and exists (select 1 from public.push_tokens pt where pt.user_id = p.id)
      and extract(isodow from z.local_now) in (2, 4, 7)
      and extract(hour from z.local_now) between 11 and 19
      and p.last_game_notification_sent_week is distinct from date_trunc('week', z.local_now)::date
    limit 20000
  loop
    begin
      -- On their day, or a later game day this week if that one didn't work out.
      continue when extract(isodow from rec.local_now) < rec.game_day;
      select e.allowed into v_allowed
      from public.push_eligibility(rec.id, 'engagement', 'game', null) e;
      continue when not coalesce(v_allowed, false);

      v_pick := floor(random() * 4)::int;
      case v_pick
        when 0 then
          v_title := 'How smooth are your lines?';
          v_body := 'Play Test Your Toast and find out.';
        when 1 then
          v_title := 'One message, one shot';
          v_body := 'Play Shoot Your Shot and sharpen your opener.';
        when 2 then
          v_title := 'Red flag or green flag?';
          v_body := 'Test your dating instincts in a quick game.';
        else
          v_title := 'Practice makes perfect';
          v_body := 'Warm up your chat skills with a quick game.';
      end case;

      perform net.http_post(
        url := 'https://tgjsyyihabsovironesw.supabase.co/functions/v1/send-push-notification',
        headers := jsonb_build_object(
          'Content-Type', 'application/json',
          'x-cron-secret', (select value from public.internal_secrets where key = 'worker_cron_secret'), 'Authorization', 'Bearer ' || (select value from public.internal_secrets where key = 'notification_cron_anon_key')
        ),
        body := jsonb_build_object(
          'title', v_title,
          'body', v_body,
          'userId', rec.id,
          'type', 'system',
          'data', jsonb_build_object('action', 'open_games')
        )
      );

      update public.profiles set last_game_notification_sent_week = rec.week_start where id = rec.id;
    exception when others then
      raise warning 'send_game_notifications: skipping user % after error: %', rec.id, sqlerrm;
    end;
  end loop;
end;
$function$;

-- process_pending_welcome_notifications
CREATE OR REPLACE FUNCTION public.process_pending_welcome_notifications()
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  rec record;
begin
  for rec in
    select id, user_id
    from public.pending_welcome_notifications
    where sent = false and send_at <= now()
    order by send_at
    limit 50
  loop
    perform net.http_post(
      url := 'https://tgjsyyihabsovironesw.supabase.co/functions/v1/send-push-notification',
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'x-cron-secret', (select value from public.internal_secrets where key = 'worker_cron_secret'), 'Authorization', 'Bearer ' || (select value from public.internal_secrets where key = 'notification_cron_anon_key')
      ),
      body := jsonb_build_object(
        'title', 'Welcome to DripLove',
        'body', 'Add a few details so the right people find you.',
        'userId', rec.user_id,
        'type', 'system',
        'category', 'transactional',
        'kind', 'welcome',
        'data', jsonb_build_object('action', 'open_discover')
      )
    );

    update public.pending_welcome_notifications
      set sent = true
      where id = rec.id;
  end loop;
end;
$function$;

-- create_message_notification
CREATE OR REPLACE FUNCTION public.create_message_notification()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  receiver_id UUID;
  sender_name TEXT;
BEGIN
  SELECT CASE WHEN m.user1_id = NEW.sender_id THEN m.user2_id ELSE m.user1_id END INTO receiver_id
  FROM public.matches m WHERE m.id = NEW.match_id;

  IF receiver_id IS NULL THEN RETURN NEW; END IF;
  IF EXISTS (SELECT 1 FROM public.blocks b
             WHERE (b.blocker_id = NEW.sender_id AND b.blocked_id = receiver_id)
                OR (b.blocker_id = receiver_id AND b.blocked_id = NEW.sender_id)) THEN
    RETURN NEW;
  END IF;

  SELECT CONCAT(first_name, ' ', last_name) INTO sender_name FROM public.profiles WHERE id = NEW.sender_id;

  INSERT INTO public.notifications (user_id, type, title, message, related_user_id)
  VALUES (receiver_id, 'message', 'New message', sender_name || ' sent you a message', NEW.sender_id);

  RETURN NEW;
END;
$function$;

-- admin_create_match
CREATE OR REPLACE FUNCTION public.admin_create_match(p_user1_id uuid, p_user2_id uuid)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_existing_match uuid;
  v_match_id uuid;
  v_is_admin boolean;
  v_user1_name text;
  v_user2_name text;
BEGIN
  -- Check if caller is admin
  SELECT is_admin INTO v_is_admin
  FROM profiles 
  WHERE id = auth.uid();
  
  IF v_is_admin IS NULL OR v_is_admin = false THEN
    RETURN json_build_object(
      'success', false,
      'error', 'Only admins can create manual matches'
    );
  END IF;

  -- Validate that user1_id is not equal to user2_id FIRST
  IF p_user1_id = p_user2_id THEN
    RETURN json_build_object(
      'success', false,
      'error', 'Cannot match a user with themselves. User IDs are identical.'
    );
  END IF;

  -- Validate that both users exist and get their names
  SELECT first_name INTO v_user1_name
  FROM profiles WHERE id = p_user1_id;
  
  IF v_user1_name IS NULL THEN
    RETURN json_build_object(
      'success', false,
      'error', 'User 1 not found (ID: ' || p_user1_id::text || ')'
    );
  END IF;

  SELECT first_name INTO v_user2_name
  FROM profiles WHERE id = p_user2_id;
  
  IF v_user2_name IS NULL THEN
    RETURN json_build_object(
      'success', false,
      'error', 'User 2 not found (ID: ' || p_user2_id::text || ')'
    );
  END IF;

  -- Check if match already exists (in either direction)
  SELECT id INTO v_existing_match
  FROM matches
  WHERE (user1_id = p_user1_id AND user2_id = p_user2_id)
     OR (user1_id = p_user2_id AND user2_id = p_user1_id);

  IF v_existing_match IS NOT NULL THEN
    RETURN json_build_object(
      'success', false,
      'error', 'Match already exists between ' || v_user1_name || ' and ' || v_user2_name
    );
  END IF;

  -- Check if either user has blocked the other
  IF EXISTS (
    SELECT 1 FROM blocks
    WHERE (blocker_id = p_user1_id AND blocked_id = p_user2_id)
       OR (blocker_id = p_user2_id AND blocked_id = p_user1_id)
  ) THEN
    RETURN json_build_object(
      'success', false,
      'error', 'Cannot create match - one user has blocked the other'
    );
  END IF;

  -- Create the match
  INSERT INTO matches (user1_id, user2_id, created_at, user1_unread_count, user2_unread_count)
  VALUES (p_user1_id, p_user2_id, now(), 0, 0)
  RETURNING id INTO v_match_id;

  -- Create mutual likes if they don't exist
  INSERT INTO likes (liker_id, liked_id, created_at)
  VALUES (p_user1_id, p_user2_id, now())
  ON CONFLICT (liker_id, liked_id) DO NOTHING;

  INSERT INTO likes (liker_id, liked_id, created_at)
  VALUES (p_user2_id, p_user1_id, now())
  ON CONFLICT (liker_id, liked_id) DO NOTHING;

  -- Send normal match notification to user1 (about user2)
  INSERT INTO notifications (user_id, type, title, message, related_user_id, is_read)
  VALUES (
    p_user1_id,
    'match',
    'New match',
    'You and ' || v_user2_name || ' like each other. Say hello.',
    p_user2_id,
    false
  );

  -- Send normal match notification to user2 (about user1)
  INSERT INTO notifications (user_id, type, title, message, related_user_id, is_read)
  VALUES (
    p_user2_id,
    'match',
    'New match',
    'You and ' || v_user1_name || ' like each other. Say hello.',
    p_user1_id,
    false
  );

  -- Return success with details
  RETURN json_build_object(
    'success', true,
    'match_id', v_match_id,
    'message', 'Match created successfully between ' || v_user1_name || ' and ' || v_user2_name
  );

EXCEPTION
  WHEN OTHERS THEN
    RETURN json_build_object(
      'success', false,
      'error', 'Database error: ' || SQLERRM
    );
END;
$function$;

-- Weekly rotation pushes (scheduled_broadcasts, repeat_type = rotation)
update public.scheduled_broadcasts set title = 'A lot can change', updated_at = now()
  where id = '1f06aca6-1c33-491e-b0b2-a8ec5b09240f' and title = 'A lot can change ✨';
update public.scheduled_broadcasts set title = 'Add a recent photo', updated_at = now()
  where id = 'f35f0cd1-fadd-45b3-be4e-7f14b09e0433' and title = 'Add a recent photo 📷';
update public.scheduled_broadcasts set title = 'Afternoon check-in', updated_at = now()
  where id = 'aa28342e-3273-43b3-8a8a-9bb8bf5b5f49' and title = 'Afternoon check-in ☀️';
update public.scheduled_broadcasts set title = 'Ask a question', updated_at = now()
  where id = 'ab3dd5fd-f66d-4b65-ad0f-fe0dd54c3ecc' and title = 'Ask a question ❓';
update public.scheduled_broadcasts set title = 'Be yourself', updated_at = now()
  where id = 'bebc4754-3dfb-4fee-abb6-bd7e470de9ec' and title = 'Be yourself 🌟';
update public.scheduled_broadcasts set title = 'End the day well', updated_at = now()
  where id = '58b60cb9-a61f-426a-9b5c-c2f3ba088b56' and title = 'End the day well 🌙';
update public.scheduled_broadcasts set title = 'Evening plans?', updated_at = now()
  where id = '91861b51-dad5-4170-8c6e-1cc96c0fa5fe' and title = 'Evening plans? 🌙';
update public.scheduled_broadcasts set title = 'Explore somewhere new', message = 'Your Premium includes up to 3 extra countries. Try a new one this week.', updated_at = now()
  where id = '66055fe3-0c52-44a9-89f2-c0891f711cb7' and title = 'Explore somewhere new ✈️';
update public.scheduled_broadcasts set title = 'Fresh faces today', updated_at = now()
  where id = '22ffd10c-539e-46db-8ba3-2e89cbaa71f7' and title = 'Fresh faces today 🌼';
update public.scheduled_broadcasts set title = 'Fresh start', updated_at = now()
  where id = 'a70f64c5-2519-47c4-8bb1-2079f4757286' and title = 'Fresh start ☀️';
update public.scheduled_broadcasts set title = 'Friday energy', updated_at = now()
  where id = 'd585e502-a713-4204-a665-d19b5d114b4d' and title = 'Friday energy ✨';
update public.scheduled_broadcasts set title = 'Get noticed', updated_at = now()
  where id = '30f28ec1-5d8b-4a82-8041-1764142e30bd' and title = 'Get noticed 📸';
update public.scheduled_broadcasts set title = 'Good morning', updated_at = now()
  where id = '55308277-921c-44c6-a9bc-a08a94d53e2a' and title = 'Good morning ☕';
update public.scheduled_broadcasts set title = 'Keep it going', updated_at = now()
  where id = '7b6460eb-5d4e-42f9-a9cc-8a2625e1f374' and title = 'Keep it going 🔥';
update public.scheduled_broadcasts set title = 'Love has no borders', message = 'Your Premium unlocks up to 3 more countries. Switch it up and meet someone new.', updated_at = now()
  where id = '28ddd60b-8e6b-4138-822b-10fd2f6efa93' and title = 'Love has no borders 🌍';
update public.scheduled_broadcasts set title = 'Love has no borders', message = 'Your match might be in another country. Premium lets you explore up to 3 more.', updated_at = now()
  where id = 'd0d9fefa-4364-4f03-9d22-e4544c51074f' and title = 'Love has no borders 🌍';
update public.scheduled_broadcasts set title = 'Lunch break?', updated_at = now()
  where id = '13c5edfd-ad8b-4a28-b81a-e1fb7cd7a263' and title = 'Lunch break? 🍽️';
update public.scheduled_broadcasts set title = 'Make a move', updated_at = now()
  where id = '6ff779be-e918-40b3-9601-0c7a4613463a' and title = 'Make a move 💬';
update public.scheduled_broadcasts set title = 'Make today count', updated_at = now()
  where id = '8cb34447-d639-4876-a9f4-db9a88730cea' and title = 'Make today count ✨';
update public.scheduled_broadcasts set title = 'Meet beyond borders', message = 'Premium lets you explore up to 3 more countries. Your match could be anywhere.', updated_at = now()
  where id = '073ffe9d-010b-4473-9705-7049f5d5836f' and title = 'Meet beyond borders ✈️';
update public.scheduled_broadcasts set title = 'Midweek moment', updated_at = now()
  where id = 'e858eb76-9972-4fb3-ab87-21dcdfe568f4' and title = 'Midweek moment 💬';
update public.scheduled_broadcasts set title = 'New faces', updated_at = now()
  where id = '5a7d3532-077b-4b18-813b-7e5cf6879e0f' and title = 'New faces 👀';
update public.scheduled_broadcasts set title = 'One small step', updated_at = now()
  where id = 'eda7b193-a144-44ab-8f58-59fbb3b092c9' and title = 'One small step 💌';
update public.scheduled_broadcasts set title = 'Open to something new?', updated_at = now()
  where id = '3961bca4-5857-44a2-96e3-ff730b17a2ad' and title = 'Open to something new? 🌍';
update public.scheduled_broadcasts set title = 'Curious who likes you?', message = 'New people join every day. With Premium, you see everyone who likes you.', updated_at = now()
  where id = '73950389-a1b2-427e-b423-33d7bac8d76e' and title = 'People are noticing you 👀';
update public.scheduled_broadcasts set title = 'Pick up where you left off', updated_at = now()
  where id = 'cdd258f5-11d3-44c0-8ed4-7af16ba88940' and title = 'Pick up where you left off 💬';
update public.scheduled_broadcasts set title = 'Profile check', updated_at = now()
  where id = '0dbf46d8-9cb0-4444-8cf0-da3e8e94a61a' and title = 'Profile check ✨';
update public.scheduled_broadcasts set title = 'Quality over quantity', updated_at = now()
  where id = '18c64465-91ce-4dad-8c55-519f6a74d360' and title = 'Quality over quantity 💎';
update public.scheduled_broadcasts set title = 'Say hello', updated_at = now()
  where id = 'bec2f03a-0674-4d07-bd05-3269cdc9d083' and title = 'Say hello 💌';
update public.scheduled_broadcasts set title = 'Say something real', updated_at = now()
  where id = 'a2f6fc28-3b71-493d-9265-cbcc265d943b' and title = 'Say something real 💬';
update public.scheduled_broadcasts set title = 'See who likes you', message = 'Premium shows you everyone who liked your profile, so you can like them back.', updated_at = now()
  where id = 'b93feccc-a8f8-4c1b-8eea-1a05391012ca' and title = 'See who likes you 💖';
update public.scheduled_broadcasts set title = 'Something real', updated_at = now()
  where id = '214c8d27-8943-4119-a9b2-9c5641b81909' and title = 'Something real 🤍';
update public.scheduled_broadcasts set title = 'Stand out', message = 'A full profile helps people get to know you. Add a new photo or a few details.', updated_at = now()
  where id = 'dce32385-0248-496b-b947-fd13b1df5486' and title = 'Stand out ⭐';
update public.scheduled_broadcasts set title = 'Start with hello', updated_at = now()
  where id = '9577c635-2cd7-42e6-b905-d3c88a9c0be7' and title = 'Start with hello 👋';
update public.scheduled_broadcasts set title = 'Still curious?', updated_at = now()
  where id = '2cd84fa6-d0af-45b6-a3c8-8701ab6c8578' and title = 'Still curious? 👀';
update public.scheduled_broadcasts set title = 'Sunday reset', updated_at = now()
  where id = '41e85b5d-7d40-4b50-b475-ac712389b267' and title = 'Sunday reset 🤍';
update public.scheduled_broadcasts set title = 'Swipe smarter', updated_at = now()
  where id = '33bc0512-a0c1-48f4-994b-1d090de054b8' and title = 'Swipe smarter ⚡';
update public.scheduled_broadcasts set title = 'Take a look', updated_at = now()
  where id = '9e39b532-f5e1-4074-8254-306e7f7ba597' and title = 'Take a look 💫';
update public.scheduled_broadcasts set title = 'Tonight?', updated_at = now()
  where id = '6d5fcd24-5474-4cd5-bdf3-abf8b9dff407' and title = 'Tonight? ❤️';
update public.scheduled_broadcasts set title = 'We miss you', message = 'Your profile is still here. Come see who''s new.', updated_at = now()
  where id = '508fc833-bd62-48f4-a836-0a7ad7d87b2a' and title = 'We miss you 💜';
update public.scheduled_broadcasts set title = 'We saved you a spot', updated_at = now()
  where id = 'e05e72e5-2cf6-48aa-a932-67aa373decd1' and title = 'We saved you a spot 💌';
update public.scheduled_broadcasts set title = 'Weekend mood', updated_at = now()
  where id = '23acdf62-bd93-4bf6-af1b-9a6f1cfd1216' and title = 'Weekend mood 🎉';
update public.scheduled_broadcasts set title = 'Who''s your type?', updated_at = now()
  where id = '8c8e0ee2-4953-42a5-b3a7-1ca11f746104' and title = 'Who''s your type? 💫';
update public.scheduled_broadcasts set title = 'Check your Liked Me', message = 'With Premium you can see everyone who likes you. Take a look.', updated_at = now()
  where id = '45f813e4-87a7-4004-bb21-d0dd8ffcd562' and title = 'Your admirers are waiting ❤️';
update public.scheduled_broadcasts set title = 'Your likes are here', updated_at = now()
  where id = 'd7652163-12be-4efe-8a21-b04c49109f95' and title = 'Your likes are waiting 💖';
update public.scheduled_broadcasts set title = 'Your next hello', updated_at = now()
  where id = 'e07f9c09-bc12-4c76-93a9-48de304eecf9' and title = 'Your next hello 👋';
update public.scheduled_broadcasts set title = 'Your type is out there', updated_at = now()
  where id = '8178d34e-aa43-4bcd-8fdc-05c0f99c25ab' and title = 'Your type is out there 💘';

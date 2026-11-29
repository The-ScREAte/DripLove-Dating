-- APPLIED 2026-11-29 after review (written by the notifications sweep, 2026-11-29). Review, then apply.
--
-- Notification copy, spacing and tap targets. Every function below is its LIVE definition
-- (pg_get_functiondef) with only the lines named here changed.
--
-- Copy
--   * push_name() / push_place(): names and towns as people expect to read them - first name only,
--     "PRINCE" / "arofah" -> "Prince" / "Arofah" (mixed case such as "McKenzie" is left alone),
--     "Uk" -> "UK". Used by every push that names someone.
--   * build_profile_push_body(): "Nana, 37, Accra" instead of "Nana • 37 • Accra • Serious".
--   * recommendation_push_copy(): the three bodies that used " • " are full sentences now.
--   * send_reengagement_notifications(): body "37, Accra. You both love music." (the name is
--     already in the title - "Thalia, meet Davis" - and only a trait they really share is named).
--   * smart_suggestion_copy(): "A match for your vibe" (it is not a match) -> "Someone who fits
--     your vibe"; the no-tease fallback no longer repeats "Someone could be your type".
--     Premium titles read "Nana could be your type" (was "Nana, 37 could be your type").
--     send_smart_suggestions() rotates the 4 variants through the day, so nobody gets the same
--     title twice in a day (155 people did on 2026-11-29).
--   * Streak reminder: "Keep your 1-day streak going" -> "Keep your streak going".
--   * Welcome push ("Add a few details...") opens Profile, where the details are added.
--   * kind is now set on the re-engagement, streak and game pushes (they were all logged as
--     "system", which made push_delivery_log impossible to read by type).
-- Spacing (owner: "about every 3 hours while awake, never spammy")
--   * marketing_push_hold(): the 2-hour gap between marketing pushes also counts recommendation
--     and like-reminder pushes (re-engagement went out 15 minutes after a daily pick).
--   * send_recommendation_notifications(): waits 90 minutes after any push (was 45; a smart
--     suggestion at :40 was followed by the daily pick at :30), and never goes out when a daily
--     rotation push is due within the next hour; the last-hour send still needs 30 quiet minutes.
--   * send_smart_suggestions(): also skips anyone with a rotation push due within the hour.
--   * push_eligibility(): a like ("Someone new likes you") is not pushed 22:00-08:00 local; it is
--     still saved in the app and the morning like reminder picks it up.
-- Taps
--   * scheduled_broadcasts.tap_action + broadcast_tap_action(): where a rotation/admin push opens
--     (Profile for "Add a recent photo", Chat for "Say hello", Liked Me for "See who likes you"...).
--     send-push-notification reads it for campaign pushes; null = DripCheck as before.
--   * mark_notification_opened(): a tapped smart suggestion is also stamped opened in
--     smart_suggestions (Premium taps open the profile directly and never called
--     get_smart_suggestion, so they were never counted).


create or replace function public.push_name(p text)
 returns text
 language sql
 immutable
 set search_path to ''
as $function$
  select case when w is null then null
              when w = lower(w) or w = upper(w) then upper(left(w, 1)) || lower(substr(w, 2))
              else w end
  from (select nullif(split_part(btrim(regexp_replace(coalesce(p, ''), '\s+', ' ', 'g')), ' ', 1), '') as w) x;
$function$;

create or replace function public.push_place(p text)
 returns text
 language sql
 immutable
 set search_path to ''
as $function$
  select case when c is null then null
              when upper(c) in ('UK', 'US', 'USA', 'UAE', 'DC', 'NYC') then upper(c)
              when c = lower(c) or c = upper(c) then initcap(c)
              else c end
  from (select nullif(btrim(regexp_replace(coalesce(p, ''), '\s+', ' ', 'g')), '') as c) x;
$function$;

revoke all on function public.push_name(text) from public, anon, authenticated;
revoke all on function public.push_place(text) from public, anon, authenticated;

alter table public.scheduled_broadcasts add column if not exists tap_action text;
do $$ begin
  alter table public.scheduled_broadcasts add constraint scheduled_broadcasts_tap_action_check
    check (tap_action is null or tap_action in ('open_discover', 'open_chat', 'open_liked', 'open_profile', 'open_circle'));
exception when duplicate_object then null; end $$;

update public.scheduled_broadcasts set tap_action = 'open_profile'
 where repeat_type = 'rotation' and tap_action is null
   and title in ('Add a recent photo', 'Be yourself', 'Get noticed', 'Profile check', 'Stand out');
update public.scheduled_broadcasts set tap_action = 'open_chat'
 where repeat_type = 'rotation' and tap_action is null
   and title in ('Ask a question', 'Keep it going', 'Make a move', 'Say hello', 'Say something real', 'Start with hello');
update public.scheduled_broadcasts set tap_action = 'open_liked'
 where repeat_type = 'rotation' and tap_action is null
   and title in ('Curious who likes you?', 'See who likes you', 'Check your Liked Me', 'Your likes are here');

create or replace function public.broadcast_tap_action(p_campaign_id uuid)
 returns text
 language sql
 stable security definer
 set search_path to ''
as $function$
  select s.tap_action
  from public.broadcast_campaigns c
  join public.scheduled_broadcasts s on s.id = c.scheduled_broadcast_id
  where c.id = p_campaign_id;
$function$;
revoke all on function public.broadcast_tap_action(uuid) from public, anon, authenticated;
grant execute on function public.broadcast_tap_action(uuid) to service_role;

CREATE OR REPLACE FUNCTION public.build_profile_push_body(p_first_name text, p_age integer, p_city text, p_trait text)
 RETURNS text
 LANGUAGE plpgsql
 IMMUTABLE
 SET search_path TO ''
AS $function$
DECLARE
  v_body text;
BEGIN
  v_body := coalesce(public.push_name(p_first_name), 'Someone new');

  IF p_age IS NOT NULL THEN
    v_body := v_body || ', ' || p_age::text;
  END IF;

  IF nullif(trim(coalesce(p_city, '')), '') IS NOT NULL THEN
    v_body := v_body || ', ' || public.push_place(p_city);
  END IF;


  RETURN v_body;
END;
$function$;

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
        else p_person || '. One hello is all it takes.' end;
    end if;
  elsif p_kind = 'stretch' then
    title := case v_v
      when 0 then 'A little outside your usual'
      when 1 then 'Someone you might not expect'
      when 2 then coalesce(v_name || ', try', 'Try') || ' someone new tonight?'
      else 'Almost your type' end;
    body := case v_v
      when 0 then p_person || '. Just outside your usual range, but worth a look.'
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
      when 2 then 'Starting with ' || p_person || '. Say hello when you''re ready.'
      else p_person || ' is one of your picks today.' end;
  end if;
  return next;
end;
$function$;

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

      -- In the app right now, just got a like/match/message, another push in
      -- the last 90 minutes or a daily push due within the hour: try next hour.
      -- The last hour still sends, unless something went out in the last 30 minutes.
      if not v_last_hour then
        select h.hold_reason into v_hold from public.marketing_push_hold(rec.id, false, false, true) h;
        continue when v_hold is not null;
        continue when exists (
          select 1 from public.push_delivery_log l
          where l.user_id = rec.id and l.decision = 'sent' and l.created_at > now() - interval '90 minutes');
        continue when exists (
          select 1 from public.broadcast_recipients r
          where r.user_id = rec.id and r.status in ('pending', 'processing')
            and r.next_attempt_at between now() - interval '5 minutes' and now() + interval '60 minutes');
      else
        continue when exists (
          select 1 from public.push_delivery_log l
          where l.user_id = rec.id and l.decision = 'sent' and l.created_at > now() - interval '30 minutes');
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

      v_name := public.push_name(rec.first_name);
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
          public.build_profile_push_body(v_candidate.first_name, v_age, v_candidate.city, null),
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
  v_both text;
  v_where text;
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

      v_title := coalesce(public.push_name(rec.first_name) || ', meet ', 'Meet ') || public.push_name(v_candidate.first_name);

      -- The name is in the title; the body says age and town, then something they really share.
      select t.both_phrase into v_both
      from public.smart_shared_trait(rec.interests, rec.languages, rec.pets, rec.relationship_intent,
                                     v_candidate.interests, v_candidate.languages, v_candidate.pets,
                                     v_candidate.relationship_intent) t;
      v_where := nullif(concat_ws(', ', v_age::text, public.push_place(v_candidate.city)), '');
      v_body := coalesce(v_where || '. ', '') || coalesce(v_both || '.', 'Take a look and say hi.');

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
          'kind', 'reengagement',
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

CREATE OR REPLACE FUNCTION public.smart_suggestion_copy(p_premium boolean, p_seed integer, p_viewer text, p_name text, p_age integer, p_city text, p_both text, p_tease text)
 RETURNS TABLE(title text, body text)
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
  with v as (
    select public.push_name(p_viewer) as viewer,
           public.push_name(p_name) as name,
           coalesce(public.push_name(p_name) || coalesce(', ' || p_age, ''), 'Someone') as who,
           public.push_place(p_city) as city,
           nullif(btrim(coalesce(p_both, '')), '') as both_,
           nullif(btrim(coalesce(p_tease, '')), '') as tease,
           mod(abs(coalesce(p_seed, 0)), 4) as n
  )
  select
    case
      when p_premium then
        case v.n
          when 0 then coalesce(v.name, 'Someone') || ' could be your type'
          when 1 then 'Meet ' || v.who
          when 2 then coalesce(v.viewer || ', ', '') || 'someone you might click with'
          else case when v.both_ is not null then 'You and ' || v.name || ' have something in common'
                    else coalesce(v.name, 'Someone') || ' fits what you like' end
        end
      else
        case v.n
          when 0 then coalesce(v.tease, 'Someone') || ' could be your type'
          when 1 then coalesce(v.viewer || ', you', 'You') || ' have a new suggestion'
          when 2 then 'Someone who fits your vibe'
          else coalesce(v.tease || ' is on DripLove', 'Someone new is on DripLove')
        end
    end,
    case
      when p_premium then
        case v.n
          when 2 then v.who || coalesce(', ' || v.city, '') || '. ' || coalesce(v.both_ || '.', 'Take a look.')
          when 1 then coalesce(v.both_ || '. ', '') || coalesce('In ' || v.city || '. ', '') || 'Take a look and say hi.'
          else coalesce(v.both_ || '. ', '') || coalesce(nullif(concat_ws(', ', p_age::text, v.city), '') || '. ', '')
               || 'Take a look and say hi.'
        end
      else
        case v.n
          when 0 then 'Upgrade to Premium to see who it is.'
          when 1 then coalesce(v.both_ || '. ', '') || 'See who with Premium.'
          when 2 then coalesce(p_age::text || coalesce(', ' || v.city, '') || '. ', '') || 'Unlock with Premium to see who.'
          else 'Premium shows you who.'
        end
    end
  from v;
$function$;

CREATE OR REPLACE FUNCTION public.send_smart_suggestions(p_limit integer DEFAULT 400, p_only_users uuid[] DEFAULT NULL::uuid[], p_dry_run boolean DEFAULT false, p_now timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  rec record;
  v_picks public.recommendation_picks;
  v_excluded uuid[];
  v_featured uuid[];
  v_candidate_id uuid;
  c record;
  v_both text;
  v_tease text;
  v_age integer;
  v_premium boolean;
  v_title text;
  v_body text;
  v_id uuid;
  v_sent integer := 0;
begin
  if not p_dry_run and not public.try_acquire_worker_lock('smart-suggestions', 300) then
    return 0;
  end if;

  for rec in
    select p.id, p.first_name, p.gender, p.preference, p.country_code, p.min_age, p.max_age,
           p.interests, p.languages, p.pets, p.relationship_intent, z.tz, z.local_now
    from public.profiles p
    cross join lateral (
      select public.user_timezone(p.timezone, p.country_code) as tz,
             coalesce(p_now, now()) at time zone public.user_timezone(p.timezone, p.country_code) as local_now
    ) z
    where p.account_status = 'active'
      and p.is_admin is not true
      and p.smart_suggestions_enabled
      and coalesce(p.notification_permission, '') <> 'denied'
      and (p_only_users is null or p.id = any(p_only_users))
      and exists (select 1 from public.push_tokens pt where pt.user_id = p.id)
      and extract(hour from z.local_now) between 9 and 20
      -- nothing from us in the last 3 hours (any push counts)
      and not exists (select 1 from public.push_delivery_log l
                      where l.user_id = p.id and l.decision = 'sent' and l.created_at > now() - interval '3 hours')
      -- not in the app right now
      and coalesce(public.user_last_active_at(p.id) < now() - interval '30 minutes', true)
      -- at most 4 a day, 3 hours apart
      and (select count(*) from public.smart_suggestions s
           where s.user_id = p.id and s.created_at >= (z.local_now::date::timestamp at time zone z.tz)) < 4
      and not exists (select 1 from public.smart_suggestions s
                      where s.user_id = p.id and s.created_at > now() - interval '3 hours')
      -- a daily push is due within the hour: that one goes first
      and not exists (select 1 from public.broadcast_recipients r
                      where r.user_id = p.id and r.status in ('pending', 'processing')
                        and r.next_attempt_at between now() - interval '5 minutes' and now() + interval '60 minutes')
    order by (select max(l.created_at) from public.push_delivery_log l where l.user_id = p.id and l.decision = 'sent') nulls first
    limit greatest(1, p_limit)
  loop
    begin
      v_excluded := public.recommendation_excluded_ids(rec.id);
      -- people already put in front of them today (daily picks pushes and earlier suggestions)
      select coalesce(array_agg(s.profile_id), '{}') into v_featured
      from public.smart_suggestions s
      where s.user_id = rec.id and s.created_at > now() - interval '7 days';

      -- 1) today's picks they haven't seen featured yet
      v_picks := public.ensure_recommendation_picks(rec.id);
      select x into v_candidate_id
      from unnest(coalesce(v_picks.in_range_ids, '{}'::uuid[]) || array_remove(array[v_picks.out_of_range_id], null)) with ordinality u(x, o)
      join public.profiles cp on cp.id = u.x
      where not (u.x = any(v_excluded))
        and not (u.x = any(v_featured))
        and u.x is distinct from v_picks.midday_profile_id
        and u.x is distinct from v_picks.evening_profile_id
        and cp.account_status = 'active' and cp.is_archived is not true
        and nullif(btrim(coalesce(cp.first_name, '')), '') is not null
      order by cardinality(array(select unnest(coalesce(cp.interests, '{}')) intersect select unnest(coalesce(rec.interests, '{}')))) desc, o
      limit 1;

      -- 2) otherwise someone fresh who fits: their country, the genders they want (and who want them back),
      --    their age range, a real photo; shared interests first, then the most recently active
      if v_candidate_id is null then
        select cp.id into v_candidate_id
        from public.profiles cp
        where cp.account_status = 'active' and cp.is_archived is not true and cp.is_admin is not true
          and cp.id <> rec.id
          and upper(cp.country_code) = upper(rec.country_code)
          and (lower(coalesce(rec.preference, 'everyone')) in ('everyone', 'both', '') or lower(cp.gender) = lower(rec.preference))
          and (lower(coalesce(cp.preference, 'everyone')) in ('everyone', 'both', '') or lower(cp.preference) = lower(coalesce(rec.gender, '')))
          and (cp.date_of_birth is null
               or extract(year from age(cp.date_of_birth))::int between coalesce(nullif(rec.min_age, 0), 18) and coalesce(nullif(rec.max_age, 0), 99))
          and nullif(btrim(coalesce(cp.first_name, '')), '') is not null
          and not (cp.id = any(v_excluded))
          and not (cp.id = any(v_featured))
          and exists (select 1 from public.user_images ui where ui.user_id = cp.id and ui.is_approved and ui.image_order <> -1)
        order by cardinality(array(select unnest(coalesce(cp.interests, '{}')) intersect select unnest(coalesce(rec.interests, '{}')))) desc,
                 coalesce(cp.last_login_at, cp.created_at) desc nulls last
        limit 1;
      end if;

      continue when v_candidate_id is null;  -- nobody real to suggest: say nothing rather than send fluff

      select first_name, date_of_birth, city, interests, languages, pets, relationship_intent into c
      from public.profiles where id = v_candidate_id;
      select t.both_phrase, t.tease into v_both, v_tease
      from public.smart_shared_trait(rec.interests, rec.languages, rec.pets, rec.relationship_intent,
                                     c.interests, c.languages, c.pets, c.relationship_intent) t;
      v_age := case when c.date_of_birth is not null then extract(year from age(c.date_of_birth))::int end;
      v_premium := public.user_is_premium_now(rec.id);

      select t.title, t.body into v_title, v_body
      from public.smart_suggestion_copy(v_premium,
                                        abs(hashtext(rec.id::text || rec.local_now::date::text))
                                        + (select count(*)::int from public.smart_suggestions s
                                           where s.user_id = rec.id and s.created_at >= (rec.local_now::date::timestamp at time zone rec.tz)),
                                        nullif(btrim(rec.first_name), ''), c.first_name, v_age, c.city, v_both, v_tease) t;

      if p_dry_run then
        v_sent := v_sent + 1;
        raise notice 'smart suggestion -> % [%]: % / %', rec.id, case when v_premium then 'premium' else 'free' end, v_title, v_body;
        continue;
      end if;

      insert into public.smart_suggestions (user_id, profile_id, reason, tease, sent_premium)
      values (rec.id, v_candidate_id, v_both, v_tease, v_premium)
      returning id into v_id;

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
          'kind', 'smart_suggestion',
          'dedupeKey', 'smart:' || v_id::text,
          'data', case when v_premium
                    then jsonb_build_object('action', 'open_circle_profile', 'profileId', v_candidate_id, 'suggestionId', v_id)
                    else jsonb_build_object('action', 'open_suggestion', 'suggestionId', v_id) end
        )
      );
      v_sent := v_sent + 1;
    exception when others then
      raise warning 'send_smart_suggestions: skipping user % after error: %', rec.id, sqlerrm;
    end;
  end loop;
  if not p_dry_run then
    update public.background_worker_locks set locked_until = now() - interval '1 second' where name = 'smart-suggestions';  -- done: release
  end if;
  return v_sent;
end;
$function$;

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
          'title', case when rec.current_streak > 1 then 'Keep your ' || rec.current_streak || '-day streak going'
                        else 'Keep your streak going' end,
          'body', 'A quick visit today keeps it alive.',
          'userId', rec.user_id,
          'type', 'system',
          'kind', 'streak_reminder',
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
            'kind', 'streak_ended',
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
          'kind', 'game',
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
        'data', jsonb_build_object('action', 'open_profile')
      )
    );

    update public.pending_welcome_notifications
      set sent = true
      where id = rec.id;
  end loop;
end;
$function$;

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
    select public.push_name(p.first_name) into v_name from public.profiles p where p.id = v_other;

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
  select public.push_name(p.first_name) into v_name from public.profiles p where p.id = new.sender_id;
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

CREATE OR REPLACE FUNCTION public.push_eligibility(p_user_id uuid, p_category text, p_kind text, p_dedupe_key text DEFAULT NULL::text)
 RETURNS TABLE(allowed boolean, reason text, tier text, local_hour integer)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_status text; v_permission text; v_tz text; v_country text; v_last timestamptz; v_tier text; v_hour integer;
  v_cat text := lower(coalesce(nullif(p_category, ''), 'engagement'));
  v_gate text;
begin
  select p.account_status, p.notification_permission, p.timezone, p.country_code
    into v_status, v_permission, v_tz, v_country
  from public.profiles p where p.id = p_user_id;
  if not found then
    return query select false, 'no_profile'::text, null::text, null::integer; return;
  end if;

  v_last := public.user_last_active_at(p_user_id);
  v_tier := case
    when v_last is null then 'dormant'
    when v_last > now() - interval '7 days' then 'active'
    when v_last > now() - interval '30 days' then 'lapsed'
    when v_last > now() - interval '60 days' then 'inactive'
    else 'dormant' end;

  begin
    v_hour := extract(hour from (now() at time zone public.user_timezone(v_tz, v_country)))::integer;
  exception when others then
    v_hour := extract(hour from (now() at time zone 'UTC'))::integer;
  end;

  if coalesce(v_status, 'active') <> 'active' then
    return query select false, 'account_not_active'::text, v_tier, v_hour; return; end if;
  if not exists (select 1 from public.push_tokens t where t.user_id = p_user_id) then
    return query select false, 'no_device'::text, v_tier, v_hour; return; end if;
  if v_permission = 'denied' then
    return query select false, 'notifications_off'::text, v_tier, v_hour; return; end if;
  if p_dedupe_key is not null and exists (
    select 1 from public.push_delivery_log l
    where l.user_id = p_user_id and l.dedupe_key = p_dedupe_key
      and l.decision = 'sent' and l.created_at > now() - interval '30 minutes') then
    return query select false, 'duplicate'::text, v_tier, v_hour; return; end if;

  -- A like can wait for the morning (it stays in the app, and the like
  -- reminder brings it up); matches and messages are never held.
  if v_cat = 'event' and lower(coalesce(p_kind, '')) = 'like' and (v_hour >= 22 or v_hour < 8) then
    return query select false, 'quiet_hours'::text, v_tier, v_hour; return; end if;

  if v_cat in ('transactional', 'event', 'broadcast') then
    return query select true, v_cat, v_tier, v_hour; return; end if;

  -- Daily recommendations and Liked Me reminders: their sender already paces
  -- them (caps, spacing, holds); here they're only never at night.
  if v_cat in ('recommendation', 'like_reminder') then
    if v_hour >= 22 or v_hour < 8 then
      return query select false, 'quiet_hours'::text, v_tier, v_hour; return; end if;
    return query select true, v_cat, v_tier, v_hour; return;
  end if;

  if v_tier in ('inactive', 'dormant') then
    return query select false, 'inactive_no_engagement'::text, v_tier, v_hour; return; end if;
  if v_hour >= 22 or v_hour < 8 then
    return query select false, 'quiet_hours'::text, v_tier, v_hour; return; end if;

  select h.hold_reason into v_gate from public.marketing_push_hold(p_user_id, false) h;
  if v_gate is not null then
    return query select false, v_gate, v_tier, v_hour; return; end if;
  return query select true, ('engagement_' || v_tier)::text, v_tier, v_hour;
end;
$function$;

CREATE OR REPLACE FUNCTION public.marketing_push_hold(p_user_id uuid, p_generic boolean DEFAULT true, p_follow_up boolean DEFAULT false, p_compulsory boolean DEFAULT false)
 RETURNS TABLE(hold_reason text, hold_until timestamp with time zone)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_tz text;
  v_local timestamp;
  v_day_start timestamptz;
  v_last_active timestamptz;
  v_event timestamptz;
  v_quiet interval;
  v_sent_today integer;
  v_sent_week integer;
  v_last_any timestamptz;
  v_last_generic timestamptz;
begin
  select public.user_timezone(p.timezone, p.country_code) into v_tz from public.profiles p where p.id = p_user_id;
  if not found then
    return query select 'no_profile'::text, null::timestamptz;
    return;
  end if;
  v_tz := coalesce(v_tz, 'UTC');
  v_local := now() at time zone v_tz;
  v_day_start := date_trunc('day', v_local) at time zone v_tz;

  if p_compulsory and (extract(hour from v_local) >= 22 or extract(hour from v_local) < 8) then
    return query select 'quiet_hours'::text, null::timestamptz;
    return;
  end if;

  -- The daily pushes only wait while they're in the app right now (30 minutes);
  -- everything else waits 4 hours after app use or a like, match or message.
  v_quiet := case when p_compulsory then interval '30 minutes' else interval '4 hours' end;

  v_last_active := public.user_last_active_at(p_user_id);
  if v_last_active > now() - v_quiet then
    return query select 'recently_active'::text, v_last_active + v_quiet;
    return;
  end if;

  select greatest(
           (select max(l.created_at) from public.push_delivery_log l
             where l.user_id = p_user_id and l.category = 'event' and l.decision = 'sent'
               and l.created_at > now() - v_quiet),
           (select max(m.created_at) from public.matches m
             where (m.user1_id = p_user_id or m.user2_id = p_user_id)
               and m.created_at > now() - v_quiet),
           (select max(c.created_at) from public.chats c
             where c.recipient_id = p_user_id and c.created_at > now() - v_quiet))
    into v_event;
  if v_event is not null then
    return query select 'recent_event'::text, v_event + v_quiet;
    return;
  end if;

  -- The daily pushes aren't limited by the caps or spacing below.
  if p_compulsory then
    return query select null::text, null::timestamptz;
    return;
  end if;

  select count(*) filter (where l.created_at >= v_day_start),
         count(*),
         max(l.created_at),
         max(l.created_at) filter (where l.category = 'broadcast')
    into v_sent_today, v_sent_week, v_last_any, v_last_generic
  from public.push_delivery_log l
  where l.user_id = p_user_id and l.category in ('engagement', 'broadcast') and l.decision = 'sent'
    and l.created_at > now() - interval '7 days';

  -- Extras for members away a week or more: one a week.
  if v_last_active is null or v_last_active < now() - interval '7 days' then
    if v_sent_week >= 1 then
      return query select 'weekly_budget'::text, null::timestamptz;
      return;
    end if;
    return query select null::text, null::timestamptz;
    return;
  end if;

  -- All marketing pushes together: 3 a day Mon-Thu, 4 Fri-Sun.
  if v_sent_today >= (case when extract(isodow from v_local)::integer >= 5 then 4 else 3 end) then
    return query select 'daily_budget'::text, null::timestamptz;
    return;
  end if;

  -- A planned follow-up a few minutes after a daily push: only right after
  -- that one went out, and the spacing rules don't apply.
  if p_follow_up then
    if v_last_generic is null or v_last_generic < now() - interval '30 minutes' then
      return query select 'no_first_push'::text, null::timestamptz;
      return;
    end if;
    return query select null::text, null::timestamptz;
    return;
  end if;

  -- 2 hours between any two (daily picks, smart suggestions and like
  -- reminders count too); 4.5 hours between general messages.
  select greatest(v_last_any, (select max(l.created_at) from public.push_delivery_log l
                               where l.user_id = p_user_id and l.decision = 'sent'
                                 and l.category in ('recommendation', 'like_reminder')
                                 and l.created_at > now() - interval '2 hours'))
    into v_last_any;
  if v_last_any > now() - interval '2 hours' then
    return query select 'too_soon'::text, v_last_any + interval '2 hours';
    return;
  end if;
  if p_generic and v_last_generic > now() - interval '270 minutes' then
    return query select 'too_soon'::text, v_last_generic + interval '270 minutes';
    return;
  end if;

  return query select null::text, null::timestamptz;
end;
$function$;

CREATE OR REPLACE FUNCTION public.mark_notification_opened(p_notification_id uuid)
 RETURNS void
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
  with n as (
    update public.notifications
       set is_read = true, opened_at = coalesce(opened_at, now())
     where id = p_notification_id and user_id = auth.uid()
    returning user_id, data
  )
  update public.smart_suggestions s
     set opened_at = coalesce(s.opened_at, now())
    from n
   where n.data ? 'suggestionId'
     and s.id = case when (n.data->>'suggestionId') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                     then (n.data->>'suggestionId')::uuid end
     and s.user_id = n.user_id;
$function$;

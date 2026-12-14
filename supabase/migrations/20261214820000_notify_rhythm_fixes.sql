-- NOTIFICATIONS PLAN, part 12: fixes from the review of part 11. Idempotent.
--  * more wording so the 7-day no-repeat rule holds at 2-3 sends a day; interest picks without a shared interest no longer fall back to a text that
--    claims one; "Your Drip Pick ... are waiting" only with a Drip Pick; the second Daily drop may mention a Drip Pick the first one did not
--  * scale: each sender run does at most 1000 live members and a second pass (cron :35 drops, :50 interest picks) takes the rest, so one statement
--    never has to finish thousands of members inside the time limit; members whose push just went out are skipped by the second pass
-- ROLLBACK: re-apply send_recommendation_notifications / send_smart_suggestions from 20261214800000, drop the two second-pass cron jobs.

insert into public.notify_wording (id, type, cond, rank, title, body) values
  ('interest.ns_new',    'interest_pick', 'any', 86, 'Say hello to {name}', 'A new face on your list. Take a look.'),
  ('interest.ns_fit',    'interest_pick', 'any', 87, '{name} could be a fit', 'See their profile and decide.'),
  ('interest.ns_one',    'interest_pick', 'any', 88, 'One to look at today', '{name} is waiting in your Circle.'),
  ('interest.ns_face',   'interest_pick', 'any', 89, 'A new face for you', 'Meet {name}. It takes a minute.'),
  ('interest.ns_chance', 'interest_pick', 'any', 91, 'Give {name} a chance', 'Open their profile and see if you click.'),
  ('interest.ns_on',     'interest_pick', 'any', 92, '{name} is on DripLove', 'Take a look at who they are.'),
  ('interest.ns_like',   'interest_pick', 'any', 93, 'You might like {name}', 'Open their profile and see.'),
  ('interest.ns_pick',   'interest_pick', 'any', 94, 'Picked for you: {name}', 'See if it is a good fit.'),
  ('interest.sh_both',   'interest_pick', 'any&has_person', 70, 'Both into {interest}', 'Meet {name}. A good place to start.'),
  ('interest.sh_start',  'interest_pick', 'any&has_person', 72, 'Start with {interest}', '{name} is into it too. Take a look.'),
  ('interest.sh_common', 'interest_pick', 'any&has_person', 74, '{name} shares your {interest}', 'See if you click.'),
  ('interest.sh_fan',    'interest_pick', 'any&has_person', 76, 'Another {interest} fan', 'Meet {name} and say hello.'),
  ('drop.any_close',     'daily_drop', 'any', 82, 'Take a look at today''s list', 'New people are waiting in your Circle.'),
  ('drop.any_some',      'daily_drop', 'any', 84, 'Some people to meet', 'Your list is ready. Open Circle.'),
  ('drop.any_special',   'daily_drop', 'any', 86, 'Maybe someone special', 'Your list has a few people worth a look.'),
  ('drop.any_minutes',   'daily_drop', 'any', 88, 'A few minutes, a few new faces', 'Open Circle and see who fits.'),
  ('drop.any_open',      'daily_drop', 'any', 90, 'Open your Circle', 'Your picks for today are ready.'),
  ('drop.any_next',      'daily_drop', 'any', 92, 'Your next match could be here', 'Take a look at your list.')
on conflict (id) do update set type = excluded.type, cond = excluded.cond, rank = excluded.rank, title = excluded.title,
  body = excluded.body, active = true;
update public.notify_wording set cond = 'less_active&has_pick' where id = 'drop.less_active';
update public.notify_wording set title = 'Someone you might like', body = 'Take a look at who we picked for you.' where id = 'fallback.interest_pick';

drop function if exists public.send_recommendation_notifications(text);
drop function if exists public.send_smart_suggestions(integer, uuid[], boolean, timestamptz);

create or replace function public.send_recommendation_notifications(p_row_key text DEFAULT 'recommended'::text, p_live_only boolean DEFAULT false)
 returns void
 language plpgsql
 security definer
 set search_path to ''
as $function$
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
  v_has_pick boolean; v_pick_done boolean; v_vname text; v_vint text;
  v_live boolean; v_second boolean; v_dedupe text; v_live_n integer := 0; v_day_start timestamptz;
begin
  if p_row_key not in ('recommended', 'similar') then
    raise exception 'send_recommendation_notifications: unsupported row key %', p_row_key;
  end if;
  v_first_hour := case p_row_key when 'recommended' then 11 else 18 end;
  v_end_hour := case p_row_key when 'recommended' then 14 else 20 end;

  for rec in
    select p.id, p.first_name, p.interests, p.languages, p.pets, p.relationship_intent,
           p.last_recommendation_sent_date, p.last_similar_sent_date, p.last_recommendation_sent_at,
           p.last_recommended_profile_id, z.tz, z.local_hour, z.local_now
    from public.profiles p
    cross join lateral (
      select public.user_timezone(p.timezone, p.country_code) as tz,
             extract(hour from (now() at time zone public.user_timezone(p.timezone, p.country_code)))::integer as local_hour,
             now() at time zone public.user_timezone(p.timezone, p.country_code) as local_now
    ) z
    where p.account_status = 'active'
      and p.is_admin is not true
      and coalesce(p.notification_permission, '') <> 'denied'
      and exists (select 1 from public.push_tokens pt where pt.user_id = p.id)
      -- the second pass of an hour looks at live members only, and skips anyone whose drop went out in the last hour
      and (not p_live_only or public.notify_enabled(p.id, 'gate'))
      and (not public.notify_enabled(p.id, 'gate') or not exists (
             select 1 from public.push_delivery_log l
             where l.user_id = p.id and l.notify_type = 'daily_drop' and l.decision = 'sent' and l.created_at > now() - interval '60 minutes'))
      -- live members: only 'recommended' (the 'similar' row is replaced by the interest pick), and only while their local time is inside one of
      -- the Daily drop windows; everyone else keeps the old behaviour
      and (case when public.notify_enabled(p.id, 'gate') then
                  p_row_key = 'recommended'
                  and exists (select 1 from public.notify_member_groups g
                              join public.notify_slots s on s.grp = g.grp and s.type = 'daily_drop'
                              where g.user_id = p.id
                                and z.local_now::time >= s.slot_time
                                and z.local_now::time < s.slot_time + make_interval(mins => s.window_minutes))
                else z.local_hour between v_first_hour + mod(abs(hashtext(p.id::text || ((now() at time zone z.tz)::date)::text)), 2)
                                      and v_end_hour end)
      -- live members are limited by the gatekeeper (2 a day); the old once-a-day marker applies to everyone else
      and (public.notify_enabled(p.id, 'gate')
           or case p_row_key
                when 'recommended' then p.last_recommendation_sent_date is distinct from (now() at time zone z.tz)::date
                else p.last_similar_sent_date is distinct from (now() at time zone z.tz)::date
              end)
      and (public.notify_enabled(p.id, 'gate') or p.last_recommendation_sent_at is null
           or p.last_recommendation_sent_at < now() - v_min_gap
           or z.local_hour >= v_end_hour)
    order by p.last_recommendation_sent_at nulls first
    limit 20000
  loop
    begin
      v_today := (now() at time zone rec.tz)::date;
      v_last_hour := rec.local_hour >= v_end_hour;
      v_live := public.notify_enabled(rec.id, 'gate');
      continue when p_row_key = 'similar' and v_live;
      if v_live then
        v_live_n := v_live_n + 1;
        continue when v_live_n > 1000;   -- one run does at most 1000 live members; the second pass takes the next ones
      end if;

      -- legacy members: in the app, a recent push or a daily push due within the hour -> try next hour
      if v_live then
        null;   -- the gatekeeper decides below (in the app, recent pushes, spacing, caps)
      elsif not v_last_hour then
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

      -- the second drop of the day is a different person from the first
      v_second := v_live and exists (
        select 1 from public.notify_recent_sent(rec.id, (v_today::timestamp at time zone rec.tz)) r where r.ntype = 'daily_drop');

      v_picks := public.ensure_recommendation_picks(rec.id);
      v_excluded := public.recommendation_excluded_ids(rec.id);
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
        if v_second then
          -- someone the first drop did not feature
          select x into v_candidate_id from unnest(v_open_in) x
          where x is distinct from v_picks.midday_profile_id and x is distinct from v_picks.evening_profile_id limit 1;
          if v_candidate_id is null and v_stretch_ok and v_picks.out_of_range_id is distinct from v_picks.midday_profile_id then
            v_candidate_id := v_picks.out_of_range_id;
          end if;
          v_kind := 'daily';
          -- nobody different to show: say nothing rather than repeat the morning
          continue when v_candidate_id is null;
        elsif cardinality(v_open_in) > 0 then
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

      -- Daily drop through the gatekeeper.  A Drip Pick the member already acted on today skips the push.
      v_vname := null; v_vint := null;
      if v_candidate_id is not null then
        select public.push_name(cp.first_name), public.notify_shared_interest(rec.interests, cp.interests) into v_vname, v_vint
          from public.profiles cp where cp.id = v_candidate_id;
      end if;
      v_dedupe := p_row_key || ':' || v_today::text || case when v_second then ':2' else '' end;
      if v_live then
        select exists (select 1 from public.drip_picks dp where rec.id in (dp.member_a, dp.member_b) and dp.pick_date = v_today and dp.outcome = 'open'),
               exists (select 1 from public.drip_picks dp where rec.id in (dp.member_a, dp.member_b) and dp.pick_date = v_today and dp.outcome <> 'open')
          into v_has_pick, v_pick_done;
        -- the Drip Pick is announced once a day: the second drop mentions it only if the first one did not
        if v_second and exists (select 1 from public.notify_recent_sent(rec.id, (v_today::timestamp at time zone rec.tz)) r
                                 where r.ntype = 'daily_drop' and r.wording_id in ('drop.first', 'drop.evening', 'drop.interest', 'drop.weekend', 'drop.pick_ready', 'drop.pick_mutual')) then
          v_has_pick := false;   -- the first drop already told them about it
        end if;
        continue when v_pick_done and not v_second;
        continue when not public.notify_can_send(rec.id, 'recommendation', 'recommended', v_dedupe,
          jsonb_build_object('has_pick', v_has_pick, 'n', v_count, 'name', v_vname, 'interest', v_vint));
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
          'dedupeKey', v_dedupe,
          'vars', jsonb_build_object('has_pick', coalesce(v_has_pick, false), 'n', v_count, 'name', v_vname, 'interest', v_vint),
          'data', v_data
        )
      );

      if v_picks.user_id is not null then
        if v_second then
          update public.recommendation_picks set evening_profile_id = v_candidate_id
          where user_id = v_picks.user_id and pick_date = v_picks.pick_date;
        elsif p_row_key = 'recommended' then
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

create or replace function public.send_smart_suggestions(p_limit integer DEFAULT 1000, p_only_users uuid[] DEFAULT NULL::uuid[], p_dry_run boolean DEFAULT false, p_now timestamp with time zone DEFAULT NULL::timestamp with time zone, p_live_only boolean DEFAULT false)
 returns integer
 language plpgsql
 security definer
 set search_path to ''
as $function$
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
  v_legacy integer := 0;   -- members still on the old rules: the old per-run limit of 400 stays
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
      and (not p_live_only or public.notify_enabled(p.id, 'gate'))
      -- live members: the second pass of an hour skips anyone who just got one
      and (not public.notify_enabled(p.id, 'gate') or not exists (select 1 from public.smart_suggestions s
             where s.user_id = p.id and s.created_at > coalesce(p_now, now()) - interval '90 minutes'))
      and exists (select 1 from public.push_tokens pt where pt.user_id = p.id)
      -- live members: only while their local time is inside one of their group's interest-pick windows (the gatekeeper owns the rhythm);
      -- everyone else: the old 9-20 h rule
      and (case when public.notify_enabled(p.id, 'gate') then
                  exists (select 1 from public.notify_member_groups g
                          join public.notify_slots s on s.grp = g.grp and s.type = 'interest_pick'
                          where g.user_id = p.id
                            and z.local_now::time >= s.slot_time
                            and z.local_now::time < s.slot_time + make_interval(mins => s.window_minutes))
                else extract(hour from z.local_now) between 9 and 20 end)
      -- nothing from us in the last 3 hours (any push counts)
      and (public.notify_enabled(p.id, 'gate') or not exists (select 1 from public.push_delivery_log l
                      where l.user_id = p.id and l.decision = 'sent' and l.created_at > now() - interval '3 hours'))
      -- not in the app right now
      and (public.notify_enabled(p.id, 'gate') or coalesce(public.user_last_active_at(p.id) < now() - interval '30 minutes', true))
      -- at most 4 a day, 3 hours apart
      and (public.notify_enabled(p.id, 'gate') or ((select count(*) from public.smart_suggestions s
           where s.user_id = p.id and s.created_at >= (z.local_now::date::timestamp at time zone z.tz)) < 4
      and not exists (select 1 from public.smart_suggestions s
                      where s.user_id = p.id and s.created_at > now() - interval '3 hours')))
      -- live members: already at the day's interest-pick allowance
      and (not public.notify_enabled(p.id, 'gate') or (select count(*) from public.smart_suggestions s
           where s.user_id = p.id and s.created_at >= (z.local_now::date::timestamp at time zone z.tz)) < 3)
      -- a daily push is due within the hour: that one goes first
      and (public.notify_enabled(p.id, 'gate') or not exists (select 1 from public.broadcast_recipients r
                      where r.user_id = p.id and r.status in ('pending', 'processing')
                        and r.next_attempt_at between now() - interval '5 minutes' and now() + interval '60 minutes'))
    order by public.notify_enabled(p.id, 'gate') desc,
             (select max(l.created_at) from public.push_delivery_log l where l.user_id = p.id and l.decision = 'sent') nulls first
    limit greatest(1, p_limit) + 400   -- live members first (up to p_limit); the old rules keep their own 400
  loop
    begin
      if not public.notify_enabled(rec.id, 'gate') then
        v_legacy := v_legacy + 1;
        continue when v_legacy > 400;
      end if;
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

      -- the interest pick goes through the gatekeeper (live members only; others unchanged)
      continue when not public.notify_can_send(rec.id, 'recommendation', 'smart_suggestion', null,
        jsonb_build_object('name', public.push_name(c.first_name), 'age', v_age, 'interest', public.notify_shared_interest(rec.interests, c.interests),
                           'second_of_day', exists (select 1 from public.smart_suggestions s2 where s2.user_id = rec.id and s2.created_at >= (rec.local_now::date::timestamp at time zone rec.tz))),
        p_now);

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
          'vars', jsonb_build_object('name', public.push_name(c.first_name), 'age', v_age, 'interest', public.notify_shared_interest(rec.interests, c.interests)),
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

revoke all on function public.send_recommendation_notifications(text, boolean) from public, anon, authenticated;
revoke all on function public.send_smart_suggestions(integer, uuid[], boolean, timestamptz, boolean) from public, anon, authenticated;

-- second passes (live members only)
do $$
begin
  if exists (select 1 from pg_namespace where nspname = 'cron') then
    perform cron.schedule('send-recommendation-notifications-live-pass2', '35 * * * *', $c$SELECT public.send_recommendation_notifications('recommended', true);$c$);
    perform cron.schedule('send-smart-suggestions-live-pass2', '50 * * * *', $c$select public.send_smart_suggestions(p_live_only => true);$c$);
  end if;
end $$;

-- NOTIFICATIONS PLAN, part 5 of 8: THE OLD SENDERS, EDITED IN PLACE (every one routed through the gatekeeper).
--
-- README
--  * Nothing here adds a parallel sender. Each function below is the LIVE body (read from the database 2026-12-13) with a few
--    lines marked "NOTIFICATIONS PLAN". Signatures, return types and jsonb keys are unchanged. Every marked line only acts when
--    public.notify_enabled(member, 'gate') is TRUE; for any other member the function behaves exactly as before (shadow = default).
--  * What changes for a LIVE member:
--      Likes, matches, messages, icebreakers   already ended in the gate; now timed/silenced/grouped/worded by it (nothing to patch,
--                                              except matches now also carry name + shared interest for the wording)
--      Liked Me reminder      only REAL likes unanswered and unseen for 24 h; 09:00 slot; 1 a day; priority 1
--      Smart suggestions      become the INTEREST PICK (12:00; 15:00 for Less active; wording library); Similar is retired
--      Recommended            becomes the DAILY DROP (once a day; 19:00 or the member's usual open hour; skipped when a Drip Pick
--                             was already acted on today)
--      Games                  1 a week, 15:00 slot (no Tue/Thu/Sun window)
--      Re-engagement          = interest pick for Away / Long gone members (shares the 2 a week / 1 per 2 weeks)
--      Streak at risk         21:00 local, only if not opened today (streak 3+)
--      Streak restart         08:30 local the morning after (was 00:10 UTC); cron now runs hourly - not-live members are still
--                             handled only in the 00 UTC hour, exactly as before
--      Boost                  no Boost nudges; the result push carries real views/likes and arrives silently at night
--      First-message reminder (match nudge) through the gatekeeper ("Your turn" family); new senders send_your_turn_reminders(), send_premium_offers() (Offers opt-in only), send_invite_asks(),
--                             covers "your reply is owed" (live members only)
--      Welcome                20 minutes after the profile is complete, New members only; Profile tip: day 1 (new sender)
--      Profile views          in-app only (inbox row, no push)
--      Daily rotation broadcasts  only members who switched on Offers and news, 1 a day / 2 a week max, follow-up removed
--      Catch-up emails        none to Gone members
--  * New helper notify_can_send(): the pre-check every sender runs BEFORE it writes its own state (so a "not now" never burns
--    the sender's own once-a-day record). Non-send answers are logged (throttled to once per 6 h per reason).
--  * Idempotent (CREATE OR REPLACE), one batch.
--
-- ROLLBACK: re-create each function from the migration that last defined it (the live bodies are the previous versions);
--   select cron.alter_job((select jobid from cron.job where jobname = 'send-streak-broken-notifications'), schedule := '10 0 * * *');
--   select cron.unschedule('send-your-turn-reminders'); select cron.unschedule('send-profile-tips');
--   select cron.unschedule('send-premium-offers'); select cron.unschedule('send-invite-asks');
--   drop function send_your_turn_reminders, send_profile_tips, send_premium_offers, send_invite_asks, notify_can_send, notify_log_decision, notify_profile_complete,
--     notify_shared_interest, notify_broadcast_email_allowed; drop table notify_your_turn_log.


-- A. Helpers ----------------------------------------------------------------------------------------------------------------------

-- Log a decision that is not a send (live members), at most once per 6 h per (member, type, reason): the hourly senders retry,
-- and the log must say why a push did not go without filling up with repeats.
create or replace function public.notify_log_decision(p_user uuid, p_category text, p_kind text, e jsonb)
returns void language plpgsql security definer set search_path = '' as
$$
declare
  v_gd text := case e ->> 'decision' when 'hold' then 'held' when 'inbox' then 'inbox' else 'dropped' end;
begin
  if exists (select 1 from public.push_delivery_log l
             where l.user_id = p_user and l.notify_type = e ->> 'type' and l.gate_decision = v_gd and l.reason = e ->> 'reason'
               and l.created_at > now() - interval '6 hours') then
    return;
  end if;
  insert into public.push_delivery_log (user_id, category, kind, tier, decision, reason, notify_type, gate_decision, grp, group_key)
  values (p_user, lower(p_category), lower(p_kind), e ->> 'tier', 'suppressed', e ->> 'reason', e ->> 'type', v_gd, e ->> 'grp', e ->> 'group_key');
end;
$$;
revoke all on function public.notify_log_decision(uuid, text, text, jsonb) from public, anon, authenticated;

-- The pre-check every SQL sender uses before it writes its own state: TRUE = go ahead.  Members the plan is not live for: always TRUE
-- (the old sender rules apply).  Live members: the gatekeeper's answer; anything that is not a send is logged with its reason.
create or replace function public.notify_can_send(p_user uuid, p_category text, p_kind text, p_dedupe text DEFAULT NULL,
                                                  p_ctx jsonb DEFAULT '{}'::jsonb, p_now timestamptz DEFAULT NULL)
returns boolean language plpgsql volatile security definer set search_path = '' as
$$
declare e jsonb;
begin
  if not public.notify_enabled(p_user, 'gate') then return true; end if;
  e := public.notify_gate_eval(p_user, p_category, p_kind, p_dedupe, p_ctx, p_now);
  if e ->> 'decision' in ('send', 'silent') then return true; end if;
  perform public.notify_log_decision(p_user, p_category, p_kind, e);
  return false;
end;
$$;
revoke all on function public.notify_can_send(uuid, text, text, text, jsonb, timestamptz) from public, anon, authenticated;

-- Broadcast EMAIL copies: for members the email plan is live for, the email plan decides (its marketing caps), not the broadcast.
-- Returns the members from the list who may still get a broadcast email copy.
create or replace function public.notify_broadcast_email_filter(p_users uuid[])
returns setof uuid language sql stable security definer set search_path = '' as
$$ select u from unnest(p_users) u where not public.notify_enabled(u, 'email') $$;
revoke all on function public.notify_broadcast_email_filter(uuid[]) from public, anon, authenticated;
grant execute on function public.notify_broadcast_email_filter(uuid[]) to service_role;

-- B. Matches: the other person's name and a shared interest travel with the push (used only by the wording library)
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
  v_title text;
  v_body text;
  v_interest text;   -- NOTIFICATIONS PLAN: shared interest, for the wording library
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
    v_title := null; v_body := null;
    -- NOTIFICATIONS PLAN: the first interest both members list
    select public.notify_shared_interest(a.interests, c.interests) into v_interest
      from public.profiles a, public.profiles c where a.id = v_target and c.id = v_other;
    select c.title, c.body into v_title, v_body
    from public.pick_push_copy(v_target, 'match', jsonb_build_object('name', coalesce(nullif(v_name, ''), 'someone new'))) c;

    perform net.http_post(
      url := 'https://tgjsyyihabsovironesw.supabase.co/functions/v1/send-push-notification',
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'x-cron-secret', (select value from public.internal_secrets where key = 'worker_cron_secret'), 'Authorization', 'Bearer ' || (select s.value from public.internal_secrets s where s.key = 'notification_cron_anon_key')
      ),
      body := jsonb_build_object(
        'title', coalesce(v_title, 'It''s a match'),
        'body', coalesce(nullif(v_body, ''), 'You and ' || coalesce(nullif(v_name, ''), 'someone new') || ' like each other. Say hello.'),
        'userId', v_target,
        'type', 'match',
        'category', 'event',
        'kind', 'match',
        'dedupeKey', 'match:' || v_other,
        'vars', jsonb_build_object('name', v_name, 'interest', v_interest),   -- NOTIFICATIONS PLAN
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

-- C. Liked Me reminders: live members get one only for real likes unseen for 24 h, through the gatekeeper
CREATE OR REPLACE FUNCTION public.send_like_reminders(p_now timestamp with time zone DEFAULT NULL::timestamp with time zone, p_only_users uuid[] DEFAULT NULL::uuid[])
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  s record;
  rec record;
  v_now timestamptz := coalesce(p_now, now());
  v_live boolean := p_now is null or abs(extract(epoch from (p_now - now()))) < 120;
  v_local timestamp;
  v_day date;
  v_min integer;
  v_seg integer;
  v_cap integer;
  v_sent_today integer;
  v_due integer;
  v_hold text;
  v_liker record;
  v_premium boolean;
  v_title text;
  v_body text;
  v_data jsonb;
  v_key text;
  v_sent integer := 0;
  v_plan_n integer; v_plan_since timestamptz; v_plan_liker uuid; v_plan_name text; v_plan_ctx jsonb;   -- NOTIFICATIONS PLAN
begin
  select * into s from public.like_reminder_settings();
  if not s.enabled then
    return 0;
  end if;
  v_seg := ((s.day_end_hour - s.day_start_hour) * 60) / greatest(s.max_per_day, 1);

  for rec in
    with targets as (
      select distinct l.liked_id as uid
      from public.likes l
      where l.created_at < v_now - s.min_like_age
        and l.created_at > v_now - s.max_like_age
        and (p_only_users is null or l.liked_id = any(p_only_users))
    )
    select p.id, public.user_timezone(p.timezone, p.country_code) as tz
    from targets t
    join public.profiles p on p.id = t.uid
    where p.account_status = 'active'
      and p.is_admin is not true
      and coalesce(p.notification_permission, '') <> 'denied'
      and exists (select 1 from public.push_tokens pt where pt.user_id = p.id)
  loop
    begin
      v_local := v_now at time zone rec.tz;
      -- NOTIFICATIONS PLAN: for a member the plan is live for, the Liked Me reminder is sent ONLY for REAL likes still unanswered and unseen
      -- for 24 h; the gatekeeper owns the daily rhythm (09:00 slot), the once-a-day lock, budgets and spacing.
      if public.notify_enabled(rec.id, 'gate') then
        select count(*)::int, min(u.liked_at), (array_agg(u.liker_id order by u.liked_at))[1], (array_agg(u.first_name order by u.liked_at))[1]
          into v_plan_n, v_plan_since, v_plan_liker, v_plan_name
        from public.undecided_likers(rec.id, v_now - interval '22 hours') u   -- (the helper itself already requires 2 h: 22 + 2 = 24 h)
        where not exists (select 1 from public.notify_liked_me_seen lms where lms.user_id = rec.id and lms.seen_at >= u.liked_at);
        continue when coalesce(v_plan_n, 0) = 0;
        v_key := 'like_reminder:' || v_plan_liker || ':' || v_local::date;
        v_data := jsonb_build_object('action', 'open_liked_me');
        v_plan_ctx := jsonb_build_object('n', v_plan_n, 'due_at', v_plan_since + interval '24 hours', 'first_name', v_plan_name);
        continue when not public.notify_can_send(rec.id, 'like_reminder', 'like_reminder', v_key, v_plan_ctx, v_now);
        insert into public.like_reminder_log (user_id, liker_id, local_day, slot, sent_at, dedupe_key)
        values (rec.id, v_plan_liker, v_local::date, 0, v_now, v_key)
        on conflict (user_id, liker_id, local_day) do nothing;
        continue when not found;
        perform net.http_post(
          url := 'https://tgjsyyihabsovironesw.supabase.co/functions/v1/send-push-notification',
          headers := jsonb_build_object(
            'Content-Type', 'application/json',
            'x-cron-secret', (select value from public.internal_secrets where key = 'worker_cron_secret'),
            'Authorization', 'Bearer ' || (select value from public.internal_secrets where key = 'notification_cron_anon_key')),
          body := jsonb_build_object('title', case when v_plan_n = 1 then '1 like is waiting' else v_plan_n || ' likes are waiting' end,
            'body', 'Open Liked Me to see who.', 'userId', rec.id, 'type', 'system', 'category', 'like_reminder', 'kind', 'like_reminder',
            'dedupeKey', v_key, 'vars', v_plan_ctx, 'data', v_data));
        v_sent := v_sent + 1;
        continue;
      end if;

      v_day := v_local::date;
      v_min := extract(hour from v_local)::int * 60 + extract(minute from v_local)::int;
      continue when v_min < s.day_start_hour * 60 or v_min >= s.day_end_hour * 60;

      select least(s.max_per_day, count(*))::int into v_cap from public.undecided_likers(rec.id, v_now);
      continue when v_cap = 0;

      select count(*) into v_sent_today from public.like_reminder_log g where g.user_id = rec.id and g.local_day = v_day;
      continue when v_sent_today >= v_cap;

      -- Slots: part k of the waking day + a random minute inside its first (length - 30) minutes.
      select count(*) into v_due
      from generate_series(0, s.max_per_day - 1) k
      where s.day_start_hour * 60 + k * v_seg
            + mod(abs(hashtext(rec.id::text || v_day::text || k::text)), greatest(v_seg - 30, 1)) <= v_min;
      continue when v_sent_today >= v_due;

      continue when exists (
        select 1 from public.like_reminder_log g
        where g.user_id = rec.id and g.sent_at > v_now - s.spacing and g.sent_at <= v_now);

      if v_live then
        select h.hold_reason into v_hold from public.marketing_push_hold(rec.id, false, false, true) h;
        continue when v_hold is not null;
        continue when exists (
          select 1 from public.push_delivery_log l
          where l.user_id = rec.id and l.decision = 'sent' and l.created_at > now() - s.spacing);
      end if;

      -- A different liker: not already today; prefer not reminded within repeat_gap; oldest reminder first.
      select u.liker_id, u.first_name, lr.last_at into v_liker
      from public.undecided_likers(rec.id, v_now) u
      left join lateral (
        select max(g.sent_at) as last_at from public.like_reminder_log g
        where g.user_id = rec.id and g.liker_id = u.liker_id
      ) lr on true
      where not exists (
        select 1 from public.like_reminder_log g
        where g.user_id = rec.id and g.liker_id = u.liker_id and g.local_day = v_day)
      order by (lr.last_at is not null and lr.last_at > v_now - s.repeat_gap),
               lr.last_at nulls first,
               hashtext(rec.id::text || v_day::text || u.liker_id::text)
      limit 1;
      continue when v_liker.liker_id is null;

      select exists (
        select 1 from public.user_subscriptions us
        where us.user_id = rec.id and us.plan_name = 'premium'
          and us.status in ('active', 'cancelled')
          and (us.expires_at is null or us.expires_at > now())
      ) into v_premium;

      select c.title, c.body into v_title, v_body
      from public.like_reminder_copy(
        abs(hashtext(rec.id::text || v_day::text)) + v_sent_today,
        v_premium, v_liker.first_name,
        (select count(*)::int from public.undecided_likers(rec.id, v_now))) c;

      v_key := 'like_reminder:' || v_liker.liker_id || ':' || v_day;
      v_data := jsonb_build_object('action', 'open_liked_me');
      if v_premium then
        -- senderId = the liker's photo on the notification; premium only.
        v_data := v_data || jsonb_build_object('senderId', v_liker.liker_id);
      end if;

      insert into public.like_reminder_log (user_id, liker_id, local_day, slot, sent_at, dedupe_key)
      values (rec.id, v_liker.liker_id, v_day, v_sent_today, v_now, v_key)
      on conflict (user_id, liker_id, local_day) do nothing;
      continue when not found;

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
          'category', 'like_reminder',
          'kind', 'like_reminder',
          'dedupeKey', v_key,
          'data', v_data
        )
      );
      v_sent := v_sent + 1;
    exception when others then
      raise warning 'send_like_reminders: skipping user % after error: %', rec.id, sqlerrm;
    end;
  end loop;

  -- Keep 30 days of history.
  delete from public.like_reminder_log where sent_at < v_now - interval '30 days';
  return v_sent;
end;
$function$;

-- D. Smart suggestions become the INTEREST PICK for live members (slots, budgets, wording come from the gatekeeper)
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
      and (public.notify_enabled(p.id, 'gate') or extract(hour from z.local_now) between 9 and 20)   -- NOTIFICATIONS PLAN: the gatekeeper owns the rhythm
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
      -- a daily push is due within the hour: that one goes first
      and (public.notify_enabled(p.id, 'gate') or not exists (select 1 from public.broadcast_recipients r
                      where r.user_id = p.id and r.status in ('pending', 'processing')
                        and r.next_attempt_at between now() - interval '5 minutes' and now() + interval '60 minutes'))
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

      -- NOTIFICATIONS PLAN: the interest pick goes through the gatekeeper (live members only; others unchanged)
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
          'vars', jsonb_build_object('name', public.push_name(c.first_name), 'age', v_age, 'interest', public.notify_shared_interest(rec.interests, c.interests)),   -- NOTIFICATIONS PLAN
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

-- E. Recommended = the Daily drop (once a day); Similar is replaced by the interest pick for live members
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
  v_has_pick boolean; v_pick_done boolean; v_vname text; v_vint text;   -- NOTIFICATIONS PLAN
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
      and (public.notify_enabled(p.id, 'gate') or z.local_hour between v_first_hour + mod(abs(hashtext(p.id::text || ((now() at time zone z.tz)::date)::text)), 2)
                           and v_end_hour)   -- NOTIFICATIONS PLAN: live members follow the gatekeeper's slots
      and case p_row_key
            when 'recommended' then p.last_recommendation_sent_date is distinct from (now() at time zone z.tz)::date
            else p.last_similar_sent_date is distinct from (now() at time zone z.tz)::date
          end
      and (public.notify_enabled(p.id, 'gate') or p.last_recommendation_sent_at is null
           or p.last_recommendation_sent_at < now() - v_min_gap
           or z.local_hour >= v_end_hour)
    order by p.last_recommendation_sent_at nulls first
    limit 20000
  loop
    begin
      v_today := (now() at time zone rec.tz)::date;
      v_last_hour := rec.local_hour >= v_end_hour;
      -- NOTIFICATIONS PLAN: 'Similar' is replaced by the interest pick; 'Recommended' is the Daily drop (once a day, gatekeeper timing)
      continue when p_row_key = 'similar' and public.notify_enabled(rec.id, 'gate');

      -- In the app right now, just got a like/match/message, another push in
      -- the last 90 minutes or a daily push due within the hour: try next hour.
      -- The last hour still sends, unless something went out in the last 30 minutes.
      if public.notify_enabled(rec.id, 'gate') then
        null;   -- NOTIFICATIONS PLAN: the gatekeeper decides below (in the app, recent pushes, spacing)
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

      -- NOTIFICATIONS PLAN: Daily drop through the gatekeeper.  A Drip Pick the member already acted on today skips the push.
      v_vname := null; v_vint := null;
      if v_candidate_id is not null then
        select public.push_name(cp.first_name), public.notify_shared_interest(rec.interests, cp.interests) into v_vname, v_vint
          from public.profiles cp where cp.id = v_candidate_id;
      end if;
      if public.notify_enabled(rec.id, 'gate') then
        select exists (select 1 from public.drip_picks dp where rec.id in (dp.member_a, dp.member_b) and dp.pick_date = v_today and dp.outcome = 'open'),
               exists (select 1 from public.drip_picks dp where rec.id in (dp.member_a, dp.member_b) and dp.pick_date = v_today and dp.outcome <> 'open')
          into v_has_pick, v_pick_done;
        continue when v_pick_done;
        continue when not public.notify_can_send(rec.id, 'recommendation', 'recommended', p_row_key || ':' || v_today::text,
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
          'dedupeKey', p_row_key || ':' || v_today::text,
          'vars', jsonb_build_object('has_pick', coalesce(v_has_pick, false), 'n', v_count, 'name', v_vname, 'interest', v_vint),   -- NOTIFICATIONS PLAN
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

-- F. Games: live members are limited by the plan (1 a week, 15:00 slot) instead of the Tue/Thu/Sun window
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
      and (public.notify_enabled(p.id, 'gate') or (extract(isodow from z.local_now) in (2, 4, 7)
                                                    and extract(hour from z.local_now) between 11 and 19))   -- NOTIFICATIONS PLAN: live members: 1 a week, 15:00 slot
      and p.last_game_notification_sent_week is distinct from date_trunc('week', z.local_now)::date
    limit 20000
  loop
    begin
      -- On their day, or a later game day this week if that one didn't work out.
      continue when extract(isodow from rec.local_now) < rec.game_day and not public.notify_enabled(rec.id, 'gate');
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

-- G. Re-engagement is the interest pick for members who have drifted (Away: shares the 2 a week; Long gone: 1 every 2 weeks)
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
        public.notify_enabled(p.id, 'gate')   -- NOTIFICATIONS PLAN: the gatekeeper paces live members
        or p.last_reengagement_sent_at is null
        or p.last_reengagement_sent_at < now() - interval '10 hours'
      )
      -- Gone 30+ days: push_eligibility never allows these, so don't try.
      and public.user_last_active_at(p.id) > now() - case when public.notify_enabled(p.id, 'gate') then interval '91 days' else interval '30 days' end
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

      if public.notify_enabled(rec.user_id, 'gate') then
        null;   -- NOTIFICATIONS PLAN: no fixed 10 h / 24 h gap; the gatekeeper's budget does it
      elsif v_is_premium then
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
          'vars', jsonb_build_object('name', public.push_name(v_candidate.first_name), 'age', v_age,
                                       'interest', public.notify_shared_interest(rec.interests, v_candidate.interests)),   -- NOTIFICATIONS PLAN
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

-- H1. Streak at risk: live members get it at 21:00 local (only when not opened today), through the gatekeeper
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
      continue when not public.notify_enabled(rec.user_id, 'gate') and not (rec.local_hour between 17 and 20
                         or (v_utc_hour >= 21 and rec.local_hour between 8 and 21));   -- NOTIFICATIONS PLAN: live members: 21:00 slot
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
          'vars', jsonb_build_object('streak', rec.current_streak),   -- NOTIFICATIONS PLAN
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

-- H2. Streak restart: 08:30 local for live members (was 00:10 UTC for everybody)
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
    select p.id as user_id, public.notify_enabled(p.id, 'gate') as live,
           extract(hour from (now() at time zone public.user_timezone(p.timezone, p.country_code)))::integer as local_hour
    from public.profiles p
    where p.account_status = 'active'
      and p.is_admin is not true
      and p.current_streak > 0
      and p.last_streak_date <= v_today - 2
      and exists (select 1 from public.push_tokens pt where pt.user_id = p.id)
    limit 5000
  loop
    begin
      -- NOTIFICATIONS PLAN: members the plan is not live for are handled exactly as before, once, in the 00:10 UTC run.  Live members
      -- are looked at every hour and get the restart push at 08:30 local ("the morning after"); past 11:00 local the streak is
      -- simply reset without a push.
      if not rec.live and extract(hour from (now() at time zone 'utc')) <> 0 then
        continue;
      end if;
      if rec.live then
        if rec.local_hour >= 11 or rec.local_hour < 8 then
          if rec.local_hour >= 11 then update public.profiles set current_streak = 0 where id = rec.user_id; end if;
          continue;
        end if;
      end if;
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
      -- a live member whose slot is not open yet is tried again next hour (the streak is reset only once the push was decided)
      if rec.live and not coalesce(v_allowed, false) then continue; end if;
      update public.profiles set current_streak = 0 where id = rec.user_id;
    exception when others then
      raise warning 'send_streak_broken_notifications: skipping user % after error: %', rec.user_id, sqlerrm;
    end;
  end loop;
end;
$function$;

-- I1. Boost nudges are not part of the plan: live members no longer get them
CREATE OR REPLACE FUNCTION public.send_boost_nudges(p_now timestamp with time zone DEFAULT NULL::timestamp with time zone, p_only_users uuid[] DEFAULT NULL::uuid[])
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  s jsonb := public.boost_settings();
  v_now timestamptz := coalesce(p_now, now());
  v_live boolean := p_now is null or abs(extract(epoch from (p_now - now()))) < 120;
  v_start int := (s->>'nudge_window_start_min')::int;
  v_end int := (s->>'nudge_window_end_min')::int;
  v_until int := (s->>'nudge_send_until_min')::int;
  v_min_gap int := (s->>'nudge_min_gap_days')::int;
  v_max_gap int := (s->>'nudge_max_gap_days')::int;
  rec record;
  v_local timestamp;
  v_day date;
  v_min int;
  v_slot int;
  v_last date;
  v_gap int;
  v_premium boolean;
  v_hold text;
  v_variant int;
  v_title text;
  v_body text;
  v_key text;
  v_sent int := 0;
begin
  if not coalesce((s->>'nudge_enabled')::boolean, false) then
    return 0;
  end if;

  for rec in
    select p.id, public.user_timezone(p.timezone, p.country_code) as tz
    from public.profiles p
    where p.account_status = 'active'
      and p.is_admin is not true
      and coalesce(p.notification_permission, '') <> 'denied'
      and exists (select 1 from public.push_tokens t where t.user_id = p.id)
      and (p_only_users is null or p.id = any(p_only_users))
      and not public.notify_enabled(p.id, 'gate')   -- NOTIFICATIONS PLAN: the plan has no Boost nudges (Boost RESULTS only)
  loop
    begin
      v_local := v_now at time zone rec.tz;
      v_day := v_local::date;
      v_min := extract(hour from v_local)::int * 60 + extract(minute from v_local)::int;

      -- Evening only, never 22:00-08:00.
      continue when v_min < v_start or v_min >= v_until;
      -- Today's random minute in 18:00-21:30.
      v_slot := v_start + mod(abs(hashtext(rec.id::text || ':' || v_day::text || ':boost_nudge')), greatest(v_end - v_start, 1));
      continue when v_min < v_slot;
      -- Once a day at most.
      continue when exists (select 1 from public.boost_nudge_log g where g.user_id = rec.id and g.local_day = v_day);
      -- Every 2-3 days: the gap after each nudge is picked from the day it went out.
      select max(g.local_day) into v_last from public.boost_nudge_log g where g.user_id = rec.id and g.local_day < v_day;
      if v_last is null then
        -- First one: spread over the first two days so not everyone gets it the same evening.
        continue when mod(abs(hashtext(rec.id::text || ':' || v_day::text || ':first')), 2) = 1;
      else
        v_gap := v_min_gap + mod(abs(hashtext(rec.id::text || ':' || v_last::text || ':gap')), greatest(v_max_gap - v_min_gap + 1, 1));
        continue when (v_day - v_last) < v_gap;
      end if;
      -- Used the app recently enough for this to make sense.
      continue when coalesce(public.user_last_active_at(rec.id), '-infinity'::timestamptz)
                    < v_now - make_interval(days => (s->>'nudge_active_within_days')::int);
      -- Can boost right now.
      continue when exists (select 1 from public.profile_boosts b
                            where b.user_id = rec.id and b.started_at <= v_now and b.ends_at > v_now);
      v_premium := public.user_is_premium_now(rec.id);
      continue when not v_premium and public.boost_next_free_at(rec.id, v_now) is not null;

      if v_live then
        -- Not in the app right now / no fresh match or message (same hold as the daily pushes).
        select h.hold_reason into v_hold from public.marketing_push_hold(rec.id, false, false, true) h;
        continue when v_hold is not null;
        -- No push of any kind in the last 45 minutes.
        continue when exists (
          select 1 from public.push_delivery_log l
          where l.user_id = rec.id and l.decision <> 'suppressed'
            and l.created_at > now() - make_interval(mins => (s->>'nudge_recent_push_minutes')::int));
      end if;

      v_variant := mod(abs(hashtext(rec.id::text || ':' || v_day::text || ':copy')), 4);
      select c.title, c.body into v_title, v_body
      from public.boost_nudge_copy(v_variant,
             case when v_premium then (case when public.is_gold_member(rec.id) then 30 else 15 end) else (s->>'free_minutes')::int end) c;
      v_key := 'boost_nudge:' || v_day;

      insert into public.boost_nudge_log (user_id, local_day, sent_at, variant, dedupe_key)
      values (rec.id, v_day, v_now, v_variant, v_key)
      on conflict (user_id, local_day) do nothing;
      continue when not found;

      perform public.boost_push(rec.id, v_title, v_body, 'recommendation', 'boost_nudge', v_key,
                                jsonb_build_object('action', 'open_boost'));
      v_sent := v_sent + 1;
    exception when others then
      raise warning 'send_boost_nudges: skipping user % after error: %', rec.id, sqlerrm;
    end;
  end loop;

  delete from public.boost_nudge_log where sent_at < v_now - interval '90 days';
  return v_sent;
end;
$function$;

-- I2. Boost result: for live members night and in-app are decided by the gatekeeper (silent / in-app banner)
CREATE OR REPLACE FUNCTION public.boost_end_push_blocker(p_user uuid, p_started timestamp with time zone, p_now timestamp with time zone, p_live boolean)
 RETURNS text
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_settings jsonb := public.boost_settings();
  v_hour int;
  v_perm text;
  v_tz text;
begin
  select p.notification_permission, public.user_timezone(p.timezone, p.country_code) into v_perm, v_tz
  from public.profiles p where p.id = p_user;
  begin
    v_hour := extract(hour from (p_now at time zone v_tz))::int;
  exception when others then
    v_hour := extract(hour from (p_now at time zone 'UTC'))::int;
  end;

  if not coalesce((v_settings->>'end_push')::boolean, false) then
    return 'disabled';
  elsif exists (select 1 from public.profile_boosts b2
                where b2.user_id = p_user and b2.started_at > p_started and b2.started_at <= p_now) then
    return 'boosted_again';
  elsif (v_hour >= 22 or v_hour < 8) and not public.notify_enabled(p_user, 'gate') then   -- NOTIFICATIONS PLAN: live members get it silently
    return 'quiet_hours';
  elsif coalesce(v_perm, '') = 'denied' or not exists (select 1 from public.push_tokens t where t.user_id = p_user) then
    return 'no_device';
  elsif p_live and not public.notify_enabled(p_user, 'gate') and public.user_last_active_at(p_user)
                   > p_now - make_interval(mins => (v_settings->>'end_push_in_app_minutes')::int) then   -- (live: the gatekeeper's in-app rule)
    return 'in_app';
  end if;
  return null;
end;
$function$;

-- I3. Boost result push carries the real views / likes
CREATE OR REPLACE FUNCTION public.send_boost_end_pushes(p_now timestamp with time zone DEFAULT NULL::timestamp with time zone, p_only_users uuid[] DEFAULT NULL::uuid[])
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_now timestamptz := coalesce(p_now, now());
  v_live boolean := p_now is null or abs(extract(epoch from (p_now - now()))) < 120;
  rec record;
  v_result text;
  v_sent int := 0;
begin
  for rec in
    select b.id, b.user_id, b.kind, b.started_at, s.status as s_status, s.result as s_result
    from public.profile_boosts b
    left join public.boost_sessions s on s.boost_id = b.id
    where b.end_push_at is null
      and b.ends_at <= v_now
      and b.ends_at > v_now - interval '30 minutes'
      and (p_only_users is null or b.user_id = any(p_only_users))
    for update of b skip locked
  loop
    begin
      -- guarantee not decided yet (extension / return): the finalize job will settle it first
      if rec.s_status is not null and rec.s_status <> 'done' then
        continue;
      end if;

      v_result := public.boost_end_push_blocker(rec.user_id, rec.started_at, v_now, v_live);

      if v_result is null then
        perform public.boost_push(
          rec.user_id, 'Your Boost has ended',
          case when rec.s_result is not null then public.boost_result_copy(rec.s_result)
               when rec.kind = 'premium' then 'Boost again any time.'
               else 'Your next free Boost is tomorrow.' end,
          'recommendation', 'boost_ended', 'boost_end:' || rec.id,
          jsonb_build_object('action', 'open_boost', 'boostId', rec.id,
            -- NOTIFICATIONS PLAN: real numbers for the wording library
            'views', coalesce(rec.s_result->>'seen', ''), 'likes', coalesce(rec.s_result->>'likes', ''),
            'boost_state', case when coalesce((rec.s_result->>'returned')::boolean, false) then 'returned' else 'result' end));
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

-- J. First-message reminders (match nudges) are the plan's 'Your turn' family for live members
CREATE OR REPLACE FUNCTION public.send_match_nudges(p_now timestamp with time zone DEFAULT now(), p_only_users uuid[] DEFAULT NULL::uuid[], p_dry_run boolean DEFAULT false)
 RETURNS TABLE(nudge_user uuid, nudge_kind text, nudge_match_ids uuid[], nudge_title text, nudge_body text, nudge_sent boolean)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  s jsonb := public.match_nudge_settings();
  v_now timestamptz := coalesce(p_now, now());
  -- A real run (not a back-dated test) also obeys the live "not in the app / no recent push" holds.
  v_live boolean := abs(extract(epoch from (coalesce(p_now, now()) - now()))) < 120;
  v_min_age interval := make_interval(hours => (s->>'min_age_hours')::int);
  v_max_age interval := make_interval(hours => (s->>'max_age_hours')::int);
  v_start int := (s->>'window_start_min')::int;
  v_end int := (s->>'window_end_min')::int;
  rec record;
  v_local timestamp;
  v_day date;
  v_min int;
  v_hold text;
  v_ids uuid[];
  v_count int;
  v_partner uuid;
  v_name text;
  v_variant int;
  v_title text;
  v_body text;
  v_data jsonb;
  v_inserted int;
begin
  if not coalesce((s->>'enabled')::boolean, false) then
    return;
  end if;
  -- Two overlapping runs must never both push (a real run only; a dry run writes nothing).
  if not p_dry_run and not pg_try_advisory_xact_lock(hashtextextended('send_match_nudges', 0)) then
    return;
  end if;

  for rec in
    select u.uid, public.user_timezone(p.timezone, p.country_code) as tz
    from (
      select m.user1_id as uid
      from public.matches m
      where m.created_at <= v_now - v_min_age and m.created_at > v_now - v_max_age
        and m.first_message_at is null
        and not exists (select 1 from public.chats c where c.match_id = m.id)
      union
      select m.user2_id
      from public.matches m
      where m.created_at <= v_now - v_min_age and m.created_at > v_now - v_max_age
        and m.first_message_at is null
        and not exists (select 1 from public.chats c where c.match_id = m.id)
    ) u
    join public.profiles p on p.id = u.uid
    where p.account_status = 'active'
      and p.is_admin is not true
      and coalesce(p.is_archived, false) = false
      and coalesce(p.notification_permission, '') <> 'denied'
      and exists (select 1 from public.push_tokens t where t.user_id = p.id)
      and (p_only_users is null or p.id = any(p_only_users))
    order by u.uid
  loop
    begin
      v_local := v_now at time zone rec.tz;
      v_day := v_local::date;
      v_min := extract(hour from v_local)::int * 60 + extract(minute from v_local)::int;

      -- Their own daytime only (never at night, whatever time zone they are in).
      continue when v_min < v_start or v_min >= v_end;
      -- One nudge push per person per local day.
      continue when exists (select 1 from public.match_nudge_log g where g.user_id = rec.uid and g.local_day = v_day);
      -- Used the app recently enough for this to make sense.
      continue when coalesce(public.user_last_active_at(rec.uid), '-infinity'::timestamptz)
                    < v_now - make_interval(days => (s->>'active_within_days')::int);

      if v_live and not public.notify_enabled(rec.uid, 'gate') then   -- NOTIFICATIONS PLAN: live members: the gatekeeper does this
        -- Not in the app right now, and not right after a match / message (the same hold the daily pushes obey).
        select h.hold_reason into v_hold from public.marketing_push_hold(rec.uid, false, false, true) h;
        continue when v_hold is not null;
        -- No push of any kind in the last 45 minutes.
        continue when exists (
          select 1 from public.push_delivery_log l
          where l.user_id = rec.uid and l.decision <> 'suppressed'
            and l.created_at > now() - make_interval(mins => (s->>'recent_push_minutes')::int));
      end if;

      -- This person's waiting matches: made a day ago, never written in, not nudged for this person yet, the other person
      -- is a real active member and neither has blocked the other. Newest first.
      select array_agg(q.match_id order by q.created_at desc, q.match_id),
             count(*)::int,
             (array_agg(q.partner_id order by q.created_at desc, q.match_id))[1],
             (array_agg(q.pname order by q.created_at desc, q.match_id))[1]
        into v_ids, v_count, v_partner, v_name
      from (
        select m.id as match_id, m.created_at, pp.id as partner_id, pp.first_name as pname
        from public.matches m
        join public.profiles pp on pp.id = case when m.user1_id = rec.uid then m.user2_id else m.user1_id end
        where (m.user1_id = rec.uid or m.user2_id = rec.uid)
          and m.created_at <= v_now - v_min_age and m.created_at > v_now - v_max_age
          and m.first_message_at is null
          and not exists (select 1 from public.chats c where c.match_id = m.id)
          and not exists (select 1 from public.match_nudge_log g where g.match_id = m.id and g.user_id = rec.uid)
          and pp.account_status = 'active'
          and pp.is_admin is not true
          and coalesce(pp.is_archived, false) = false
          and not exists (
            select 1 from public.blocks b
            where (b.blocker_id = rec.uid and b.blocked_id = pp.id) or (b.blocker_id = pp.id and b.blocked_id = rec.uid))
      ) q;
      continue when coalesce(v_count, 0) = 0;

      -- "ama serwaa" / "PRINCE" read as "Ama" / "Prince", like every other notification; a mixed-case name is left alone.
      v_name := split_part(btrim(coalesce(v_name, '')), ' ', 1);
      if v_name <> '' and (v_name = lower(v_name) or v_name = upper(v_name)) then
        v_name := initcap(lower(v_name));
      end if;

      v_variant := mod(abs(hashtext(rec.uid::text || ':' || v_day::text || ':match_nudge')), 3);
      select c.title, c.body into v_title, v_body
      from public.match_nudge_copy(v_variant, case when v_count = 1 then v_name else null end, v_count) c;

      -- One match: the tap opens that exact chat and the push wears their photo (senderId). Several: the chat list.
      v_data := case when v_count = 1
        then jsonb_build_object('action', 'open_chat', 'chatId', v_ids[1], 'matchId', v_ids[1], 'senderId', v_partner)
        else jsonb_build_object('action', 'open_chat')
      end;

      -- NOTIFICATIONS PLAN: first-message reminder through the gatekeeper (before any state is written)
      continue when v_live and not public.notify_can_send(rec.uid, 'recommendation', 'match_nudge', 'match_nudge:' || v_day::text,
        jsonb_build_object('reminder', 'first_message', 'name', case when v_count = 1 then v_name end, 'match_id', case when v_count = 1 then v_ids[1] end,
                           'interest', case when v_count = 1 then (select public.notify_shared_interest(a.interests, c.interests) from public.profiles a, public.profiles c where a.id = rec.uid and c.id = v_partner) end),
        v_now);

      if p_dry_run then
        nudge_user := rec.uid; nudge_kind := case when v_count = 1 then 'single' else 'group' end;
        nudge_match_ids := v_ids; nudge_title := v_title; nudge_body := v_body; nudge_sent := false;
        return next;
        continue;
      end if;

      -- Recorded in the same transaction as the push is queued (pg_net sends it when this commits).
      insert into public.match_nudge_log (match_id, user_id, local_day, sent_at, variant)
      select x, rec.uid, v_day, v_now, v_variant from unnest(v_ids) as x
      on conflict (match_id, user_id) do nothing;
      get diagnostics v_inserted = row_count;
      if v_inserted <> v_count then
        raise exception 'match nudge for % was already recorded', rec.uid; -- rolls this person back; nothing is sent twice
      end if;
      update public.matches set nudge_sent_at = coalesce(nudge_sent_at, v_now) where id = any(v_ids);

      perform public.boost_push(rec.uid, v_title, v_body, 'recommendation', 'match_nudge',
                                'match_nudge:' || v_day::text, v_data);

      nudge_user := rec.uid; nudge_kind := case when v_count = 1 then 'single' else 'group' end;
      nudge_match_ids := v_ids; nudge_title := v_title; nudge_body := v_body; nudge_sent := true;
      return next;
    exception when others then
      raise warning 'send_match_nudges: skipping user % after error: %', rec.uid, sqlerrm;
    end;
  end loop;

  if not p_dry_run then
    delete from public.match_nudge_log where sent_at < v_now - interval '90 days';
  end if;
  return;
end;
$function$;

-- K. Welcome: 20 minutes after the profile is complete, New members only (live members)
CREATE OR REPLACE FUNCTION public.process_pending_welcome_notifications()
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  rec record;
  v_new boolean; v_idle boolean;   -- NOTIFICATIONS PLAN
begin
  for rec in
    select id, user_id
    from public.pending_welcome_notifications
    where sent = false and send_at <= now()
    order by send_at
    limit 50
  loop
    -- NOTIFICATIONS PLAN: for a live member the welcome goes 20 minutes after the profile is complete (New members only).  Until
    -- then it waits; a member who is no longer New just has it marked done.
    if public.notify_enabled(rec.user_id, 'gate') then
      select p.created_at > now() - make_interval(days => public.notify_cfg('new_days', 10)::int), p.updated_at <= now() - interval '20 minutes'
        into v_new, v_idle from public.profiles p where p.id = rec.user_id;
      if v_new is distinct from true then
        update public.pending_welcome_notifications set sent = true where id = rec.id;
        continue;
      end if;
      if not public.notify_profile_complete(rec.user_id) or v_idle is distinct from true then
        continue;
      end if;
    end if;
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
        'vars', jsonb_build_object('name', (select public.push_name(p.first_name) from public.profiles p where p.id = rec.user_id)),   -- NOTIFICATIONS PLAN
        'data', jsonb_build_object('action', 'open_profile')
      )
    );

    update public.pending_welcome_notifications
      set sent = true
      where id = rec.id;
  end loop;
end;
$function$;

-- L. Profile views: in-app only for live members
CREATE OR REPLACE FUNCTION public.record_profile_view(p_viewed_id uuid, p_source text DEFAULT 'other'::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_viewer uuid := auth.uid();
  v_source text := case when p_source in ('dripcheck', 'circle', 'liked', 'chat') then p_source else 'other' end;
  v_view_id bigint;
  v_allowed boolean;
  v_reason text;
  v_title text;
  v_body text;
begin
  if v_viewer is null or p_viewed_id is null or p_viewed_id = v_viewer then
    return jsonb_build_object('recorded', false, 'reason', 'invalid');
  end if;
  if not exists (select 1 from public.profiles p where p.id = p_viewed_id) then
    return jsonb_build_object('recorded', false, 'reason', 'no_profile');
  end if;
  if exists (
    select 1 from public.blocks b
    where (b.blocker_id = v_viewer and b.blocked_id = p_viewed_id)
       or (b.blocker_id = p_viewed_id and b.blocked_id = v_viewer)) then
    return jsonb_build_object('recorded', false, 'reason', 'blocked');
  end if;
  -- One view per person per 6 hours (opening the same profile again doesn't count again).
  if exists (
    select 1 from public.profile_views v
    where v.viewer_id = v_viewer and v.viewed_id = p_viewed_id and v.created_at > now() - interval '6 hours') then
    return jsonb_build_object('recorded', false, 'reason', 'recent');
  end if;

  insert into public.profile_views (viewer_id, viewed_id, source)
  values (v_viewer, p_viewed_id, v_source)
  returning id into v_view_id;

  -- ---- Should the viewed person get a push for this? ----
  if exists (select 1 from public.profiles p where p.id = p_viewed_id and coalesce(p.is_archived, false)) then
    return jsonb_build_object('recorded', true, 'pushed', false, 'reason', 'archived');
  end if;
  if exists (
    select 1 from public.matches m
    where (m.user1_id = v_viewer and m.user2_id = p_viewed_id)
       or (m.user1_id = p_viewed_id and m.user2_id = v_viewer)) then
    return jsonb_build_object('recorded', true, 'pushed', false, 'reason', 'matched');
  end if;
  if exists (
    select 1 from public.likes l
    where l.liker_id = v_viewer and l.liked_id = p_viewed_id and l.created_at > now() - interval '1 day') then
    return jsonb_build_object('recorded', true, 'pushed', false, 'reason', 'liked');
  end if;
  if exists (
    select 1 from public.profile_views v
    where v.viewer_id = v_viewer and v.viewed_id = p_viewed_id and v.pushed_at > now() - interval '7 days') then
    return jsonb_build_object('recorded', true, 'pushed', false, 'reason', 'pair_recent');
  end if;
  if (select count(*) from public.profile_views v
      where v.viewed_id = p_viewed_id and v.pushed_at > now() - interval '24 hours') >= 2
     or exists (select 1 from public.profile_views v
      where v.viewed_id = p_viewed_id and v.pushed_at > now() - interval '4 hours') then
    return jsonb_build_object('recorded', true, 'pushed', false, 'reason', 'paced');
  end if;
  -- NOTIFICATIONS PLAN: a profile view is never a push for live members; it stays in the in-app inbox.
  if public.notify_enabled(p_viewed_id, 'gate') then
    select c.title, c.body into v_title, v_body from public.pick_push_copy(p_viewed_id, 'profile_view', '{}'::jsonb) c;
    insert into public.notifications (user_id, type, title, message, category, kind, is_read, data)
    values (p_viewed_id, 'system', coalesce(v_title, 'Someone viewed your profile'), coalesce(v_body, 'Take a look at who''s around.'),
            'event', 'profile_view', false, jsonb_build_object('action', 'open_discover', 'inboxOnly', 'true'));
    update public.profile_views set pushed_at = now() where id = v_view_id;
    return jsonb_build_object('recorded', true, 'pushed', false, 'reason', 'in_app_only');
  end if;
  select e.allowed, e.reason into v_allowed, v_reason
  from public.push_eligibility(p_viewed_id, 'event', 'profile_view', null) e;
  if not coalesce(v_allowed, false) then
    return jsonb_build_object('recorded', true, 'pushed', false, 'reason', coalesce(v_reason, 'not_eligible'));
  end if;

  select c.title, c.body into v_title, v_body from public.pick_push_copy(p_viewed_id, 'profile_view', '{}'::jsonb) c;
  if v_title is null then
    v_title := 'Someone viewed your profile';
    v_body := 'Take a look at who''s around.';
  end if;

  perform net.http_post(
    url := 'https://tgjsyyihabsovironesw.supabase.co/functions/v1/send-push-notification',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-cron-secret', (select value from public.internal_secrets where key = 'worker_cron_secret'),
      'Authorization', 'Bearer ' || (select s.value from public.internal_secrets s where s.key = 'notification_cron_anon_key')
    ),
    -- No senderId: the push must never show (or let the app look up) who looked.
    body := jsonb_build_object(
      'title', v_title,
      'body', v_body,
      'userId', p_viewed_id,
      'type', 'system',
      'category', 'event',
      'kind', 'profile_view',
      'dedupeKey', 'profile_view:' || v_view_id,
      'data', jsonb_build_object('action', 'open_discover')
    )
  );
  update public.profile_views set pushed_at = now() where id = v_view_id;
  return jsonb_build_object('recorded', true, 'pushed', true);
exception when others then
  raise warning 'record_profile_view failed: %', sqlerrm;
  return jsonb_build_object('recorded', false, 'reason', 'error');
end;
$function$;

-- M. Daily rotation broadcasts: live members only if opted in, 2 a week, no follow-up
CREATE OR REPLACE FUNCTION public.plan_daily_pushes(p_limit integer DEFAULT 500)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  u record;
  w record;
  m record;
  v_today date;
  v_midnight timestamptz;
  v_dow integer;
  v_active boolean;
  v_need integer;
  v_recent text[];
  v_pitches integer;
  v_pitch_today boolean;
  v_times timestamptz[];
  v_titles text[];
  v_pair boolean;
  v_paired boolean;
  v_added integer;
  v_send_at timestamptz;
  v_follow_at timestamptz;
  v_campaign uuid;
  v_touched uuid[] := '{}';
  v_checked integer := 0;
begin
  if not public.try_acquire_worker_lock('plan-daily-pushes', 300) then
    return 0;
  end if;

  begin
    for u in
      select p.id, lower(trim(p.email)) as email, p.country, p.created_at, z.tz, z.local_now,
             public.user_last_active_at(p.id) as last_active,
             coalesce(us.plan_name = 'premium'
                      and us.status in ('active', 'cancelled', 'payment_pending')
                      and (us.expires_at is null or us.expires_at > now() - interval '30 minutes'), false) as is_premium,
             t.have
      from public.profiles p
      cross join lateral (
        select public.user_timezone(p.timezone, p.country_code) as tz,
               now() at time zone public.user_timezone(p.timezone, p.country_code) as local_now
      ) z
      left join public.push_day_plans d on d.user_id = p.id and d.local_date = z.local_now::date
      -- The day's pushes so far: daily pushes sent or still to come, plus any
      -- other broadcast (manual) they got today.
      cross join lateral (
        select count(*) filter (where c.occurrence_time = 'rotation' and c.occurrence_date = z.local_now::date
                                  and not r.follow_up and r.status in ('pending', 'processing', 'sent'))
             + count(*) filter (where c.occurrence_time is distinct from 'rotation' and r.status = 'sent'
                                  and r.sent_at >= (z.local_now::date::timestamp at time zone z.tz)) as have
        from public.broadcast_recipients r
        join public.broadcast_campaigns c on c.id = r.campaign_id
        where r.user_id = p.id and r.created_at > now() - interval '2 days'
      ) t
      left join public.user_subscriptions us on us.user_id = p.id
      where coalesce(p.account_status, 'active') = 'active'
        and coalesce(p.is_admin, false) = false
        and coalesce(p.notification_permission, '') <> 'denied'
        and exists (select 1 from public.push_tokens pt where pt.user_id = p.id)
        -- NOTIFICATIONS PLAN: for live members broadcasts go only to those who switched on Offers and news
        and (not public.notify_enabled(p.id, 'gate')
             or exists (select 1 from public.member_notify_settings s where s.user_id = p.id and s.offers))
        and z.local_now::time < time '20:30'
        and t.have < 2
        -- Checked about hourly (planned, or topped up after a drop).
        and (d.checked_at is null or d.checked_at < now() - interval '50 minutes')
      order by d.checked_at nulls first, p.id
      limit p_limit
    loop
      begin
        v_today := u.local_now::date;
        v_midnight := v_today::timestamp at time zone u.tz;
        v_dow := extract(isodow from u.local_now)::integer;
        v_active := coalesce(u.last_active > now() - interval '3 days', false);
        v_need := 2 - u.have;
        -- NOTIFICATIONS PLAN: live members: at most 1 a day and 2 a week, never a follow-up
        if public.notify_enabled(u.id, 'gate') then
          v_need := case when (select count(*) from public.broadcast_recipients r2
                                where r2.user_id = u.id and r2.status in ('pending', 'processing', 'sent')
                                  and r2.created_at > now() - interval '7 days') >= 2 then 0 else least(1, v_need) end;
        end if;

        -- Titles they've had in the last 14 days and today, today's push times,
        -- Premium messages in the last 7 days.
        select coalesce(array_agg(distinct c.title), '{}'),
               count(*) filter (where s.audience <> 'all' and r.created_at > now() - interval '7 days'),
               coalesce(array_agg(distinct c.title) filter (
                 where (c.occurrence_time = 'rotation' and c.occurrence_date = v_today) or r.sent_at >= v_midnight), '{}'),
               coalesce(array_agg(coalesce(r.sent_at, r.next_attempt_at)) filter (
                 where (c.occurrence_time = 'rotation' and c.occurrence_date = v_today and not r.follow_up)
                    or (c.occurrence_time is distinct from 'rotation' and r.sent_at >= v_midnight)), '{}'),
               coalesce(bool_or(s.audience <> 'all' and c.occurrence_date = v_today), false),
               coalesce(bool_or(r.follow_up and c.occurrence_date = v_today), false)
          into v_recent, v_pitches, v_titles, v_times, v_pitch_today, v_paired
        from public.broadcast_recipients r
        join public.broadcast_campaigns c on c.id = r.campaign_id
        left join public.scheduled_broadcasts s on s.id = c.scheduled_broadcast_id
        where r.user_id = u.id
          and r.status in ('pending', 'processing', 'sent')
          and r.created_at > now() - interval '14 days';

        -- About 1 day in 3, an active member's daily push gets a follow-up.
        v_pair := v_active and not v_paired and v_dow in (1, 3, 5, 6, 7) and random() < 0.35
                  and not public.notify_enabled(u.id, 'gate');   -- NOTIFICATIONS PLAN: follow-up broadcast removed
        v_added := 0;

        for w in
          select x.name,
                 date_trunc('minute', (v_today + x.from_t) + random() * (x.to_t - x.from_t)) as local_at
          from (values ('morning', time '08:00', time '10:00'),
                       ('midday', time '11:00', time '13:00'),
                       ('afternoon', time '14:00', time '16:00'),
                       ('early_evening', time '17:00', time '19:00'),
                       ('evening', time '19:00', time '21:00')) as x(name, from_t, to_t)
          order by random()
        loop
          exit when v_added >= v_need;
          v_send_at := w.local_at at time zone u.tz;
          continue when v_send_at < now() + interval '10 minutes';
          continue when exists (select 1 from unnest(v_times) t
                                where abs(extract(epoch from (t - v_send_at))) < 280 * 60);

          -- Something new to them in 14 days; if they've had everything, an
          -- older one (never one they already had today).
          select * into m from public.pick_rotation_message(
            u.email, u.country, u.created_at, u.is_premium, v_active, u.local_now, w.name, v_send_at,
            v_recent || v_titles, v_active and v_pitches < 2 and not v_pitch_today);
          if not found then
            select * into m from public.pick_rotation_message(
              u.email, u.country, u.created_at, u.is_premium, v_active, u.local_now, w.name, v_send_at,
              v_titles, false);
          end if;
          continue when not found;

          v_campaign := public.add_rotation_push(m.id, v_today, u.id, v_send_at, false, true);
          continue when v_campaign is null;
          v_times := v_times || v_send_at;
          v_titles := v_titles || m.title;
          v_pitch_today := v_pitch_today or m.audience <> 'all';
          v_added := v_added + 1;
          if not (v_campaign = any (v_touched)) then
            v_touched := v_touched || v_campaign;
          end if;

          -- The follow-up: a second, different message 3-8 minutes later
          -- (midday on, finishing before 9pm). Optional.
          if v_pair and not v_paired and w.name <> 'morning' and w.local_at::time <= time '20:50' then
            v_follow_at := v_send_at + make_interval(mins => 3 + floor(random() * 6)::integer);
            select * into m from public.pick_rotation_message(
              u.email, u.country, u.created_at, u.is_premium, v_active, u.local_now, w.name, v_follow_at,
              v_recent || v_titles, v_pitches < 2 and not v_pitch_today);
            if found then
              v_campaign := public.add_rotation_push(m.id, v_today, u.id, v_follow_at, true, false);
              if v_campaign is not null then
                v_paired := true;
                v_titles := v_titles || m.title;
                v_pitch_today := v_pitch_today or m.audience <> 'all';
                if not (v_campaign = any (v_touched)) then
                  v_touched := v_touched || v_campaign;
                end if;
              end if;
            end if;
          end if;
        end loop;

        insert into public.push_day_plans (user_id, local_date, planned, checked_at)
        values (u.id, v_today, u.have + v_added, now())
        on conflict (user_id, local_date) do update set planned = excluded.planned, checked_at = now();
        v_checked := v_checked + 1;
      exception when others then
        raise warning 'plan_daily_pushes: skipped user % (%)', u.id, sqlerrm;
      end;
    end loop;

    update public.broadcast_campaigns c
       set total_recipients = (select count(*) from public.broadcast_recipients r where r.campaign_id = c.id),
           status = 'processing'
     where c.id = any (v_touched);

    delete from public.push_day_plans where local_date < current_date - 30;
  exception when others then
    perform public.release_worker_lock('plan-daily-pushes');
    raise;
  end;

  perform public.release_worker_lock('plan-daily-pushes');
  return v_checked;
end;
$function$;

-- N. Catch-up emails for likes / matches: none for Gone members (live)
CREATE OR REPLACE FUNCTION public.claim_missed_notifications(p_max_users integer DEFAULT 200, p_email_budget integer DEFAULT 0, p_dry_run boolean DEFAULT false, p_only_users uuid[] DEFAULT NULL::uuid[])
 RETURNS TABLE(user_id uuid, route text, reason text, local_hour integer, email text, first_name text, like_count integer, match_count integer, match_sender_ids text[], item_ids bigint[])
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
#variable_conflict use_column
declare
  r record;
  v_route record;
  v_elig record;
  v_returned integer := 0;
  v_emails integer := 0;
  v_recent integer;
  v_claimed bigint[];
begin
  if not p_dry_run then
    update public.notification_email_queue q set status = 'pending'
     where q.status = 'claimed' and q.handled_at < now() - interval '30 minutes'
       and (p_only_users is null or q.user_id = any (p_only_users));
    update public.notification_email_queue q set status = 'expired', handled_at = now()
     where q.status = 'pending'
       and q.created_at < now() - case when q.kind = 'match' then interval '72 hours' else interval '48 hours' end
       and (p_only_users is null or q.user_id = any (p_only_users));
  end if;

  for r in
    select q.user_id as uid,
           (count(*) filter (where q.kind = 'like'))::integer as likes,
           (count(*) filter (where q.kind = 'match'))::integer as matches,
           coalesce(array_agg(q.data->>'senderId') filter (
             where q.kind = 'match' and coalesce(q.data->>'senderId', '') <> ''), '{}'::text[]) as match_senders,
           array_agg(q.id) as ids
    from public.notification_email_queue q
    where q.status = 'pending'
      and (p_only_users is null or q.user_id = any (p_only_users))
      and q.created_at > now() - case when q.kind = 'match' then interval '72 hours' else interval '48 hours' end
    group by q.user_id
    order by count(*) filter (where q.kind = 'match') desc, min(q.created_at)
  loop
    exit when v_returned >= p_max_users;

    if not p_dry_run then
      perform pg_advisory_xact_lock(hashtextextended('missed-notifications:' || r.uid::text, 0));
    end if;

    select * into v_route from public.missed_notification_route(r.uid);
    -- NOTIFICATIONS PLAN: members on the email plan: their like / match catch-up emails come from the email plan, none for Gone
    if public.notify_enabled(r.uid, 'email') and v_route.route = 'email' then
      -- the email plan sends these (push off, or unopened 24 h) with its own caps; Gone members get account emails only
      v_route.route := 'none';
      v_route.reason := case when exists (select 1 from public.notify_member_groups g where g.user_id = r.uid and g.grp = 'gone') then 'gone_account_emails_only' else 'handled_by_email_plan' end;
    end if;

    if v_route.route = 'none' then
      if not p_dry_run then
        update public.notification_email_queue q
           set status = 'dropped', channel = v_route.reason, handled_at = now()
         where q.id = any (r.ids) and q.status = 'pending';
      end if;
      continue;
    end if;

    if v_route.route = 'push' then
      select * into v_elig from public.push_eligibility(r.uid, 'event', 'like', null);
      if not coalesce(v_elig.allowed, false) then continue; end if;
    else
      select count(*) into v_recent from (
        select 1 from public.email_send_queue e
         where e.user_id = r.uid and e.kind = 'notification'
           and e.created_at > now() - interval '24 hours' and e.status <> 'failed'
        union all
        select 1 from public.notification_email_queue c
         where c.user_id = r.uid and c.status = 'claimed' and c.channel = 'email'
         group by c.handled_at
      ) recent;
      if v_recent >= 2 then continue; end if;
      if v_emails >= p_email_budget then continue; end if;
    end if;

    if p_dry_run then
      v_claimed := r.ids;
    else
      with upd as (
        update public.notification_email_queue q
           set status = 'claimed', channel = v_route.route, handled_at = now()
         where q.id = any (r.ids) and q.status = 'pending'
        returning q.id
      )
      select array_agg(upd.id) into v_claimed from upd;
      if v_claimed is null then continue; end if;
    end if;

    if v_route.route = 'email' then v_emails := v_emails + 1; end if;
    v_returned := v_returned + 1;
    return query select r.uid, v_route.route, v_route.reason, v_route.local_hour, v_route.email,
                        v_route.first_name, r.likes, r.matches, r.match_senders, v_claimed;
  end loop;
end;
$function$;

-- O. NEW senders for the plan (live members only; with the switch off they do nothing) --------------------------------------------
create table if not exists public.notify_your_turn_log (
  user_id uuid not null,
  match_id uuid not null,
  chat_id uuid not null,
  sent_at timestamptz not null default now(),
  primary key (user_id, match_id, chat_id)
);
alter table public.notify_your_turn_log enable row level security;
revoke all on public.notify_your_turn_log from public, anon, authenticated;

-- "Your turn with {Name}": the other person wrote last, the member has not answered for 6 h (and it is under 48 h old).
create or replace function public.send_your_turn_reminders(p_now timestamptz DEFAULT NULL, p_only_users uuid[] DEFAULT NULL, p_dry_run boolean DEFAULT false)
returns integer
language plpgsql security definer set search_path = ''
as $function$
declare
  v_now timestamptz := coalesce(p_now, now());
  r record;
  v_sent integer := 0;
begin
  for r in
    select u.uid, m.id as match_id, c.id as chat_id, c.created_at as last_at, c.sender_id as partner, pp.first_name, pm.interests as my_interests, pp.interests as their_interests
    from (select user1_id as uid from public.matches union select user2_id from public.matches) u
    join public.matches m on u.uid in (m.user1_id, m.user2_id)
    join lateral (select x.id, x.sender_id, x.created_at from public.chats x where x.match_id = m.id order by x.created_at desc limit 1) c on true
    join public.profiles pp on pp.id = c.sender_id
    join public.profiles pm on pm.id = u.uid
    where c.sender_id <> u.uid
      and c.created_at < v_now - interval '6 hours' and c.created_at > v_now - interval '48 hours'
      and pp.account_status = 'active' and coalesce(pp.is_archived, false) = false
      and (p_only_users is null or u.uid = any (p_only_users))
      and not exists (select 1 from public.notify_your_turn_log g where g.user_id = u.uid and g.match_id = m.id and g.chat_id = c.id)
      and not exists (select 1 from public.blocks b where (b.blocker_id = u.uid and b.blocked_id = pp.id) or (b.blocker_id = pp.id and b.blocked_id = u.uid))
    order by c.created_at
    limit 500
  loop
    begin
      continue when not public.notify_enabled(r.uid, 'gate');
      continue when not public.notify_can_send(r.uid, 'engagement', 'your_turn', 'your_turn:' || r.chat_id::text,
        jsonb_build_object('reminder', 'reply', 'name', public.push_name(r.first_name), 'match_id', r.match_id,
                           'interest', public.notify_shared_interest(r.my_interests, r.their_interests), 'due_at', r.last_at + interval '6 hours'), v_now);
      if p_dry_run then v_sent := v_sent + 1; continue; end if;
      insert into public.notify_your_turn_log (user_id, match_id, chat_id) values (r.uid, r.match_id, r.chat_id) on conflict do nothing;
      continue when not found;
      perform net.http_post(
        url := 'https://tgjsyyihabsovironesw.supabase.co/functions/v1/send-push-notification',
        headers := jsonb_build_object('Content-Type', 'application/json',
          'x-cron-secret', (select value from public.internal_secrets where key = 'worker_cron_secret'),
          'Authorization', 'Bearer ' || (select value from public.internal_secrets where key = 'notification_cron_anon_key')),
        body := jsonb_build_object('title', 'Your turn with ' || coalesce(public.push_name(r.first_name), 'Someone'), 'body', 'A quick reply keeps it going.',
          'userId', r.uid, 'type', 'system', 'category', 'engagement', 'kind', 'your_turn', 'dedupeKey', 'your_turn:' || r.chat_id::text,
          'vars', jsonb_build_object('reminder', 'reply', 'name', public.push_name(r.first_name), 'match_id', r.match_id,
                                     'interest', public.notify_shared_interest(r.my_interests, r.their_interests), 'due_at', r.last_at + interval '6 hours'),
          'data', jsonb_build_object('action', 'open_chat', 'chatId', r.match_id, 'matchId', r.match_id, 'senderId', r.partner)));
      v_sent := v_sent + 1;
    exception when others then
      raise warning 'send_your_turn_reminders: skipped % (%)', r.uid, sqlerrm;
    end;
  end loop;
  delete from public.notify_your_turn_log where sent_at < v_now - interval '30 days';
  return v_sent;
end;
$function$;
revoke all on function public.send_your_turn_reminders(timestamptz, uuid[], boolean) from public, anon, authenticated;

-- Profile tip, day 1 (the day after signup) for New members whose profile is incomplete: fewer than 3 photos, no bio, or not verified.
create or replace function public.send_profile_tips(p_now timestamptz DEFAULT NULL, p_only_users uuid[] DEFAULT NULL, p_dry_run boolean DEFAULT false)
returns integer
language plpgsql security definer set search_path = ''
as $function$
declare
  v_now timestamptz := coalesce(p_now, now());
  r record;
  v_ctx jsonb;
  v_sent integer := 0;
begin
  for r in
    select p.id,
           (select count(*) from public.user_images i where i.user_id = p.id and i.is_approved and i.image_order <> -1)::int as photos,
           nullif(btrim(coalesce(p.bio, '')), '') is null as no_bio,
           not coalesce(p.is_verified, false) as not_verified
    from public.profiles p
    where p.account_status = 'active' and p.is_admin is not true
      and p.created_at > v_now - interval '3 days' and p.created_at < v_now
      and (p_only_users is null or p.id = any (p_only_users))
    limit 1000
  loop
    begin
      continue when not public.notify_enabled(r.id, 'gate');
      continue when not (r.photos < 3 or r.no_bio or r.not_verified);
      v_ctx := jsonb_build_object('photos', r.photos, 'no_bio', r.no_bio, 'not_verified', r.not_verified);
      continue when not public.notify_can_send(r.id, 'engagement', 'profile_tip', 'profile_tip:' || r.id::text, v_ctx, v_now);
      if p_dry_run then v_sent := v_sent + 1; continue; end if;
      perform net.http_post(
        url := 'https://tgjsyyihabsovironesw.supabase.co/functions/v1/send-push-notification',
        headers := jsonb_build_object('Content-Type', 'application/json',
          'x-cron-secret', (select value from public.internal_secrets where key = 'worker_cron_secret'),
          'Authorization', 'Bearer ' || (select value from public.internal_secrets where key = 'notification_cron_anon_key')),
        body := jsonb_build_object(
          'title', case when r.photos < 3 then 'Add one more photo' when r.no_bio then 'Say a little about you' else 'Get verified' end,
          'body', case when r.photos < 3 then 'Profiles with 3+ photos are shown more.' when r.no_bio then 'A short bio helps the right people find you.'
                       else 'Verified profiles are shown more on DripLove.' end,
          'userId', r.id, 'type', 'system', 'category', 'engagement', 'kind', 'profile_tip', 'dedupeKey', 'profile_tip:' || r.id::text,
          'vars', v_ctx, 'data', jsonb_build_object('action', 'open_profile')));
      v_sent := v_sent + 1;
    exception when others then
      raise warning 'send_profile_tips: skipped % (%)', r.id, sqlerrm;
    end;
  end loop;
  return v_sent;
end;
$function$;
revoke all on function public.send_profile_tips(timestamptz, uuid[], boolean) from public, anon, authenticated;


-- Premium offer (15:00 slot; 1 from day 3 New, 1 a week Active / Less active): ONLY members who switched on Offers and news and are not
-- paying. "Premium is X% off" appears only when a real, dated discount is passed in (none is configured today, so the plain versions go).
create or replace function public.send_premium_offers(p_now timestamptz DEFAULT NULL, p_only_users uuid[] DEFAULT NULL, p_dry_run boolean DEFAULT false)
returns integer
language plpgsql security definer set search_path = ''
as $function$
declare
  v_now timestamptz := coalesce(p_now, now());
  r record;
  v_ctx jsonb;
  v_sent integer := 0;
begin
  for r in
    select p.id, exists (select 1 from public.undecided_likers(p.id, v_now)) as likes_waiting
    from public.profiles p
    join public.member_notify_settings s on s.user_id = p.id and s.offers
    where p.account_status = 'active' and p.is_admin is not true
      and (p_only_users is null or p.id = any (p_only_users))
    limit 2000
  loop
    begin
      continue when not public.notify_enabled(r.id, 'gate') or public.user_is_premium_now(r.id);
      v_ctx := jsonb_build_object('likes_waiting', r.likes_waiting);
      continue when not public.notify_can_send(r.id, 'offer', 'premium_offer', 'premium_offer:' || to_char(v_now, 'IYYY-IW'), v_ctx, v_now);
      if p_dry_run then v_sent := v_sent + 1; continue; end if;
      perform net.http_post(
        url := 'https://tgjsyyihabsovironesw.supabase.co/functions/v1/send-push-notification',
        headers := jsonb_build_object('Content-Type', 'application/json',
          'x-cron-secret', (select value from public.internal_secrets where key = 'worker_cron_secret'),
          'Authorization', 'Bearer ' || (select value from public.internal_secrets where key = 'notification_cron_anon_key')),
        body := jsonb_build_object('title', 'Get seen first', 'body', 'Premium includes a free Boost every week.',
          'userId', r.id, 'type', 'system', 'category', 'offer', 'kind', 'premium_offer',
          'dedupeKey', 'premium_offer:' || to_char(v_now, 'IYYY-IW'), 'vars', v_ctx, 'data', jsonb_build_object('action', 'open_premium')));
      v_sent := v_sent + 1;
    exception when others then
      raise warning 'send_premium_offers: skipped % (%)', r.id, sqlerrm;
    end;
  end loop;
  return v_sent;
end;
$function$;
revoke all on function public.send_premium_offers(timestamptz, uuid[], boolean) from public, anon, authenticated;

-- "Invite a friend" ask: right after a match or a good Boost result (last 3 days); never in the first 7 days (the plan table: New days 8-10,
-- Active once every 2 weeks); only while the member still has rewards left this month.
create or replace function public.send_invite_asks(p_now timestamptz DEFAULT NULL, p_only_users uuid[] DEFAULT NULL, p_dry_run boolean DEFAULT false)
returns integer
language plpgsql security definer set search_path = ''
as $function$
declare
  v_now timestamptz := coalesce(p_now, now());
  r record;
  v_ctx jsonb;
  v_sent integer := 0;
begin
  for r in
    select p.id,
           exists (select 1 from public.matches m where p.id in (m.user1_id, m.user2_id) and m.created_at > v_now - interval '3 days') as after_match,
           exists (select 1 from public.boost_sessions b where b.member_id = p.id and b.status = 'done' and coalesce((b.result ->> 'returned')::boolean, false) = false
                   and b.created_at > v_now - interval '3 days') as after_boost
    from public.profiles p
    where p.account_status = 'active' and p.is_admin is not true and p.created_at < v_now - interval '7 days'
      and (p_only_users is null or p.id = any (p_only_users))
    limit 2000
  loop
    begin
      continue when not (r.after_match or r.after_boost);
      continue when not public.notify_enabled(r.id, 'gate') or not public.notify_enabled(r.id, 'invite');
      continue when public.invite_rewards_left(r.id) <= 0;
      v_ctx := jsonb_build_object('after_match', r.after_match, 'after_boost', r.after_boost);
      continue when not public.notify_can_send(r.id, 'engagement', 'invite', 'invite:' || to_char(v_now, 'IYYY-IW'), v_ctx, v_now);
      if p_dry_run then v_sent := v_sent + 1; continue; end if;
      perform net.http_post(
        url := 'https://tgjsyyihabsovironesw.supabase.co/functions/v1/send-push-notification',
        headers := jsonb_build_object('Content-Type', 'application/json',
          'x-cron-secret', (select value from public.internal_secrets where key = 'worker_cron_secret'),
          'Authorization', 'Bearer ' || (select value from public.internal_secrets where key = 'notification_cron_anon_key')),
        body := jsonb_build_object('title', 'Invite a friend, get a Boost', 'body', 'When they join, you both get one free.',
          'userId', r.id, 'type', 'system', 'category', 'engagement', 'kind', 'invite',
          'dedupeKey', 'invite:' || to_char(v_now, 'IYYY-IW'), 'vars', v_ctx, 'data', jsonb_build_object('action', 'open_invite')));
      v_sent := v_sent + 1;
    exception when others then
      raise warning 'send_invite_asks: skipped % (%)', r.id, sqlerrm;
    end;
  end loop;
  return v_sent;
end;
$function$;
revoke all on function public.send_invite_asks(timestamptz, uuid[], boolean) from public, anon, authenticated;

-- Cron: the new senders, and the streak restart job now looks every hour (not-live members are still handled only at 00 UTC).
do $$
begin
  if exists (select 1 from cron.job where jobname = 'send-your-turn-reminders') then perform cron.unschedule('send-your-turn-reminders'); end if;
  perform cron.schedule('send-your-turn-reminders', '25,55 * * * *', 'select public.send_your_turn_reminders();');
  if exists (select 1 from cron.job where jobname = 'send-profile-tips') then perform cron.unschedule('send-profile-tips'); end if;
  perform cron.schedule('send-profile-tips', '35 * * * *', 'select public.send_profile_tips();');
  if exists (select 1 from cron.job where jobname = 'send-premium-offers') then perform cron.unschedule('send-premium-offers'); end if;
  perform cron.schedule('send-premium-offers', '48 * * * *', 'select public.send_premium_offers();');
  if exists (select 1 from cron.job where jobname = 'send-invite-asks') then perform cron.unschedule('send-invite-asks'); end if;
  perform cron.schedule('send-invite-asks', '52 * * * *', 'select public.send_invite_asks();');
  perform cron.alter_job((select jobid from cron.job where jobname = 'send-streak-broken-notifications'), schedule := '10 * * * *');
end $$;

-- Smart suggestions: so DripLove feels alive, everyone hears from us at least about every 3 hours while awake.
--
-- An hourly gap-filler (send_smart_suggestions). It only sends when the person has had NO push in the last
-- 3 hours, it's 9:00-20:59 their local time, they aren't in the app right now (last 30 min), they haven't
-- turned "Smart suggestions" off, and there is a real person to suggest. At most 4 a day. Other pushes (likes,
-- matches, messages, daily picks, rotation messages) count toward the 3 hours, so this only fills the gaps.
--
-- Content is always a real, current person who fits their preferences (today's picks from
-- ensure_recommendation_picks, else a fresh match by shared interests), with the shared interest/trait:
--   Premium: names them and opens their profile.
--   Free:    says what they have in common ("Someone who loves music"), never who; the tap opens the Premium
--            page with that teaser. get_smart_suggestion() reveals the person only once they're Premium.

-- ---------------------------------------------------------------- opt-out
alter table public.profiles add column if not exists smart_suggestions_enabled boolean not null default true;

-- ---------------------------------------------------------------- what was suggested to whom
create table if not exists public.smart_suggestions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  profile_id uuid not null references public.profiles(id) on delete cascade,
  reason text,          -- what they really share, e.g. 'You both love music' (null when nothing)
  tease text,           -- the same, without saying who: 'Someone who loves music'
  sent_premium boolean not null default false,
  created_at timestamptz not null default now(),
  opened_at timestamptz
);
create index if not exists smart_suggestions_user_created_idx on public.smart_suggestions (user_id, created_at desc);
alter table public.smart_suggestions enable row level security;
revoke all on public.smart_suggestions from anon, authenticated;

-- ---------------------------------------------------------------- the tap: who is it?
create or replace function public.get_smart_suggestion(p_id uuid)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_uid uuid := auth.uid();
  s public.smart_suggestions;
  c record;
  v_age integer;
begin
  if v_uid is null then
    return jsonb_build_object('ok', false, 'error', 'not_signed_in');
  end if;
  select * into s from public.smart_suggestions where id = p_id and user_id = v_uid;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'not_found');
  end if;
  update public.smart_suggestions set opened_at = coalesce(opened_at, now()) where id = s.id;

  select p.first_name, p.date_of_birth, p.city, p.account_status, p.is_archived into c
  from public.profiles p where p.id = s.profile_id;
  v_age := case when c.date_of_birth is not null then extract(year from age(c.date_of_birth))::int end;

  if public.user_is_premium_now(v_uid) then
    return jsonb_build_object('ok', true, 'locked', false, 'profile_id', s.profile_id,
                              'available', coalesce(c.account_status = 'active' and c.is_archived is not true, false),
                              'reason', s.reason, 'tease', s.tease, 'age', v_age, 'city', c.city);
  end if;
  -- Free: what they have in common, never who.
  return jsonb_build_object('ok', true, 'locked', true, 'reason', s.reason, 'tease', s.tease, 'age', v_age, 'city', c.city);
end;
$$;
revoke all on function public.get_smart_suggestion(uuid) from public, anon;
grant execute on function public.get_smart_suggestion(uuid) to authenticated;

-- ---------------------------------------------------------------- what they really have in common
-- Only things both people actually picked; each phrased for its kind. Nothing shared -> no claim (nulls).
create or replace function public.smart_shared_trait(
  p_viewer_interests text[], p_viewer_languages text[], p_viewer_pets text[], p_viewer_intent text,
  p_candidate_interests text[], p_candidate_languages text[], p_candidate_pets text[], p_candidate_intent text
)
returns table (both_phrase text, tease text)
language plpgsql
immutable
set search_path to ''
as $$
declare
  v text;
begin
  select x into v from unnest(coalesce(p_candidate_interests, '{}'::text[])) x
  where x = any(coalesce(p_viewer_interests, '{}'::text[])) limit 1;
  if v is not null then
    return query select 'You both love ' || lower(v), 'Someone who loves ' || lower(v); return;
  end if;
  select x into v from unnest(coalesce(p_candidate_languages, '{}'::text[])) x
  where x = any(coalesce(p_viewer_languages, '{}'::text[])) and lower(x) <> 'english' limit 1;
  if v is not null then
    return query select 'You both speak ' || v, 'Someone who speaks ' || v; return;
  end if;
  select x into v from unnest(coalesce(p_candidate_pets, '{}'::text[])) x
  where x = any(coalesce(p_viewer_pets, '{}'::text[])) and x in ('dog', 'cat') limit 1;
  if v is not null then
    return query select 'You''re both ' || v || ' people', 'A fellow ' || v || ' lover'; return;
  end if;
  if p_viewer_intent is not null and p_viewer_intent = p_candidate_intent
     and p_viewer_intent in ('serious', 'casual', 'long-term') then
    v := case p_viewer_intent when 'serious' then 'something serious' when 'casual' then 'something casual'
                              else 'something long-term' end;
    return query select 'You''re both looking for ' || v, 'Someone looking for ' || v; return;
  end if;
  return query select null::text, null::text;
end;
$$;

-- ---------------------------------------------------------------- wording (no emojis, honest, varied)
create or replace function public.smart_suggestion_copy(
  p_premium boolean, p_seed integer, p_viewer text, p_name text, p_age integer, p_city text,
  p_both text, p_tease text
)
returns table (title text, body text)
language sql
immutable
set search_path to ''
as $$
  with v as (
    select nullif(btrim(coalesce(p_viewer, '')), '') as viewer,
           initcap(btrim(coalesce(p_name, ''))) as name,
           coalesce(initcap(btrim(coalesce(p_name, ''))) || coalesce(', ' || p_age, ''), 'Someone') as who,
           nullif(btrim(coalesce(p_city, '')), '') as city,
           nullif(btrim(coalesce(p_both, '')), '') as both_,
           nullif(btrim(coalesce(p_tease, '')), '') as tease,
           mod(abs(coalesce(p_seed, 0)), 4) as n
  )
  select
    case
      when p_premium then
        case v.n
          when 0 then v.who || ' could be your type'
          when 1 then 'Meet ' || v.who
          when 2 then coalesce(v.viewer || ', ', '') || 'someone you might click with'
          else case when v.both_ is not null then 'You and ' || v.name || ' have something in common'
                    else v.who || ' fits what you like' end
        end
      else
        case v.n
          when 0 then coalesce(v.tease, 'Someone') || ' could be your type'
          when 1 then coalesce(v.viewer || ', you', 'You') || ' have a new suggestion'
          when 2 then 'A match for your vibe'
          else coalesce(v.tease || ' is on DripLove', 'Someone could be your type')
        end
    end,
    case
      when p_premium then
        case v.n
          when 2 then v.who || coalesce(' in ' || v.city, '') || '. ' || coalesce(v.both_ || '.', 'Take a look.')
          else coalesce(v.both_ || '. ', '') || coalesce('In ' || v.city || '. ', '') || 'Take a look and say hi.'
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
$$;

-- ---------------------------------------------------------------- the hourly gap-filler
create or replace function public.send_smart_suggestions(
  p_limit integer default 400,
  p_only_users uuid[] default null,
  p_dry_run boolean default false,
  p_now timestamptz default null   -- tests only: pretend it's this time for the local-hour window
)
returns integer
language plpgsql
security definer
set search_path to ''
as $$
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
      from public.smart_suggestion_copy(v_premium, abs(hashtext(rec.id::text || now()::text)),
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
$$;
revoke all on function public.send_smart_suggestions(integer, uuid[], boolean, timestamptz) from public, anon, authenticated;

do $$
begin
  perform cron.unschedule(jobid) from cron.job where jobname = 'send-smart-suggestions-hourly';
  perform cron.schedule('send-smart-suggestions-hourly', '40 * * * *', 'select public.send_smart_suggestions();');
end $$;

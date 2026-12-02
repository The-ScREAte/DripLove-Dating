-- Profile views + rotating notification copy.
--
-- 1. A profile view is recorded whenever someone opens another person's info: DripCheck "more info", a Circle
--    profile, a liker on Liked Me (Premium), a match's profile in Chat. The viewed person gets a short, anonymous
--    push ("Your profile is catching eyes", ...) - never who it was. Paced so it never feels spammy:
--      - one recorded view per viewer -> person per 6 hours;
--      - one view push per viewer -> person per 7 days;
--      - at most 2 view pushes per person per day, at least 4 hours apart;
--      - none between matched people, none when the viewer just liked them (the like push covers it),
--        none to archived accounts, none at night (22:00-08:00 local - push_eligibility), none across blocks.
-- 2. Likes, grouped likes, matches and Break-the-ice hellos now rotate through several short phrases instead of
--    one fixed sentence, and a person never gets the same phrase twice in a row.

-- ---------------------------------------------------------------------------------------------------------------
-- Tables
create table if not exists public.profile_views (
  id bigint generated always as identity primary key,
  viewer_id uuid not null references public.profiles(id) on delete cascade,
  viewed_id uuid not null references public.profiles(id) on delete cascade,
  source text not null,
  pushed_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists profile_views_viewed_created_idx on public.profile_views (viewed_id, created_at desc);
create index if not exists profile_views_pair_created_idx on public.profile_views (viewer_id, viewed_id, created_at desc);
create index if not exists profile_views_viewed_pushed_idx on public.profile_views (viewed_id, pushed_at desc) where pushed_at is not null;
alter table public.profile_views enable row level security;
revoke all on public.profile_views from anon, authenticated;

create table if not exists public.push_copy_variants (
  id bigint generated always as identity primary key,
  kind text not null,
  title text not null,
  body text not null default '',
  active boolean not null default true,
  created_at timestamptz not null default now()
);
create index if not exists push_copy_variants_kind_idx on public.push_copy_variants (kind) where active;
alter table public.push_copy_variants enable row level security;
revoke all on public.push_copy_variants from anon, authenticated;

-- ---------------------------------------------------------------------------------------------------------------
-- Copy. Short, plain, no emoji. {name} = the other person's first name, {count} = a number.
-- An empty body means "keep the sender's own body" (the icebreaker keeps its message preview).
insert into public.push_copy_variants (kind, title, body)
select v.kind, v.title, v.body
from (values
  ('profile_view', 'Someone viewed your profile', 'Take a look at who''s around.'),
  ('profile_view', 'Your profile is catching eyes', 'Someone just stopped to take a look.'),
  ('profile_view', 'Someone took a look at you', 'Open DripLove and see who''s new.'),
  ('profile_view', 'You''re getting noticed', 'Someone just checked out your profile.'),
  ('profile_view', 'Someone''s curious about you', 'They just viewed your profile.'),
  ('profile_view', 'Your profile got a visit', 'Someone just stopped by.'),
  ('profile_view', 'Eyes on you', 'Someone just viewed your profile.'),
  ('profile_view', 'Someone noticed you', 'Your profile just caught their eye.'),
  ('profile_view', 'A new profile view', 'Someone is checking you out.'),
  ('profile_view', 'Someone stopped by', 'Your profile caught their attention.'),
  ('profile_view', 'Your profile is getting looks', 'See who''s around on DripLove.'),
  ('profile_view', 'You caught someone''s attention', 'They just took a look at your profile.'),

  ('like', 'Someone new likes you', 'Open Liked Me to take a look.'),
  ('like', 'You''ve got a new like', 'See who''s into you in Liked Me.'),
  ('like', 'Someone likes you', 'Open Liked Me to see more.'),
  ('like', 'A new like for you', 'Someone just liked your profile.'),
  ('like', 'Someone''s into you', 'Take a look in Liked Me.'),
  ('like', 'You caught someone''s eye', 'They liked your profile.'),
  ('like', 'Someone liked your profile', 'See who in Liked Me.'),
  ('like', 'New like', 'Someone is interested in you.'),

  ('like_group', '{count} people liked you', 'Open Liked Me to take a look.'),
  ('like_group', '{count} new likes', 'See who''s into you in Liked Me.'),
  ('like_group', 'You have {count} new likes', 'Open Liked Me to see them.'),
  ('like_group', '{count} people are into you', 'Take a look in Liked Me.'),
  ('like_group', 'Your likes are adding up', '{count} new likes are waiting in Liked Me.'),

  ('match', 'It''s a match', 'You and {name} like each other. Say hello.'),
  ('match', 'You matched with {name}', 'Start the conversation.'),
  ('match', 'New match: {name}', 'Say hi while it''s fresh.'),
  ('match', '{name} likes you too', 'It''s a match. Say hello.'),
  ('match', 'It''s mutual', 'You and {name} matched. Break the ice.'),
  ('match', 'You and {name} matched', 'Send the first message.'),

  ('icebreaker', '{name} said hi', ''),
  ('icebreaker', '{name} broke the ice', ''),
  ('icebreaker', 'A hello from {name}', ''),
  ('icebreaker', '{name} wants to chat', '')
) as v(kind, title, body)
where not exists (select 1 from public.push_copy_variants c where c.kind = v.kind);

-- ---------------------------------------------------------------------------------------------------------------
-- Picks a phrase for this person: random, but never the one they got last time for the same kind.
create or replace function public.pick_push_copy(p_user uuid, p_kind text, p_vars jsonb default '{}'::jsonb)
returns table(title text, body text)
language plpgsql
volatile
security definer
set search_path to ''
as $function$
declare
  v_last text;
  v_title text;
  v_body text;
  v_key text;
  v_val text;
  v_log_kind text := case when p_kind = 'like_group' then 'like' else p_kind end;
begin
  select n.title into v_last
  from public.notifications n
  where n.user_id = p_user and n.kind = v_log_kind
  order by n.created_at desc
  limit 1;

  -- Two passes so the "not the same as last time" rule can compare rendered titles.
  for v_title, v_body in
    select c.title, c.body from public.push_copy_variants c
    where c.kind = p_kind and c.active
    order by random()
  loop
    for v_key, v_val in select key, value from jsonb_each_text(coalesce(p_vars, '{}'::jsonb)) loop
      v_title := replace(v_title, '{' || v_key || '}', coalesce(v_val, ''));
      v_body := replace(v_body, '{' || v_key || '}', coalesce(v_val, ''));
    end loop;
    v_title := upper(left(v_title, 1)) || substr(v_title, 2);
    v_body := case when v_body = '' then '' else upper(left(v_body, 1)) || substr(v_body, 2) end;
    if v_last is null or v_title is distinct from v_last then
      return query select v_title, v_body;
      return;
    end if;
  end loop;
  -- Only one phrase (or every phrase renders the same): use it anyway.
  if v_title is not null then
    return query select v_title, v_body;
  end if;
end;
$function$;
revoke all on function public.pick_push_copy(uuid, text, jsonb) from public, anon, authenticated;
grant execute on function public.pick_push_copy(uuid, text, jsonb) to service_role;

-- ---------------------------------------------------------------------------------------------------------------
-- Called by the app when someone opens another person's info. Anonymous to the viewed person.
create or replace function public.record_profile_view(p_viewed_id uuid, p_source text default 'other')
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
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
revoke all on function public.record_profile_view(uuid, text) from public, anon;
grant execute on function public.record_profile_view(uuid, text) to authenticated;

-- ---------------------------------------------------------------------------------------------------------------
-- push_eligibility: a profile view waits for the morning like a like does (same function, one added kind).
create or replace function public.push_eligibility(p_user_id uuid, p_category text, p_kind text, p_dedupe_key text default null::text)
returns table(allowed boolean, reason text, tier text, local_hour integer)
language plpgsql
stable security definer
set search_path to ''
as $function$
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

  -- A like or a profile view can wait for the morning (likes stay in the app, and the like reminder brings
  -- them up); matches and messages are never held.
  if v_cat = 'event' and lower(coalesce(p_kind, '')) in ('like', 'profile_view') and (v_hour >= 22 or v_hour < 8) then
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

-- ---------------------------------------------------------------------------------------------------------------
-- Like: rotating phrases (same rules as before).
create or replace function public.notify_like_received()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_title text;
  v_body text;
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

  select c.title, c.body into v_title, v_body from public.pick_push_copy(new.liked_id, 'like', '{}'::jsonb) c;
  perform net.http_post(
    url := 'https://tgjsyyihabsovironesw.supabase.co/functions/v1/send-push-notification',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-cron-secret', (select value from public.internal_secrets where key = 'worker_cron_secret'), 'Authorization', 'Bearer ' || (select s.value from public.internal_secrets s where s.key = 'notification_cron_anon_key')
    ),
    body := jsonb_build_object(
      'title', coalesce(v_title, 'Someone new likes you'),
      'body', coalesce(nullif(v_body, ''), 'Open Liked Me to take a look.'),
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

-- ---------------------------------------------------------------------------------------------------------------
-- Match: rotating phrases with the other person's first name (same rules as before).
create or replace function public.notify_match_created()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_trigger_user uuid;
  v_target uuid;
  v_other uuid;
  v_name text;
  v_title text;
  v_body text;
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

-- ---------------------------------------------------------------------------------------------------------------
-- Break the ice: rotating titles; the body keeps the message preview and the 24-hour note.
create or replace function public.notify_icebreaker_received()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_name text;
  v_preview text;
  v_title text;
begin
  select public.push_name(p.first_name) into v_name from public.profiles p where p.id = new.sender_id;
  v_preview := case when char_length(new.message) > 70 then left(new.message, 70) || '…' else new.message end;
  select c.title into v_title
  from public.pick_push_copy(new.recipient_id, 'icebreaker', jsonb_build_object('name', coalesce(nullif(v_name, ''), 'someone'))) c;
  perform public.icebreaker_push(new.recipient_id, new.sender_id, new.match_id,
    coalesce(v_title, coalesce(nullif(v_name, ''), 'Someone') || ' said hi'),
    '"' || v_preview || '" · You have 24 hours to reply',
    'icebreaker:' || new.sender_id);
  return new;
exception when others then
  raise warning 'notify_icebreaker_received failed: %', sqlerrm;
  return new;
end;
$function$;

-- Notification preferences: members choose which kinds of notifications they get - and at least TWO always stay on.
--
-- Eight groups (Profile > Account > Notifications):
--   messages     new messages, hellos from Break the ice
--   matches      new matches, the "say hi" nudge a day after a match
--   likes        likes, Liked Me reminders, profile views
--   suggestions  people you might like (profiles.smart_suggestions_enabled stays the single source of truth for this one)
--   boost        your Boost starting / ending / ready
--   streak       streak reminders and rewards
--   games        the weekly game
--   news         tips, news and offers (broadcasts, re-engagement)
-- Account essentials - a welcome, a rejected photo, payment notices - belong to no group and are always sent.
--
-- Storage: profiles.notification_prefs jsonb, e.g. {"likes": false}. A missing key means ON, so every existing member keeps
-- every notification until they choose otherwise.
--
-- Enforcement is on the SERVER, so it cannot be bypassed from the app:
--   * push_eligibility() - the one gate every push passes through - now refuses a push whose group the member switched off
--     (reason 'user_opted_out'; not a "hold" reason, so nothing is emailed instead);
--   * a trigger refuses ANY change that would leave fewer than two groups on (SQLSTATE 23514, 'AT_LEAST_TWO_NOTIFICATIONS'),
--     however the row is updated;
--   * the app reads and writes through get_my_notification_prefs() / set_my_notification_pref(key, on).
--
-- ONE batch, idempotent. push_eligibility is replaced with the LIVE body (read 2026-12-11) plus the one marked block.
--
-- ROLLBACK:
--   1. re-create push_eligibility without the "NOTIFICATION PREFERENCES" block (previous body: 20261005090000_notification_eligibility_engine.sql
--      and the later migrations that touched it);
--   2. drop trigger if exists ae_enforce_min_two_notifications on public.profiles;
--      drop function if exists public.enforce_min_two_notifications();
--   3. drop function if exists public.set_my_notification_pref(text, boolean);
--      drop function if exists public.get_my_notification_prefs();
--      drop function if exists public.notification_group_enabled(uuid, text);
--      drop function if exists public.notification_group_for(text, text);
--      drop function if exists public.notification_enabled_count(jsonb, boolean);
--   4. alter table public.profiles drop column if exists notification_prefs;

alter table public.profiles add column if not exists notification_prefs jsonb not null default '{}'::jsonb;

-- 1. Which group does a notification belong to? (kind first, then category; NULL = an account essential, always sent.) ------
create or replace function public.notification_group_for(p_category text, p_kind text)
returns text
language sql
immutable
set search_path to ''
as $function$
  select case
    when k in ('message', 'icebreaker') then 'messages'
    when k in ('match', 'match_nudge') then 'matches'
    when k in ('like', 'like_group', 'like_reminder', 'profile_view') or c = 'like_reminder' then 'likes'
    when k like 'boost%' then 'boost'
    when k like 'streak%' then 'streak'
    when k like 'game%' then 'games'
    when c = 'recommendation' or k in ('recommended', 'similar', 'smart_suggestion') then 'suggestions'
    when c in ('broadcast', 'engagement') then 'news'
    else null
  end
  from (select lower(coalesce(p_category, '')) as c, lower(coalesce(p_kind, '')) as k) x;
$function$;

-- 2. How many of the eight are on, given the stored choices (a missing / non-boolean key counts as on). ------------------
create or replace function public.notification_enabled_count(p_prefs jsonb, p_suggestions boolean)
returns integer
language sql
immutable
set search_path to ''
as $function$
  select 8
       - (select count(*) from unnest(array['messages', 'matches', 'likes', 'boost', 'streak', 'games', 'news']) g
          where jsonb_typeof(coalesce(p_prefs, '{}'::jsonb) -> g) = 'boolean' and (p_prefs ->> g)::boolean = false)::integer
       - (case when p_suggestions is false then 1 else 0 end);
$function$;

-- 3. Has this member switched this group off? (server-side only: used by push_eligibility) -------------------------------
create or replace function public.notification_group_enabled(p_user uuid, p_group text)
returns boolean
language sql
stable
security definer
set search_path to ''
as $function$
  select case
    when p_group is null then true
    when p_group = 'suggestions' then coalesce(p.smart_suggestions_enabled, true)
    else coalesce((p.notification_prefs ->> p_group)::boolean, true)
  end
  from public.profiles p
  where p.id = p_user
  union all select true where not exists (select 1 from public.profiles q where q.id = p_user)
  limit 1;
$function$;

-- 4. The rule: never fewer than two on. Also keeps the stored object tidy (only known keys, only true/false). --------------
create or replace function public.enforce_min_two_notifications()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_clean jsonb := '{}'::jsonb;
  g text;
begin
  foreach g in array array['messages', 'matches', 'likes', 'boost', 'streak', 'games', 'news'] loop
    if jsonb_typeof(coalesce(NEW.notification_prefs, '{}'::jsonb) -> g) = 'boolean' then
      v_clean := v_clean || jsonb_build_object(g, (NEW.notification_prefs ->> g)::boolean);
    end if;
  end loop;
  NEW.notification_prefs := v_clean;

  if public.notification_enabled_count(NEW.notification_prefs, NEW.smart_suggestions_enabled) < 2 then
    raise exception 'AT_LEAST_TWO_NOTIFICATIONS' using errcode = '23514',
      hint = 'At least two kinds of notifications stay on so you never miss a match or a message.';
  end if;
  return NEW;
end;
$function$;

drop trigger if exists ae_enforce_min_two_notifications on public.profiles;
create trigger ae_enforce_min_two_notifications
  before insert or update of notification_prefs, smart_suggestions_enabled on public.profiles
  for each row execute function public.enforce_min_two_notifications();

-- 5. What the app calls ----------------------------------------------------------------------------------------------------
create or replace function public.get_my_notification_prefs()
returns jsonb
language sql
stable
security definer
set search_path to ''
as $function$
  select jsonb_build_object(
    'messages',    coalesce((p.notification_prefs ->> 'messages')::boolean, true),
    'matches',     coalesce((p.notification_prefs ->> 'matches')::boolean, true),
    'likes',       coalesce((p.notification_prefs ->> 'likes')::boolean, true),
    'suggestions', coalesce(p.smart_suggestions_enabled, true),
    'boost',       coalesce((p.notification_prefs ->> 'boost')::boolean, true),
    'streak',      coalesce((p.notification_prefs ->> 'streak')::boolean, true),
    'games',       coalesce((p.notification_prefs ->> 'games')::boolean, true),
    'news',        coalesce((p.notification_prefs ->> 'news')::boolean, true),
    'min_enabled', 2
  )
  from public.profiles p
  where p.id = auth.uid();
$function$;

create or replace function public.set_my_notification_pref(p_key text, p_on boolean)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'NOT_AUTHENTICATED' using errcode = '28000';
  end if;
  if p_on is null or p_key is null or p_key not in ('messages', 'matches', 'likes', 'suggestions', 'boost', 'streak', 'games', 'news') then
    raise exception 'UNKNOWN_NOTIFICATION_KEY' using errcode = '22023';
  end if;

  -- (the trigger above refuses anything that would leave fewer than two on)
  if p_key = 'suggestions' then
    update public.profiles set smart_suggestions_enabled = p_on where id = v_uid;
  else
    update public.profiles
       set notification_prefs = coalesce(notification_prefs, '{}'::jsonb) || jsonb_build_object(p_key, p_on)
     where id = v_uid;
  end if;

  return public.get_my_notification_prefs();
end;
$function$;

revoke all on function public.get_my_notification_prefs() from public, anon;
revoke all on function public.set_my_notification_pref(text, boolean) from public, anon;
grant execute on function public.get_my_notification_prefs() to authenticated;
grant execute on function public.set_my_notification_pref(text, boolean) to authenticated;
revoke all on function public.notification_group_enabled(uuid, text) from public, anon, authenticated;
grant execute on function public.notification_group_enabled(uuid, text) to service_role;

-- 6. The gate: push_eligibility = the live body, plus one block (marked) right after the "notifications off" check. -----------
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
  -- NOTIFICATION PREFERENCES: the member switched this kind of notification off (Profile > Account > Notifications).
  -- Account essentials belong to no group and are never refused here.
  if not public.notification_group_enabled(p_user_id, public.notification_group_for(p_category, p_kind)) then
    return query select false, 'user_opted_out'::text, v_tier, v_hour; return; end if;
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

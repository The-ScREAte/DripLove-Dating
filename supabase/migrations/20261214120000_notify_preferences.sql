-- NOTIFICATIONS PLAN, part 3 of 8: PREFERENCES (Offers and news opt-in, discreet mode, previews).
--
-- README
--  * get_my_notification_prefs() / set_my_notification_pref(p_key, p_on) keep their names, parameter names and every old key.
--    ONLY ADDED: keys 'offers' (bool, default FALSE), 'offers_consent_at' (timestamp or null), 'discreet' (bool, default false),
--    'previews' (bool, default true).
--  * Apple 4.5.4: Premium offers and broadcast pushes go ONLY to members who switched 'offers' on. The existing 'news' key
--    (default ON) does NOT count as consent. 'offers' is stored in member_notify_settings (not in profiles.notification_prefs) so
--    the min-two trigger neither counts it nor can refuse it. Every change is recorded in notify_consent_log (who, what, when).
--  * discreet = every push reads "DripLove / You have a new notification." (applied by the gatekeeper, part 4).
--  * Kind names the app can rely on in the notifications table: Premium offers kind 'premium_offer' category 'offer';
--    broadcasts kind 'broadcast' category 'broadcast'.
--
-- ROLLBACK: re-create both functions from 20261211130000_notification_preferences.sql; drop table notify_consent_log.

create table if not exists public.notify_consent_log (
  id        bigint generated always as identity primary key,
  user_id   uuid not null,
  setting   text not null,
  value     boolean not null,
  at        timestamptz not null default now()
);
create index if not exists notify_consent_log_user_idx on public.notify_consent_log (user_id, at desc);
alter table public.notify_consent_log enable row level security;
revoke all on public.notify_consent_log from public, anon, authenticated;

create or replace function public.get_my_notification_prefs()
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select jsonb_build_object(
    'messages',    coalesce((p.notification_prefs ->> 'messages')::boolean, true),
    'matches',     coalesce((p.notification_prefs ->> 'matches')::boolean, true),
    'likes',       coalesce((p.notification_prefs ->> 'likes')::boolean, true),
    'suggestions', coalesce(p.smart_suggestions_enabled, true),
    'boost',       coalesce((p.notification_prefs ->> 'boost')::boolean, true),
    'streak',      coalesce((p.notification_prefs ->> 'streak')::boolean, true),
    'games',       coalesce((p.notification_prefs ->> 'games')::boolean, true),
    'news',        coalesce((p.notification_prefs ->> 'news')::boolean, true),
    'min_enabled', 2,
    -- added by the notifications plan
    'offers',            coalesce(s.offers, false),
    'offers_consent_at', case when coalesce(s.offers, false) then s.offers_consent_at end,
    'discreet',          coalesce(s.discreet, false),
    'previews',          coalesce(s.previews, true)
  )
  from public.profiles p
  left join public.member_notify_settings s on s.user_id = p.id
  where p.id = auth.uid();
$function$;

create or replace function public.set_my_notification_pref(p_key text, p_on boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'NOT_AUTHENTICATED' using errcode = '28000';
  end if;
  if p_on is null or p_key is null
     or p_key not in ('messages', 'matches', 'likes', 'suggestions', 'boost', 'streak', 'games', 'news', 'offers', 'discreet', 'previews') then
    raise exception 'UNKNOWN_NOTIFICATION_KEY' using errcode = '22023';
  end if;

  if p_key in ('offers', 'discreet', 'previews') then
    -- not part of the "at least two on" groups: kept beside them
    insert into public.member_notify_settings as s (user_id) values (v_uid) on conflict (user_id) do nothing;
    update public.member_notify_settings s set
      offers = case when p_key = 'offers' then p_on else s.offers end,
      offers_consent_at = case when p_key = 'offers' then (case when p_on then now() end) else s.offers_consent_at end,
      discreet = case when p_key = 'discreet' then p_on else s.discreet end,
      previews = case when p_key = 'previews' then p_on else s.previews end,
      updated_at = now()
    where s.user_id = v_uid;
    insert into public.notify_consent_log (user_id, setting, value) values (v_uid, p_key, p_on);
  -- (the trigger refuses anything that would leave fewer than two groups on)
  elsif p_key = 'suggestions' then
    update public.profiles set smart_suggestions_enabled = p_on where id = v_uid;
  else
    update public.profiles
       set notification_prefs = coalesce(notification_prefs, '{}'::jsonb) || jsonb_build_object(p_key, p_on)
     where id = v_uid;
  end if;

  return public.get_my_notification_prefs();
end;
$function$;

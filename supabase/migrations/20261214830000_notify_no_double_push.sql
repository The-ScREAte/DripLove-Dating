-- Old-rules members: never two marketing pushes (broadcast / recommendation / Liked Me reminder / re-engagement) within 10 minutes. Idempotent.
-- Live members are answered by the gatekeeper (2 h/90 min spacing) and are unaffected.
-- ROLLBACK: re-apply push_eligibility from 20261214110000_notify_gatekeeper.sql.

create or replace function public.push_eligibility(p_user_id uuid, p_category text, p_kind text, p_dedupe_key text DEFAULT NULL::text)
 RETURNS TABLE(allowed boolean, reason text, tier text, local_hour integer)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_status text; v_permission text; v_tz text; v_country text; v_last timestamptz; v_tier text; v_hour integer;
  v_cat text := lower(coalesce(nullif(p_category, ''), 'engagement'));
  v_gate text;
  g jsonb;
begin
  -- NOTIFICATIONS PLAN: a member the plan is live for is answered by the gatekeeper.
  if public.notify_enabled(p_user_id, 'gate') then
    g := public.notify_gate_eval(p_user_id, p_category, p_kind, p_dedupe_key);
    return query select (g ->> 'decision') in ('send', 'silent'), g ->> 'reason', g ->> 'tier',
                        nullif(g ->> 'local_hour', '')::integer;
    return;
  end if;

  -- ---- everything below is the previous body, unchanged ----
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

  -- NO DOUBLE PUSH: a recommendation, Liked Me reminder or re-engagement push never lands within 10 minutes of another marketing push
  -- (a broadcast, a recommendation, a reminder) that was just sent, or of a broadcast that is about to go out. Likes, matches, messages and
  -- account pushes are unaffected. The sender tries again at its next run.
  if v_cat in ('recommendation', 'like_reminder', 'engagement') then
    if exists (select 1 from public.push_delivery_log l
               where l.user_id = p_user_id and l.decision = 'sent'
                 and l.category in ('broadcast', 'recommendation', 'like_reminder', 'engagement')
                 and l.created_at > now() - interval '10 minutes')
       or exists (select 1 from public.broadcast_recipients r
                  where r.user_id = p_user_id and r.status in ('pending', 'processing')
                    and r.next_attempt_at between now() - interval '5 minutes' and now() + interval '10 minutes') then
      return query select false, 'too_close_to_another_push'::text, v_tier, v_hour; return;
    end if;
  end if;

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
revoke all on function public.push_eligibility(uuid, text, text, text) from public, anon, authenticated;

-- INVITE A FRIEND: fixes (2026-12-27)
--
-- 1. Its own switch. Invites were tied to the notifications plan's rollout (mode 'test'), so real members never saw the
--    invite at all. deck_config 'invite' {mode: off | test | live} now decides; 'test' keeps today's behaviour (test
--    accounts only) until the app update with the invite-code box is live. No row = follow the notifications plan as before.
-- 2. The friend's side in get_my_invite: can they still enter a code (new account, none used yet), and - once they joined
--    with one - whose invite, and what is left before both get the Boost (complete profile, face verification).
-- 3. admin_invite_overview(): the numbers and the latest invites for the admin page, so you can see who invited whom.
-- Rules unchanged: 1 free Boost each when the friend has a complete profile and a verified face; 5 rewards a month per
-- inviter; same phone as the inviter (or a phone already rewarded) does not count; rewards are taken back if the friend
-- is banned or deleted within 7 days.

insert into public.deck_config (key, value) values ('invite', '{"mode": "test"}'::jsonb)
on conflict (key) do nothing;

create or replace function public.invite_enabled(p_user uuid)
returns boolean language sql stable security definer set search_path to '' as $$
  select case coalesce((select c.value ->> 'mode' from public.deck_config c where c.key = 'invite'), 'plan')
    when 'live' then p_user is not null
    when 'test' then public.is_test_member(p_user)
    when 'off'  then false
    else public.notify_enabled(p_user, 'invite') end;
$$;
revoke all on function public.invite_enabled(uuid) from public, anon, authenticated;

-- What is left before a friend's invite pays out (empty = nothing; the 10-minute job then rewards it).
create or replace function public.invite_missing_steps(p_user uuid)
returns text[] language sql stable security definer set search_path to '' as $$
  select array_remove(array[
    case when not public.notify_profile_complete(p_user) then 'complete_profile' end,
    case when not coalesce((select p.is_verified from public.profiles p where p.id = p_user), false) then 'verify_face' end
  ], null);
$$;
revoke all on function public.invite_missing_steps(uuid) from public, anon, authenticated;

create or replace function public.get_my_invite()
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_uid uuid := auth.uid();
  v_max integer := public.notify_cfg('invite_max_month', 5)::int;
  v_days integer := public.notify_cfg('invite_redeem_days', 14)::int;
  v_month integer;
  v_code text;
  v_created timestamptz;
  v_mine record;
  v_friend jsonb;
begin
  if v_uid is null then return jsonb_build_object('enabled', false, 'code', null); end if;
  if not public.invite_enabled(v_uid) then
    return jsonb_build_object('enabled', false, 'code', null, 'link', null, 'rewards_this_month', 0, 'rewards_left', 0,
                              'shared_count', 0, 'joined_count', 0, 'verified_count', 0);
  end if;
  v_code := public.invite_code_for(v_uid);   -- created on first use
  select count(*)::int into v_month from public.streak_rewards r
   where r.user_id = v_uid and r.milestone = 100 and r.granted_at >= date_trunc('month', now() at time zone 'utc') at time zone 'utc';

  -- this member as the FRIEND who was invited
  select p.created_at into v_created from public.profiles p where p.id = v_uid;
  select i.status, i.redeemed_at, i.rewarded_at, public.push_name(p.first_name) as inviter_name
    into v_mine
    from public.invites i left join public.profiles p on p.id = i.inviter_id
   where i.invitee_ref = v_uid;
  v_friend := jsonb_build_object(
    'can_enter_code', v_mine.status is null and v_created is not null and v_created > now() - make_interval(days => v_days),
    'code_days_left', case when v_created is null then 0
                           else greatest(0, v_days - floor(extract(epoch from (now() - v_created)) / 86400)::int) end,
    'status', v_mine.status,
    'inviter_name', v_mine.inviter_name,
    'missing', case when v_mine.status = 'redeemed' then to_jsonb(public.invite_missing_steps(v_uid)) else '[]'::jsonb end);

  return jsonb_build_object(
    'enabled', true,
    'code', v_code,
    'link', 'https://www.driplove.love/invite/' || v_code,
    'rewards_this_month', v_month,
    'rewards_left', greatest(0, v_max - v_month),
    'shared_count', (select count(*) from public.invite_shares s where s.user_id = v_uid),
    'joined_count', (select count(*) from public.invites i where i.inviter_id = v_uid),
    'verified_count', (select count(*) from public.invites i where i.inviter_id = v_uid and i.qualified_at is not null),
    'friend', v_friend);
end;
$function$;

create or replace function public.redeem_invite(p_code text)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_uid uuid := auth.uid();
  v_code text := upper(btrim(coalesce(p_code, '')));
  v_inviter uuid;
  v_me record;
  v_existing record;
  v_id uuid;
begin
  if v_uid is null then return jsonb_build_object('ok', false, 'reason', 'not_signed_in'); end if;
  if v_code !~ '^[A-Z0-9]{6,12}$' then return jsonb_build_object('ok', false, 'reason', 'invalid_code'); end if;

  select i.id, i.code into v_existing from public.invites i where i.invitee_ref = v_uid;
  if v_existing.id is not null then
    -- the same call again (the app retries after launch): still ok; a different code does not replace the first one
    return jsonb_build_object('ok', v_existing.code = v_code, 'reason', case when v_existing.code = v_code then 'already_redeemed' else 'already_used_other_code' end);
  end if;

  select c.user_id into v_inviter from public.invite_codes c where c.code = v_code;
  if v_inviter is null then return jsonb_build_object('ok', false, 'reason', 'invalid_code'); end if;
  if v_inviter = v_uid then return jsonb_build_object('ok', false, 'reason', 'self_invite'); end if;
  if not public.invite_enabled(v_inviter) then return jsonb_build_object('ok', false, 'reason', 'not_available'); end if;

  select p.created_at, p.account_status into v_me from public.profiles p where p.id = v_uid;
  if not found then return jsonb_build_object('ok', false, 'reason', 'no_profile'); end if;
  if v_me.created_at < now() - make_interval(days => public.notify_cfg('invite_redeem_days', 14)::int) then
    return jsonb_build_object('ok', false, 'reason', 'too_late');
  end if;
  if not exists (select 1 from public.profiles p where p.id = v_inviter and coalesce(p.account_status, 'active') = 'active') then
    return jsonb_build_object('ok', false, 'reason', 'inviter_unavailable');
  end if;

  insert into public.invites (inviter_id, invitee_id, invitee_ref, code) values (v_inviter, v_uid, v_uid, v_code)
  on conflict (invitee_ref) do nothing returning id into v_id;
  if v_id is null then return jsonb_build_object('ok', true, 'reason', 'already_redeemed'); end if;
  perform public.invite_process(v_id);   -- a friend who is already complete and verified is rewarded straight away
  return jsonb_build_object('ok', true, 'reason', 'redeemed',
    'inviter_name', (select public.push_name(p.first_name) from public.profiles p where p.id = v_inviter),
    'rewarded', exists (select 1 from public.invites i where i.id = v_id and i.rewarded_at is not null),
    'missing', to_jsonb(public.invite_missing_steps(v_uid)));
exception when others then
  return jsonb_build_object('ok', false, 'reason', 'error');
end;
$function$;

create or replace function public.record_invite_share()
 returns void
 language plpgsql
 security definer
 set search_path to ''
as $function$
begin
  if auth.uid() is null or not public.invite_enabled(auth.uid()) then return; end if;
  -- one row per share; a burst of taps within a minute counts once
  if exists (select 1 from public.invite_shares s where s.user_id = auth.uid() and s.shared_at > now() - interval '1 minute') then return; end if;
  insert into public.invite_shares (user_id) values (auth.uid());
end;
$function$;

-- Admin: the numbers plus the latest invites (who invited whom, where each one stands). Never chat content.
create or replace function public.admin_invite_overview(p_days integer default 90)
returns jsonb language plpgsql stable security definer set search_path to '' as $$
begin
  if not exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin is true) then
    raise exception 'Unauthorized: Admin access required' using errcode = '42501';
  end if;
  return public.invite_stats(greatest(1, least(coalesce(p_days, 90), 3650))) || jsonb_build_object(
    'mode', coalesce((select c.value ->> 'mode' from public.deck_config c where c.key = 'invite'), 'plan'),
    'codes_created', (select count(*) from public.invite_codes),
    'waiting', (select count(*) from public.invites where status = 'redeemed'),
    'blocked', (select count(*) from public.invites where status = 'blocked'),
    'recent', coalesce((select jsonb_agg(x order by x ->> 'redeemed_at' desc) from (
        select jsonb_build_object(
          'id', i.id,
          'inviter', coalesce(public.push_name(a.first_name), 'Member'), 'inviter_email', a.email,
          'friend', coalesce(public.push_name(b.first_name), 'Member'), 'friend_email', b.email,
          'status', i.status, 'reason', i.status_reason,
          'missing', case when i.status = 'redeemed' and i.invitee_id is not null then to_jsonb(public.invite_missing_steps(i.invitee_id)) else '[]'::jsonb end,
          'redeemed_at', i.redeemed_at, 'rewarded_at', i.rewarded_at) as x
        from public.invites i
        left join public.profiles a on a.id = i.inviter_id
        left join public.profiles b on b.id = i.invitee_id
        order by i.redeemed_at desc nulls last
        limit 50) s), '[]'::jsonb),
    'top_inviters', coalesce((select jsonb_agg(t) from (
        select jsonb_build_object('name', coalesce(public.push_name(p.first_name), 'Member'), 'email', p.email,
                                  'joined', count(*), 'rewarded', count(*) filter (where i.rewarded_at is not null)) as t
        from public.invites i join public.profiles p on p.id = i.inviter_id
        group by p.id, p.first_name, p.email
        order by count(*) desc limit 10) s), '[]'::jsonb));
end;
$$;

create or replace function public.admin_set_invite_mode(p_mode text)
returns jsonb language plpgsql security definer set search_path to '' as $$
begin
  if not exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin is true) then
    raise exception 'Unauthorized: Admin access required' using errcode = '42501';
  end if;
  if coalesce(p_mode, '') not in ('off', 'test', 'live') then
    raise exception 'mode must be off, test or live' using errcode = '22023';
  end if;
  insert into public.deck_config (key, value, updated_at) values ('invite', jsonb_build_object('mode', p_mode), now())
  on conflict (key) do update set value = public.deck_config.value || jsonb_build_object('mode', p_mode), updated_at = now();
  return jsonb_build_object('mode', p_mode);
end;
$$;

revoke all on function public.admin_invite_overview(integer), public.admin_set_invite_mode(text) from public, anon;
grant execute on function public.admin_invite_overview(integer), public.admin_set_invite_mode(text) to authenticated;
revoke all on function public.get_my_invite(), public.redeem_invite(text), public.record_invite_share() from public, anon;
grant execute on function public.get_my_invite(), public.redeem_invite(text), public.record_invite_share() to authenticated;

-- NOTIFICATIONS PLAN, part 7 of 8: INVITE A FRIEND (server side).
--
-- README
--  * Every member has ONE personal code (8 characters, no look-alike letters) and the link https://www.driplove.love/invite/<CODE>
--    (the app also opens driplove://invite/<CODE>). The app calls redeem_invite(code) a few seconds after sign-in; it is
--    idempotent and never raises: it answers {ok, reason}.
--  * The reward is 1 free Boost for BOTH people, once the friend has completed a profile AND verified. It is a CREDIT in the
--    existing streak_rewards ledger (milestone 100 = invite), spent by the existing Boost button through consume_streak_credit as a
--    normal 'reward' boost. The rows are written already "announced" so the streak celebration card never shows them.
--  * DISCREPANCY with the spec ("verifies their phone number"): the app has no phone verification and no phone number. The only
--    verification is the FACE check (profiles.is_verified, set from face_descriptor by the face-verify function). "Verifies" is
--    therefore mapped to is_verified, and "completes a profile" to notify_profile_complete() (name, birthday, bio, a photo, 3
--    interests). "A phone number or device redeems once" is mapped to the only device identifier the app stores: the push token
--    (invite_devices keeps a hash; a token already used for an earlier reward, or shared with the inviter, blocks the reward).
--  * Limits: at most 5 rewards a month per member (calendar month, UTC; counted from the ledger, so it covers both roles); no self
--    invites; a friend can redeem once; a redemption is accepted only within 14 days of the friend's signup. If the friend's account is
--    banned/blocked/on hold or deleted within 7 days of the reward, the reward is removed from BOTH (an already spent Boost cannot be
--    taken back: the invite is marked revoked and nothing more is granted).
--  * The "you earned a free Boost" push goes through the gatekeeper (type invite_reward).
--  * Stats: invite_stats() (links shared, installs, verified friends, rewards, 30-day retention of friends).
--  * Rollout: get_my_invite/redeem_invite answer only for inviters the 'invite' layer is live for (otherwise {code: null, enabled: false}).
--
-- ROLLBACK: select cron.unschedule('invite-process'); drop functions get_my_invite, redeem_invite, record_invite_share, invite_process,
--   invite_code_for, invite_stats; drop tables invite_devices, invite_shares, invites, invite_codes; delete from streak_rewards where milestone = 100;
--   alter table streak_rewards drop column invite_id; drop index streak_rewards_invite_once_idx; restore check (milestone in (3,7,30)).

update public.deck_config
   set value = value || jsonb_build_object('invite_max_month', 5, 'invite_redeem_days', 14, 'invite_clawback_days', 7)
 where key = 'notify';

-- 1) The ledger learns about invite rewards (ADDITIVE: nothing existing is dropped or replaced) --------------------------------------------
alter table public.streak_rewards add column if not exists invite_id uuid;
-- The milestone check keeps accepting exactly what it accepted (3, 7, 30) for every streak row; milestone 100 is allowed ONLY together with an invite_id.
alter table public.streak_rewards drop constraint if exists streak_rewards_milestone_check;
alter table public.streak_rewards add constraint streak_rewards_milestone_check
  check (milestone = any (array[3, 7, 30]) or (milestone = 100 and invite_id is not null));
-- streak_rewards_once_per_run (user_id, milestone, streak_start) and grant_streak_reward are NOT touched. Invite rows get their own unique index.
create unique index if not exists streak_rewards_invite_once_idx on public.streak_rewards (invite_id, user_id) where invite_id is not null;

-- 2) Tables ---------------------------------------------------------------------------------------------------------------------
create table if not exists public.invite_codes (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  code    text not null unique,
  created_at timestamptz not null default now()
);
create table if not exists public.invites (
  id               uuid primary key default gen_random_uuid(),
  inviter_id       uuid not null references public.profiles(id) on delete cascade,
  invitee_id       uuid references public.profiles(id) on delete set null,   -- NULL after the friend deleted the account
  invitee_ref      uuid not null,                                            -- the friend's id even after deletion (one redemption each)
  code             text not null,
  redeemed_at      timestamptz not null default now(),
  qualified_at     timestamptz,
  rewarded_at      timestamptz,
  inviter_credit   uuid,                                                     -- streak_rewards.id
  invitee_credit   uuid,
  status           text not null default 'redeemed' check (status in ('redeemed', 'rewarded', 'rewarded_invitee_only', 'blocked', 'revoked')),
  status_reason    text,
  unique (invitee_ref)
);
create index if not exists invites_inviter_idx on public.invites (inviter_id, redeemed_at desc);
create index if not exists invites_open_idx on public.invites (redeemed_at) where status = 'redeemed';
create table if not exists public.invite_shares (
  id bigint generated always as identity primary key,
  user_id uuid not null references public.profiles(id) on delete cascade,
  shared_at timestamptz not null default now()
);
create index if not exists invite_shares_user_idx on public.invite_shares (user_id);
create table if not exists public.invite_devices (
  token_hash text primary key,                 -- md5 of a push token that has already earned a reward
  invite_id  uuid not null references public.invites(id) on delete cascade
);
alter table public.invite_codes enable row level security;
alter table public.invites enable row level security;
alter table public.invite_shares enable row level security;
alter table public.invite_devices enable row level security;
revoke all on public.invite_codes, public.invites, public.invite_shares, public.invite_devices from public, anon, authenticated;

-- 3) Codes ------------------------------------------------------------------------------------------------------------------------
create or replace function public.invite_code_for(p_user uuid)
returns text language plpgsql security definer set search_path = '' as
$$
declare
  v_code text;
  v_alphabet constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';   -- no 0 O 1 I
  i integer;
begin
  select c.code into v_code from public.invite_codes c where c.user_id = p_user;
  if v_code is not null then return v_code; end if;
  for attempt in 1..20 loop
    v_code := '';
    for i in 1..8 loop
      v_code := v_code || substr(v_alphabet, 1 + floor(random() * length(v_alphabet))::int, 1);
    end loop;
    begin
      insert into public.invite_codes (user_id, code) values (p_user, v_code);
      return v_code;
    exception when unique_violation then
      select c.code into v_code from public.invite_codes c where c.user_id = p_user;
      if v_code is not null then return v_code; end if;   -- someone else created this member's code meanwhile
    end;
  end loop;
  raise exception 'could not allocate an invite code';
end;
$$;
revoke all on function public.invite_code_for(uuid) from public, anon, authenticated;

-- Rewards a member can still earn this calendar month (5 in total, as inviter or friend).
create or replace function public.invite_rewards_left(p_user uuid)
returns integer language sql stable security definer set search_path = '' as
$$
  select greatest(0, public.notify_cfg('invite_max_month', 5)::int - (
    select count(*)::int from public.streak_rewards r
    where r.user_id = p_user and r.milestone = 100 and r.granted_at >= date_trunc('month', now() at time zone 'utc') at time zone 'utc'));
$$;
revoke all on function public.invite_rewards_left(uuid) from public, anon, authenticated;

-- 4) What the app reads -----------------------------------------------------------------------------------------------------------
create or replace function public.get_my_invite()
returns jsonb language plpgsql volatile security definer set search_path = '' as
$$
declare
  v_uid uuid := auth.uid();
  v_max integer := public.notify_cfg('invite_max_month', 5)::int;
  v_month integer;
  v_code text;
begin
  if v_uid is null then return jsonb_build_object('enabled', false, 'code', null); end if;
  if not public.notify_enabled(v_uid, 'invite') then
    return jsonb_build_object('enabled', false, 'code', null, 'link', null, 'rewards_this_month', 0, 'rewards_left', 0,
                              'shared_count', 0, 'joined_count', 0, 'verified_count', 0);
  end if;
  v_code := public.invite_code_for(v_uid);   -- created on first use
  select count(*)::int into v_month from public.streak_rewards r
   where r.user_id = v_uid and r.milestone = 100 and r.granted_at >= date_trunc('month', now() at time zone 'utc') at time zone 'utc';
  return jsonb_build_object(
    'enabled', true,
    'code', v_code,
    'link', 'https://www.driplove.love/invite/' || v_code,
    'rewards_this_month', v_month,
    'rewards_left', greatest(0, v_max - v_month),
    'shared_count', (select count(*) from public.invite_shares s where s.user_id = v_uid),
    'joined_count', (select count(*) from public.invites i where i.inviter_id = v_uid),
    'verified_count', (select count(*) from public.invites i where i.inviter_id = v_uid and i.qualified_at is not null));
end;
$$;
revoke all on function public.get_my_invite() from public, anon;
grant execute on function public.get_my_invite() to authenticated;

-- The app tells us when the member shared the link (share sheet opened) - the "links shared" counter.
create or replace function public.record_invite_share()
returns void language plpgsql security definer set search_path = '' as
$$
begin
  if auth.uid() is null or not public.notify_enabled(auth.uid(), 'invite') then return; end if;
  insert into public.invite_shares (user_id) values (auth.uid());
end;
$$;
revoke all on function public.record_invite_share() from public, anon;
grant execute on function public.record_invite_share() to authenticated;

-- 5) Redeeming: safe to call repeatedly, never raises ------------------------------------------------------------------------------
create or replace function public.redeem_invite(p_code text)
returns jsonb language plpgsql volatile security definer set search_path = '' as
$$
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
  if not public.notify_enabled(v_inviter, 'invite') then return jsonb_build_object('ok', false, 'reason', 'not_available'); end if;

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
  return jsonb_build_object('ok', true, 'reason', 'redeemed');
exception when others then
  return jsonb_build_object('ok', false, 'reason', 'error');
end;
$$;
revoke all on function public.redeem_invite(text) from public, anon;
grant execute on function public.redeem_invite(text) to authenticated;

-- 6) Qualifying, rewarding and taking back (cron, every 10 minutes; also called for one invite right after redeeming) ----------------------
create or replace function public.invite_grant_credit(p_user uuid, p_invite uuid)
returns uuid language plpgsql security definer set search_path = '' as
$$
declare
  v_id uuid;
  v_max integer := public.notify_cfg('invite_max_month', 5)::int;
  i integer;
begin
  if (select count(*) from public.streak_rewards r
       where r.user_id = p_user and r.milestone = 100
         and r.granted_at >= date_trunc('month', now() at time zone 'utc') at time zone 'utc') >= v_max then
    return null;                                                              -- 5 rewards a month
  end if;
  -- (user_id, milestone, streak_start) is unique for streak rows too: a second invite reward on the same day takes the next free date
  for i in 0..60 loop
    insert into public.streak_rewards (user_id, milestone, streak_start, credits, announced_at, invite_id)
    values (p_user, 100, (now() at time zone 'utc')::date + i, 1, now(), p_invite)   -- announced: the streak card never shows it
    on conflict do nothing
    returning id into v_id;
    exit when v_id is not null or exists (select 1 from public.streak_rewards r where r.invite_id = p_invite and r.user_id = p_user);
  end loop;
  return v_id;
end;
$$;
revoke all on function public.invite_grant_credit(uuid, uuid) from public, anon, authenticated;

create or replace function public.invite_notify(p_user uuid, p_friend_name text, p_role text)
returns void language plpgsql security definer set search_path = '' as
$$
begin
  perform net.http_post(
    url := 'https://tgjsyyihabsovironesw.supabase.co/functions/v1/send-push-notification',
    headers := jsonb_build_object('Content-Type', 'application/json',
      'x-cron-secret', (select value from public.internal_secrets where key = 'worker_cron_secret'),
      'Authorization', 'Bearer ' || (select value from public.internal_secrets where key = 'notification_cron_anon_key')),
    body := jsonb_build_object('title', 'You earned a free Boost 🎉',
      'body', coalesce(nullif(p_friend_name, ''), 'A friend') || case when p_role = 'inviter' then ' joined DripLove. Use it anytime.' else ' invited you. Use it anytime.' end,
      'userId', p_user, 'type', 'system', 'category', 'event', 'kind', 'invite_reward',
      'vars', jsonb_build_object('friend', p_friend_name, 'role', p_role), 'data', jsonb_build_object('action', 'open_boost')));
exception when others then
  raise warning 'invite_notify failed: %', sqlerrm;
end;
$$;
revoke all on function public.invite_notify(uuid, text, text) from public, anon, authenticated;

-- p_invite: one invite (called by redeem_invite); NULL = every open invite and the clawback pass.  Returns how many were rewarded.
create or replace function public.invite_process(p_invite uuid DEFAULT NULL)
returns integer language plpgsql security definer set search_path = '' as
$$
declare
  r record;
  v_rewarded integer := 0;
  v_credit_a uuid; v_credit_b uuid;
  v_tokens text[];
  v_clash boolean;
  v_name_a text; v_name_b text;
begin
  for r in
    select i.*, p.is_verified, coalesce(p.account_status, 'active') as invitee_status
    from public.invites i
    join public.profiles p on p.id = i.invitee_id
    where i.status = 'redeemed' and (p_invite is null or i.id = p_invite)
    order by i.redeemed_at
    limit 500
    for update of i skip locked
  loop
    begin
      continue when r.invitee_status <> 'active';
      continue when not (r.is_verified and public.notify_profile_complete(r.invitee_id));   -- not there yet: wait
      -- fraud: the same device (push token) as the inviter, or one that already earned a reward
      select array_agg(md5(t.token)) into v_tokens from public.push_tokens t where t.user_id = r.invitee_id;
      select exists (select 1 from public.invite_devices d where d.token_hash = any (coalesce(v_tokens, '{}'))) or exists (
               select 1 from public.push_tokens t2 where t2.user_id = r.inviter_id and md5(t2.token) = any (coalesce(v_tokens, '{}')))
        into v_clash;
      if v_clash then
        update public.invites set status = 'blocked', status_reason = 'same_device', qualified_at = coalesce(qualified_at, now()) where id = r.id;
        continue;
      end if;
      v_credit_a := public.invite_grant_credit(r.inviter_id, r.id);
      v_credit_b := public.invite_grant_credit(r.invitee_id, r.id);
      update public.invites set qualified_at = now(), rewarded_at = now(), inviter_credit = v_credit_a, invitee_credit = v_credit_b,
             status = case when v_credit_a is null and v_credit_b is not null then 'rewarded_invitee_only' else 'rewarded' end,
             status_reason = case when v_credit_a is null then 'inviter_monthly_cap' end
       where id = r.id;
      insert into public.invite_devices (token_hash, invite_id) select unnest(coalesce(v_tokens, '{}')), r.id on conflict do nothing;
      select public.push_name(first_name) into v_name_a from public.profiles where id = r.inviter_id;
      select public.push_name(first_name) into v_name_b from public.profiles where id = r.invitee_id;
      if v_credit_a is not null then perform public.invite_notify(r.inviter_id, v_name_b, 'inviter'); end if;
      if v_credit_b is not null then perform public.invite_notify(r.invitee_id, v_name_a, 'invitee'); end if;
      v_rewarded := v_rewarded + 1;
    exception when others then
      raise warning 'invite_process: skipped invite % (%)', r.id, sqlerrm;
    end;
  end loop;

  -- Clawback: the friend's account was banned / blocked / put on hold / deleted within 7 days of the reward -> both rewards removed.
  if p_invite is null then
    for r in
      select i.id, i.inviter_credit, i.invitee_credit
      from public.invites i
      left join public.profiles p on p.id = i.invitee_id
      where i.status in ('rewarded', 'rewarded_invitee_only')
        and i.rewarded_at > now() - make_interval(days => public.notify_cfg('invite_clawback_days', 7)::int)
        and (p.id is null or coalesce(p.account_status, 'active') <> 'active')
      limit 200
    loop
      -- unspent credits disappear; a Boost that was already used stays used
      delete from public.streak_rewards where id in (r.inviter_credit, r.invitee_credit) and used = 0;
      update public.streak_rewards set credits = used where id in (r.inviter_credit, r.invitee_credit) and used > 0 and credits > used;
      update public.invites set status = 'revoked', status_reason = 'friend_banned_or_deleted_within_7_days' where id = r.id;
    end loop;
  end if;
  return v_rewarded;
end;
$$;
revoke all on function public.invite_process(uuid) from public, anon, authenticated;

-- 7) Counters for the owner ---------------------------------------------------------------------------------------------------------------
create or replace function public.invite_stats(p_days integer DEFAULT 90)
returns jsonb language sql stable security definer set search_path = '' as
$$
  select jsonb_build_object(
    'links_shared', (select count(*) from public.invite_shares where shared_at > now() - make_interval(days => p_days)),
    'installs',     (select count(*) from public.invites where redeemed_at > now() - make_interval(days => p_days)),
    'verified_friends', (select count(*) from public.invites where qualified_at > now() - make_interval(days => p_days)),
    'rewards_given', (select count(*) from public.streak_rewards where milestone = 100 and granted_at > now() - make_interval(days => p_days)),
    'revoked', (select count(*) from public.invites where status = 'revoked' and redeemed_at > now() - make_interval(days => p_days)),
    -- of the friends who joined at least 30 days ago: the share still opening the app 30+ days after joining
    'friend_30d_retention', (select round(avg((public.user_last_open_at(i.invitee_ref) > i.redeemed_at + interval '30 days')::int)::numeric, 3)
                              from public.invites i where i.redeemed_at < now() - interval '30 days' and i.invitee_id is not null));
$$;
revoke all on function public.invite_stats(integer) from public, anon, authenticated;
grant execute on function public.invite_stats(integer) to service_role;

do $$
begin
  if exists (select 1 from cron.job where jobname = 'invite-process') then perform cron.unschedule('invite-process'); end if;
  perform cron.schedule('invite-process', '*/10 * * * *', 'select public.invite_process();');
end $$;

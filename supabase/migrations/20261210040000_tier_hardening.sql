-- =====================================================================================
-- TIER HARDENING (from the 2026-12-09 server audit)
--
--  1. A member could PATCH their own user_subscriptions row and set tier='gold' (free Gold) or legacy_unlimited=true
--     (unlimited for life once they subscribe). The entitlement trigger now pins both columns: only the server (service role,
--     admins, SQL editor) can change them; a client insert starts silver / not grandfathered.
--  2. "Everyone" for Gold and the grandfathered members was really the latest 100 likers (paging stopped at 100).
--  3. An older app build was told limit = -1 ("unlimited") for Silver on one counter path.
--  4. A lapsed member kept tier='gold' / legacy_unlimited=true, so a later purchase could come back with old perks.
--  5. The Boost reminder push still said 20 minutes (Silver is 15, Gold 30).
--  6. The unlimited helpers now treat a premium row with no expiry like every other premium check does.
--  7. Swipe/undo JSON says limit -1 for unlimited instead of 1000000, like update_user_usage always did.
-- Exact-text patches of the live bodies; they abort changing nothing if a body is not what was reviewed. Safe to run twice.
-- =====================================================================================

create or replace function pg_temp.patch_hard(p_sig text, p_anchor text, p_replacement text, p_all boolean default false)
returns void
language plpgsql
as $$
declare
  v_def  text;
  v_hits int;
begin
  select pg_get_functiondef(p_sig::regprocedure) into v_def;
  if position(p_replacement in v_def) > 0 then
    return;  -- already applied
  end if;
  v_hits := (length(v_def) - length(replace(v_def, p_anchor, ''))) / length(p_anchor);
  if v_hits < 1 or (not p_all and v_hits <> 1) then
    raise exception 'tier hardening: anchor "%" found % time(s) in % - the live function is not what was reviewed', p_anchor, v_hits, p_sig;
  end if;
  execute replace(v_def, p_anchor, p_replacement);
end;
$$;

-- 1. nobody but the server can change tier / legacy_unlimited
select pg_temp.patch_hard('public.protect_subscription_entitlement()',
  $a$IF TG_OP = 'INSERT' THEN$a$,
  $b$-- tier and legacy_unlimited are written only by the server (purchase functions, admins, this migration): a client row
  -- starts silver / not grandfathered and can never change either
  IF TG_OP = 'INSERT' THEN
    NEW.tier := 'silver';
    NEW.legacy_unlimited := false;
  ELSE
    NEW.tier := OLD.tier;
    NEW.legacy_unlimited := OLD.legacy_unlimited;
  END IF;

  IF TG_OP = 'INSERT' THEN$b$);

-- 6. helpers: a premium row with no expiry counts, like _is_premium_now
create or replace function public.is_gold_member(p_user uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.user_subscriptions s
    where s.user_id = p_user
      and s.tier = 'gold'
      and s.plan_name = 'premium'
      and s.status in ('active', 'cancelled', 'payment_pending')
      and (s.expires_at is null or s.expires_at > now() - interval '30 minutes')
  );
$$;
revoke all on function public.is_gold_member(uuid) from public, anon, authenticated;
grant execute on function public.is_gold_member(uuid) to service_role;

create or replace function public.has_unlimited_swipes(p_user uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select public.is_gold_member(p_user)
      or exists (
           select 1 from public.user_subscriptions s
            where s.user_id = p_user
              and s.legacy_unlimited
              and s.plan_name = 'premium'
              and s.status in ('active', 'cancelled', 'payment_pending')
              and (s.expires_at is null or s.expires_at > now() - interval '30 minutes'));
$$;
revoke all on function public.has_unlimited_swipes(uuid) from public, anon, authenticated;
grant execute on function public.has_unlimited_swipes(uuid) to service_role;

-- 2. "everyone" really is everyone (each page is still at most 100 rows)
create or replace function public.likers_visible_cap(p_user uuid)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select case when public.has_unlimited_swipes(p_user) then 1000000
              when public._is_premium_now(p_user) then 25
              else 1000000 end;
$$;
revoke all on function public.likers_visible_cap(uuid) from public, anon, authenticated;
grant execute on function public.likers_visible_cap(uuid) to service_role;

-- 3. the old-client counter path tells the truth about the limit
select pg_temp.patch_hard('public.update_user_usage(uuid,text,integer)',
  $a$'limit', CASE WHEN public._is_premium_now(user_id_param) THEN -1 ELSE 50 END$a$,
  $b$'limit', CASE WHEN public.has_unlimited_swipes(user_id_param) THEN -1 ELSE public.daily_swipe_cap(user_id_param) END$b$);

-- 7. unlimited is -1 in every response
select pg_temp.patch_hard('public.discover_swipe(text,uuid)', $a$'limit', v_limit$a$, $b$'limit', CASE WHEN v_limit >= 1000000 THEN -1 ELSE v_limit END$b$, true);
select pg_temp.patch_hard('public.undo_pass(uuid)', $a$'limit', v_undo_limit$a$, $b$'limit', CASE WHEN v_undo_limit >= 1000000 THEN -1 ELSE v_undo_limit END$b$, true);

-- 4. a lapsed member goes back to plain silver / not grandfathered
select pg_temp.patch_hard('public.handle_subscription_expiry()', $a$status = 'expired',$a$,
  $b$status = 'expired',
    tier = 'silver',
    legacy_unlimited = false,$b$);
select pg_temp.patch_hard('public.handle_subscription_expiry()', $a$status = 'payment_failed',$a$,
  $b$status = 'payment_failed',
    tier = 'silver',
    legacy_unlimited = false,$b$);

-- 5. boost reminder copy: Silver 15, Gold 30 (and the unused setting says 15 too)
select pg_temp.patch_hard('public.send_boost_nudges(timestamp with time zone,uuid[])',
  $a$case when v_premium then (s->>'premium_minutes')::int else (s->>'free_minutes')::int end$a$,
  $b$case when v_premium then (case when public.is_gold_member(rec.id) then 30 else 15 end) else (s->>'free_minutes')::int end$b$);
select pg_temp.patch_hard('public.boost_settings()', $a$'premium_minutes', 20,$a$, $b$'premium_minutes', 15,$b$);

notify pgrst, 'reload schema';

-- VERIFY: select pg_get_functiondef('public.protect_subscription_entitlement()'::regprocedure) like '%NEW.tier := OLD.tier%';  -- true
--   select count(*) from public.user_subscriptions where tier <> 'silver' or legacy_unlimited;                                -- the 2 grandfathered rows

-- =====================================================================================
-- SILVER IS CAPPED, GOLD IS UNLIMITED  (owner, 2026-12-09: "Silver should not be unlimited, but more than Free; Gold more than Silver")
--
--                              Free      Silver     Gold
--   Swipes a day               50        150        unlimited
--   Undo (passes) a day        2         10         unlimited
--   Hellos a week              10        15         25
--   (Gold also: up to 6 extra countries vs 3, priority placement - earlier migrations)
--
-- ENFORCED on the server, in every place that counts: discover_swipe (DripCheck), likes_enforce_daily_limit (a like from any
-- other path), update_user_usage (older app builds' counter) and undo_pass. The app shows what the server allows.
--
-- GRANDFATHERING: everyone who is Premium TODAY keeps unlimited swipes/undo for as long as that subscription lasts
-- (user_subscriptions.legacy_unlimited = true, set once below, never rewritten by purchases/renewals). They paid for "Premium
-- unlimited"; the new caps apply to everybody who subscribes from now on. To end the grandfathering later:
--     update public.user_subscriptions set legacy_unlimited = false;
--
-- Exact-text patches of the live bodies: abort changing nothing if a body is not what was reviewed; running twice is harmless.
-- Needs 20261210000000_subscription_tiers_gold_priority (is_gold_member, tier).
-- =====================================================================================

alter table public.user_subscriptions add column if not exists legacy_unlimited boolean not null default false;

-- one-time: today's Premium members (active, cancelled-but-not-expired, payment pending) keep unlimited
update public.user_subscriptions
   set legacy_unlimited = true
 where plan_name = 'premium'
   and status in ('active', 'cancelled', 'payment_pending')
   and expires_at > now() - interval '30 minutes'
   and legacy_unlimited = false;

-- unlimited = a Gold member, or a grandfathered one (both are "premium now")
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
              and s.expires_at > now() - interval '30 minutes');
$$;

-- "unlimited" is a very large number so every caller can compare with >=
create or replace function public.daily_swipe_cap(p_user uuid)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select case when public.has_unlimited_swipes(p_user) then 1000000
              when public._is_premium_now(p_user) then 150
              else 50 end;
$$;

create or replace function public.daily_undo_cap(p_user uuid)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select case when public.has_unlimited_swipes(p_user) then 1000000
              when public._is_premium_now(p_user) then 10
              else 2 end;
$$;

revoke all on function public.has_unlimited_swipes(uuid), public.daily_swipe_cap(uuid), public.daily_undo_cap(uuid) from public, anon, authenticated;
grant execute on function public.has_unlimited_swipes(uuid), public.daily_swipe_cap(uuid), public.daily_undo_cap(uuid) to service_role;

create or replace function pg_temp.patch_cap(p_sig text, p_anchor text, p_replacement text)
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
  if v_hits <> 1 then
    raise exception 'silver caps: expected exactly 1 anchor "%" in %, found % - the live function is not what was reviewed', p_anchor, p_sig, v_hits;
  end if;
  execute replace(v_def, p_anchor, p_replacement);
end;
$$;

-- DripCheck swipe
select pg_temp.patch_cap('public.discover_swipe(text,uuid)', $a$v_limit constant integer := 50;$a$, $b$v_limit integer := 50;$b$);
select pg_temp.patch_cap('public.discover_swipe(text,uuid)', $a$v_premium := public._is_premium_now(uid);$a$,
  $b$v_premium := public._is_premium_now(uid);
  v_limit := public.daily_swipe_cap(uid);$b$);
select pg_temp.patch_cap('public.discover_swipe(text,uuid)', $a$IF NOT v_premium AND v_used >= v_limit THEN$a$, $b$IF v_used >= v_limit THEN$b$);

-- a like that did not come through discover_swipe
select pg_temp.patch_cap('public.likes_enforce_daily_limit()', $a$v_limit constant integer := 50;  -- same as discover_swipe / update_user_usage$a$, $b$v_limit integer := 50;$b$);
select pg_temp.patch_cap('public.likes_enforce_daily_limit()', $a$IF public._is_premium_now(v_uid) THEN
    RETURN NEW;
  END IF;$a$, $b$IF public.has_unlimited_swipes(v_uid) THEN
    RETURN NEW;
  END IF;
  v_limit := public.daily_swipe_cap(v_uid);$b$);

-- the counter older app builds call
select pg_temp.patch_cap('public.update_user_usage(uuid,text,integer)', $a$usage_limit := -1; -- Unlimited for premium$a$,
  $b$usage_limit := CASE usage_type
                      WHEN 'swipe' THEN public.daily_swipe_cap(user_id_param)
                      WHEN 'reverse_dislike' THEN public.daily_undo_cap(user_id_param)
                      ELSE -1 END;
    IF usage_limit >= 1000000 THEN usage_limit := -1; END IF; -- unlimited (Gold / grandfathered)$b$);

-- undo
select pg_temp.patch_cap('public.undo_pass(uuid)', $a$v_undo_limit constant integer := 2;$a$, $b$v_undo_limit integer := 2;$b$);
select pg_temp.patch_cap('public.undo_pass(uuid)', $a$v_premium := public._is_premium_now(uid);$a$,
  $b$v_premium := public._is_premium_now(uid);
  v_undo_limit := public.daily_undo_cap(uid);$b$);
select pg_temp.patch_cap('public.undo_pass(uuid)', $a$IF NOT v_premium AND v_undos >= v_undo_limit THEN$a$, $b$IF v_undos >= v_undo_limit THEN$b$);

-- hellos: Silver (every Premium member) 15 a week, Gold 25 (see 20261210010000); Free stays 10
select pg_temp.patch_cap('public.icebreaker_limits()', $a$'premium_weekly', 10,   -- first hellos per window, premium$a$, $b$'premium_weekly', 15,   -- first hellos per window, premium (Silver); Gold gets gold_weekly (25)$b$);

notify pgrst, 'reload schema';

-- VERIFY: select count(*) from pg_proc p where p.pronamespace='public'::regnamespace and p.prokind='f'
--   and p.proname in ('discover_swipe','likes_enforce_daily_limit','update_user_usage','undo_pass')
--   and pg_get_functiondef(p.oid) ~ 'daily_(swipe|undo)_cap';                       -- expect 4
--   select count(*) filter (where legacy_unlimited) as grandfathered, count(*) from public.user_subscriptions;

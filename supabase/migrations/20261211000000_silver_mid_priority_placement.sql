-- =====================================================================================
-- SILVER "MID" PRIORITY PLACEMENT, GOLD "HIGH"  (owner, 2026-12-11: "priority for silver is also mid and gold should be high")
--
-- Until now only Gold had priority placement (weight 1.5x on the DripCheck deck and both Circle overloads, see
-- 20261210000000_subscription_tiers_gold_priority.sql) and Silver had none. The Premium page now says Silver = Mid, Gold = High,
-- so the server really does it:
--
--   Gold   1.5x   (High)   unchanged
--   Silver 1.25x  (Mid)    new: any entitled (active / cancelled-but-not-expired / payment pending) non-Gold subscription,
--                          grandfathered "legacy unlimited" members included
--   Free   1.0x            unchanged
--
-- Nobody is hidden or removed: it only changes how early / how often a member comes up (the same weighting as before).
--
-- HOW: public.placement_weight(user) returns that number (one lookup, internal only - callable by the service role like
-- is_gold_member, never by app users, so nobody can probe who pays). The three live ranking functions drop their hard-coded
-- "case when is_gold_member(...) then 1.5 else 1.0 end" for it. Exact-text patches: they abort changing nothing if a live body is
-- not what was reviewed (exactly one occurrence each); running twice is harmless.
--
-- UNDO: put back, in the three functions, "case when public.is_gold_member(<id>) then 1.5 else 1.0 end" in place of
--   "public.placement_weight(<id>)" (pl.id in the deck, p.id in both Circle overloads), then
--   drop function if exists public.placement_weight(uuid);
-- =====================================================================================

create or replace function public.placement_weight(p_user uuid)
returns numeric
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((
    select case when s.tier = 'gold' then 1.5 else 1.25 end
    from public.user_subscriptions s
    where s.user_id = p_user
      and s.plan_name = 'premium'
      and s.status in ('active', 'cancelled', 'payment_pending')
      and s.expires_at > now() - interval '30 minutes'
    limit 1
  ), 1.0)::numeric;
$$;

revoke all on function public.placement_weight(uuid) from public, anon, authenticated;
grant execute on function public.placement_weight(uuid) to service_role;

create or replace function pg_temp.patch_weight(p_sig text, p_anchor text, p_replacement text)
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
    raise exception 'placement weight: expected exactly 1 anchor in %, found % - the live function is not what was reviewed', p_sig, v_hits;
  end if;
  execute replace(v_def, p_anchor, p_replacement);
end;
$$;

-- DripCheck deck
select pg_temp.patch_weight(
  'public.get_random_discover_profiles(text[],text[],boolean,uuid[],integer,double precision,double precision,double precision,uuid[])',
  $a$case when public.is_gold_member(pl.id) then 1.5 else 1.0 end$a$,
  $b$public.placement_weight(pl.id)$b$
);
select pg_temp.patch_weight(
  'public.get_random_discover_profiles(text[],text[],boolean,uuid[],integer,double precision,double precision,double precision,uuid[])',
  $a$-- Gold members get priority placement (1.5x)$a$,
  $b$-- Priority placement: Gold 1.5x (high), Silver 1.25x (mid), everyone else 1.0x$b$
);

-- Circle (both overloads)
select pg_temp.patch_weight(
  'public.get_circle_category_profiles(text[],text[],text,uuid[],integer,text,text[],boolean,text,boolean,boolean,boolean,boolean,double precision,double precision,double precision)',
  $a$CASE WHEN public.is_gold_member(p.id) THEN 1.5 ELSE 1.0 END$a$,
  $b$public.placement_weight(p.id)$b$
);
select pg_temp.patch_weight(
  'public.get_circle_category_profiles(text[],text[],text,uuid[],integer,text,text[],boolean,text,boolean,boolean,boolean)',
  $a$CASE WHEN public.is_gold_member(p.id) THEN 1.5 ELSE 1.0 END$a$,
  $b$public.placement_weight(p.id)$b$
);

notify pgrst, 'reload schema';

-- VERIFY (after applying)
--   select count(*) from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prokind = 'f'
--     and p.proname in ('get_random_discover_profiles','get_circle_category_profiles')
--     and pg_get_functiondef(p.oid) like '%placement_weight%';                    -- expect 3
--   select count(*) from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prokind = 'f'
--     and p.proname in ('get_random_discover_profiles','get_circle_category_profiles')
--     and pg_get_functiondef(p.oid) like '%then 1.5%';                            -- expect 0
--   select has_function_privilege('authenticated','public.placement_weight(uuid)','execute');  -- expect false

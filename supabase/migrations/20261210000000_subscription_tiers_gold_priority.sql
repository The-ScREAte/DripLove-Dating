-- =====================================================================================
-- PREMIUM TIERS: SILVER and GOLD  (owner, 2026-12-09: "I will need Premium Gold and Silver")
--
-- WHAT THIS DOES
--   1. user_subscriptions.tier ('silver' | 'gold'), default 'silver'. Every existing subscriber is Silver, so nothing changes for
--      them. The purchase validators / Apple webhook (edge functions, deployed AFTER this file) write the tier from the store
--      product that was bought: iOS ...monthlysub3 and Android premium_gold are Gold, everything else is Silver.
--      Old app builds and the old functions never send a tier: they keep working (the column has a default).
--   1b. payment_config.gold_price: the Gold price on the web (empty = Gold is not offered there).
--   2. public.is_gold_member(user): an entitled (active / cancelled-but-not-expired / payment pending) Gold subscription.
--      Internal only (not callable by app users, so nobody can probe who is Gold).
--   3. Gold perk "priority placement": a Gold member's weight on the DripCheck deck and both Circle overloads is 1.5x
--      (they come up earlier and more often; nobody is hidden or removed, and live boosts keep their own tier).
--      Exact-text patches of the live bodies: abort changing nothing if a body is not what was reviewed; running twice is harmless.
--
-- ORDER: apply this file FIRST, then deploy the edge functions (they write the tier column), then release the app.
-- UNDO: remove the "* case when public.is_gold_member(...) then 1.5 else 1.0 end" line from the three functions (or restore them
--   from 20261209030000_photos_first_and_admin_no_photo_list.sql), then
--     drop function if exists public.is_gold_member(uuid);  alter table public.user_subscriptions drop column if exists tier;
-- =====================================================================================

alter table public.user_subscriptions add column if not exists tier text not null default 'silver';

-- Web (Paystack) Gold price, in default_international_currency (Silver stays default_international_price). NULL = no Gold on the web.
-- Set it from Admin > Payment settings ("Gold price") or: update public.payment_config set gold_price = 16.99;
alter table public.payment_config add column if not exists gold_price numeric;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'user_subscriptions_tier_check' and conrelid = 'public.user_subscriptions'::regclass) then
    alter table public.user_subscriptions add constraint user_subscriptions_tier_check check (tier in ('silver', 'gold'));
  end if;
end $$;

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
      and s.expires_at > now() - interval '30 minutes'
  );
$$;

revoke all on function public.is_gold_member(uuid) from public, anon, authenticated;
grant execute on function public.is_gold_member(uuid) to service_role;

create or replace function pg_temp.patch_gold_weight(p_sig text, p_anchor text, p_replacement text)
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
    raise exception 'gold priority: expected exactly 1 anchor in %, found % - the live function is not what was reviewed', p_sig, v_hits;
  end if;
  execute replace(v_def, p_anchor, p_replacement);
end;
$$;

select pg_temp.patch_gold_weight(
  'public.get_random_discover_profiles(text[],text[],boolean,uuid[],integer,double precision,double precision,double precision,uuid[])',
  $a$-- admin feed boost$a$,
  $b$-- Gold members get priority placement (1.5x)
             * case when public.is_gold_member(pl.id) then 1.5 else 1.0 end
             -- admin feed boost$b$
);

select pg_temp.patch_gold_weight(
  'public.get_circle_category_profiles(text[],text[],text,uuid[],integer,text,text[],boolean,text,boolean,boolean,boolean,boolean,double precision,double precision,double precision)',
  $a$) AS k$a$,
  $b$* CASE WHEN public.is_gold_member(p.id) THEN 1.5 ELSE 1.0 END
           ) AS k$b$
);

select pg_temp.patch_gold_weight(
  'public.get_circle_category_profiles(text[],text[],text,uuid[],integer,text,text[],boolean,text,boolean,boolean,boolean)',
  $a$) DESC
  LIMIT p_limit;$a$,
  $b$* CASE WHEN public.is_gold_member(p.id) THEN 1.5 ELSE 1.0 END
           ) DESC
  LIMIT p_limit;$b$
);

notify pgrst, 'reload schema';

-- VERIFY (after applying)
--   select count(*) from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prokind = 'f'
--     and p.proname in ('get_random_discover_profiles','get_circle_category_profiles')
--     and pg_get_functiondef(p.oid) like '%is_gold_member%';                      -- expect 3
--   select tier, count(*) from public.user_subscriptions group by 1;               -- expect silver = all rows
--   select has_function_privilege('authenticated','public.is_gold_member(uuid)','execute');  -- expect false

-- =====================================================================================
-- GOLD PERKS beyond priority placement (owner, 2026-12-09: "make sure the Gold has more than the Silver does")
--
--   Silver (every Premium member today)        Gold
--   up to 3 extra countries                    up to 6 extra countries
--   10 hellos ("Break the ice") a week         25 hellos a week
--   (+ priority placement, already live)       priority placement
--
-- Both are enforced here on the server; the app only shows what the server allows:
--   1. entitled_country_codes(user)            the countries a member may see: Gold may keep 6 unlocked (was 3 for everyone)
--   2. profile_unlocked_countries_guard()      the profile-save trigger that trims the unlocked list: same 6 for Gold
--   3. send_icebreaker / get_icebreaker_quota  weekly hello allowance: Gold gets icebreaker_limits().gold_weekly (default 25),
--                                              never less than the Premium allowance
-- Exact-text patches of the live bodies: abort changing nothing if a body is not what was reviewed; running twice is harmless.
-- Needs 20261210000000_subscription_tiers_gold_priority (is_gold_member). A member who stops being Gold falls back to
-- 3 countries / 10 hellos the next time the list is evaluated; saved extra countries beyond 3 are trimmed on their next profile save.
-- UNDO: put "limit 3" back in the two country functions and the old v_cap expression in the two icebreaker functions.
-- =====================================================================================

create or replace function pg_temp.patch_gold_perk(p_sig text, p_anchor text, p_replacement text)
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
    raise exception 'gold perks: expected exactly 1 anchor in %, found % - the live function is not what was reviewed', p_sig, v_hits;
  end if;
  execute replace(v_def, p_anchor, p_replacement);
end;
$$;

select pg_temp.patch_gold_perk(
  'public.entitled_country_codes(uuid)',
  $a$limit 3) t$a$,
  $b$limit (case when public.is_gold_member(p_user) then 6 else 3 end)) t$b$
);

select pg_temp.patch_gold_perk(
  'public.profile_unlocked_countries_guard()',
  $a$limit 3) t$a$,
  $b$limit (case when public.is_gold_member(new.id) then 6 else 3 end)) t$b$
);

select pg_temp.patch_gold_perk(
  'public.send_icebreaker(uuid,text)',
  $a$v_cap := case when v_premium then$a$,
  $b$v_cap := case when public.is_gold_member(v_me) then greatest((v_lim->>'premium_weekly')::int, coalesce((v_lim->>'gold_weekly')::int, 25)) when v_premium then$b$
);

select pg_temp.patch_gold_perk(
  'public.get_icebreaker_quota()',
  $a$v_cap := case when v_premium then$a$,
  $b$v_cap := case when public.is_gold_member(v_me) then greatest((v_lim->>'premium_weekly')::int, coalesce((v_lim->>'gold_weekly')::int, 25)) when v_premium then$b$
);

notify pgrst, 'reload schema';

-- VERIFY: select count(*) from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prokind = 'f'
--   and p.proname in ('entitled_country_codes','profile_unlocked_countries_guard','send_icebreaker','get_icebreaker_quota')
--   and pg_get_functiondef(p.oid) like '%is_gold_member%';   -- expect 4

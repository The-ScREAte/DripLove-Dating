-- =====================================================================================
-- FINAL TIER NUMBERS (owner, 2026-12-09)
--
--                                   Free        Silver       Gold
--   Swipes a day                    50          300          unlimited
--   Undo a day                      2           10           unlimited
--   Hellos a week                   5           15           25
--   Who liked you                   hidden      latest 25    everyone
--   Boost                           15 min,     15 min,      30 min,
--                                   once a day  any time     any time
--   Extra countries                 -           3            6
--   Priority placement              -           -            yes
--
-- Builds on 20261210000000 / 010000 / 020000. Exact-text patches that abort changing nothing if a live body is not what
-- was reviewed; running twice is harmless.
-- =====================================================================================

-- Silver swipes: 150 -> 300
create or replace function public.daily_swipe_cap(p_user uuid)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select case when public.has_unlimited_swipes(p_user) then 1000000
              when public._is_premium_now(p_user) then 300
              else 50 end;
$$;
revoke all on function public.daily_swipe_cap(uuid) from public, anon, authenticated;
grant execute on function public.daily_swipe_cap(uuid) to service_role;

-- How many of their likers a member may see: Silver the latest 25, Gold (and grandfathered) everyone (the 100-row page cap)
create or replace function public.likers_visible_cap(p_user uuid)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select case when public.has_unlimited_swipes(p_user) then 100
              when public._is_premium_now(p_user) then 25
              else 100 end;
$$;
revoke all on function public.likers_visible_cap(uuid) from public, anon, authenticated;
grant execute on function public.likers_visible_cap(uuid) to service_role;

create or replace function pg_temp.patch_final(p_sig text, p_anchor text, p_replacement text)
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
    raise exception 'final tier numbers: expected exactly 1 anchor "%" in %, found % - the live function is not what was reviewed', p_anchor, p_sig, v_hits;
  end if;
  execute replace(v_def, p_anchor, p_replacement);
end;
$$;

-- Hellos: Free 5 a week (Silver 15, Gold 25 already)
select pg_temp.patch_final('public.icebreaker_limits()', $a$'weekly',         10,   -- first hellos per window, free users$a$, $b$'weekly',         5,    -- first hellos per window, free users$b$);

-- Who liked you: Silver sees the latest 25
select pg_temp.patch_final('public.get_likers_page(uuid,integer,integer)',
  $a$LIMIT least(greatest(p_limit, 1), 100) OFFSET greatest(p_offset, 0);$a$,
  $b$LIMIT least(greatest(p_limit, 1), 100, greatest(public.likers_visible_cap(p_user_id) - greatest(p_offset, 0), 0)) OFFSET greatest(p_offset, 0);$b$);
select pg_temp.patch_final('public.get_likers_teaser(integer,integer)',
  $a$LIMIT least(greatest(p_limit, 1), 100) OFFSET greatest(p_offset, 0);$a$,
  $b$LIMIT least(greatest(p_limit, 1), 100, greatest(public.likers_visible_cap(auth.uid()) - greatest(p_offset, 0), 0)) OFFSET greatest(p_offset, 0);$b$);

-- Boost length for Premium: Silver 15 minutes, Gold 30 (any time, back to back, as before)
select pg_temp.patch_final('public.activate_boost()',
  $a$v_minutes := (v_settings->>'premium_minutes')::int;$a$,
  $b$v_minutes := case when public.is_gold_member(v_uid) then 30 else 15 end;$b$);
select pg_temp.patch_final('public.get_my_boost()',
  $a$when v_premium then (v_settings->>'premium_minutes')::int$a$,
  $b$when v_premium then case when public.is_gold_member(v_uid) then 30 else 15 end$b$);

notify pgrst, 'reload schema';

-- VERIFY: select (public.icebreaker_limits()->>'weekly')::int;   -- 5
--   select count(*) from pg_proc p where p.pronamespace='public'::regnamespace and p.prokind='f'
--     and p.proname in ('get_likers_page','get_likers_teaser','activate_boost','get_my_boost')
--     and pg_get_functiondef(p.oid) ~ '(likers_visible_cap|is_gold_member)';        -- 4

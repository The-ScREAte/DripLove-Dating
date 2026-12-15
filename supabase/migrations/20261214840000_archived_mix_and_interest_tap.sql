-- 1) About 15% of every deck is archived members, spread through it, so they are really seen (not only when the real pool runs dry).
--    They take best-fit places only (never Boost / Liked you / Explore / Fair share / Drip Pick positions, never the first 3 cards).
--    deck_extra.archived_mix_pct sets the share (default 15, 0 = off). The old last-resort fill after it still tops up a short deck.
--    Archived members already swiped are excluded by deck_eligible, so every one of them comes up in turn.
-- 2) An interest-pick notification tapped by a FREE member opens the person's profile about half the time and the Premium teaser the other half
--    (decided per suggestion, so it never looks forced). Premium members always get the profile.
-- ROLLBACK: re-apply 20261214000100 (deck_build_v2), 20261214500000 (fallback) and the old get_smart_suggestion (20261202200000).

create or replace function public.deck_archived_mix(
  p_uid uuid, p_excluded uuid[], p_lat double precision, p_lon double precision, p_radius double precision, p_limit int, p_cards jsonb)
returns jsonb language plpgsql volatile security definer set search_path = '' as
$$
declare
  ex jsonb := coalesce(public.deck_cfg('deck_extra'), '{}'::jsonb);
  v_pct numeric := coalesce((ex ->> 'archived_mix_pct')::numeric, 15);
  n int := jsonb_array_length(p_cards);
  k int;
  v_new jsonb;
  v_ords int[];
  v_out jsonb;
begin
  if v_pct <= 0 or n < 10 or not coalesce((ex ->> 'archived_fill')::boolean, true) then return p_cards; end if;
  k := floor(n * v_pct / 100.0)::int;
  if k < 1 then return p_cards; end if;
  v_new := public.deck_archived_fill(p_uid, p_excluded, p_lat, p_lon, p_radius, n + k, p_cards);
  k := least(k, jsonb_array_length(v_new));
  if k < 1 then return p_cards; end if;
  -- evenly spaced best-fit cards after the first three
  select coalesce(array_agg(o order by o), '{}') into v_ords from (
    select distinct (select z.ord from (
             select t.ord, row_number() over (order by t.ord) rn from jsonb_array_elements(p_cards) with ordinality t(c, ord)
             where t.c ->> 'slot' = 'best_fit' and (t.c ->> 'position')::int > 3) z
           where z.rn = ceil(g * (select count(*) from jsonb_array_elements(p_cards) t2 where t2.c ->> 'slot' = 'best_fit' and (t2.c ->> 'position')::int > 3)::numeric / (k + 1))::int) as o
    from generate_series(1, k) g) q where o is not null;
  if coalesce(cardinality(v_ords), 0) = 0 then return p_cards; end if;
  select jsonb_agg(case when t.ord = any(v_ords)
                        then (v_new -> (array_position(v_ords, t.ord::int) - 1)) || jsonb_build_object('position', (t.c ->> 'position')::int)
                        else t.c end order by t.ord)
    into v_out from jsonb_array_elements(p_cards) with ordinality t(c, ord);
  return v_out;
end;
$$;
revoke all on function public.deck_archived_mix(uuid,uuid[],double precision,double precision,double precision,integer,jsonb) from public, anon, authenticated;

create or replace function public.deck_build_v2(
  p_uid uuid, p_excluded uuid[], p_lat double precision, p_lon double precision, p_radius double precision,
  p_limit int, p_deck uuid)
returns jsonb language plpgsql volatile security definer set search_path = '' as
$$
declare
  cfg jsonb := public.deck_cfg('deck');
  ex jsonb := coalesce(public.deck_cfg('deck_extra'), '{}'::jsonb);
  v_row public.profiles%rowtype;
  v_pts jsonb;
  l_mult boolean := public.matching_enabled(p_uid, 'multipliers');
  l_floor boolean := public.matching_enabled(p_uid, 'floor');
  l_boost boolean := public.matching_enabled(p_uid, 'boost');
  l_drip boolean := public.matching_enabled(p_uid, 'drip_pick');
  v_lo numeric := coalesce((cfg -> 'multiplier_bounds' ->> 0)::numeric, 0.25);
  v_hi numeric := coalesce((cfg -> 'multiplier_bounds' ->> 1)::numeric, 2.0);
  v_need_low numeric := coalesce((cfg -> 'need' ->> 'low')::numeric, 1.3);
  v_new_h int := coalesce((cfg -> 'explore' ->> 'new_hours')::int, 72);
  v_cap numeric := coalesce((cfg ->> 'like_rate_cap')::numeric, 0.9);
  v_boost_min numeric := coalesce((ex ->> 'boost_min_fit')::numeric, 0.2);
  v_min_photos int := coalesce((ex ->> 'liked_you_min_photos')::int, 2);
  v_nophoto numeric := coalesce((ex ->> 'no_photo_weight')::numeric, 0.35);
  v_fair_top numeric := coalesce((ex ->> 'fair_share_top_share')::numeric, 0.4);
  v_exp_min numeric := coalesce((ex ->> 'explore_fit_min')::numeric, 0.3);
  v_exp_top numeric := coalesce((ex ->> 'explore_band_top')::numeric, 0.7);
  v_ms_at timestamptz;
  v_ms_dry boolean;
  v_dry boolean := false;
  v_premium boolean := public._is_premium_now(p_uid);
  v_drip_id uuid;
  v_drip_partner uuid;
  v_drip_exp timestamptz;
  v_drip_fit real;
  v_pos_boost int[];
  v_pos_liked int[];
  v_pos_explore int[];
  v_pos_fair int[];
  v_slots jsonb;
  v_n_liked int;
  v_home text;
  v_place boolean := coalesce((ex ->> 'placement_in_rank')::boolean, true);
  v_ints text[];
  v_codes text[] := coalesce(public.entitled_country_codes(p_uid), '{}'::text[]);
  v_cards jsonb;
  v_pool int := 0;
  v_images jsonb;
begin
  select * into v_row from public.profiles where id = p_uid;
  if not found then raise exception 'no_profile'; end if;
  v_pts := cfg -> 'fit_points';
  v_ints := coalesce((select array_agg(distinct lower(btrim(i))) from unnest(v_row.interests) i where btrim(i) <> ''), '{}'::text[]);

  -- dry spell: the stored flag, but it ends the moment a newer match exists
  select s.computed_at, s.dry_spell into v_ms_at, v_ms_dry from public.member_stats s where s.member_id = p_uid order by s.stat_date desc limit 1;
  if coalesce(v_ms_dry, false) and not exists (select 1 from public.matches m where (m.user1_id = p_uid or m.user2_id = p_uid) and m.created_at > v_ms_at) then
    v_dry := true;
  end if;
  -- positions and counts come from deck_config 'deck' (slots / positions), the SPEC numbers are the defaults. Dry spell: the base liked-you
  -- positions plus as many of the dry-spell extra positions as the configured liked_you count needs (8 = all four extras; 6..10 allowed).
  v_home := v_codes[1];
  v_slots := cfg -> 'slots' -> (case when v_dry then 'dry_boosters' else 'normal_boosters' end);
  v_n_liked := coalesce((v_slots ->> 'liked_you')::int, case when v_dry then 8 else 4 end);
  v_pos_liked := public.deck_pos_array(cfg -> 'positions' -> 'liked_you', array[6, 16, 30, 40]);
  if v_dry then
    v_pos_liked := (select array_agg(x order by x) from unnest(
        v_pos_liked || (public.deck_pos_array(cfg -> 'positions' -> 'liked_you_dry_extra', array[9, 22, 33, 46]))[1:greatest(0, v_n_liked - cardinality(v_pos_liked))]) x);
  else
    v_pos_liked := v_pos_liked[1:v_n_liked];
  end if;
  v_pos_boost := (public.deck_pos_array(cfg -> 'positions' -> 'boost', array[3, 11, 19, 27, 35, 43]))[1:coalesce((v_slots ->> 'boost')::int, 6)];
  v_pos_explore := (public.deck_pos_array(cfg -> 'positions' -> 'explore', array[24, 48]))[1:coalesce((v_slots ->> 'explore')::int, 2)];
  v_pos_fair := (public.deck_pos_array(cfg -> 'positions' -> 'fair_share', array[8, 13, 18, 25, 32, 37, 44, 49]))[1:coalesce((v_slots ->> 'fair_share')::int, 8)];
  if not l_boost then v_pos_boost := '{}'::int[]; end if;

  -- an open Drip Pick (only while its layer is on)
  if l_drip then
    select dp.id, case when dp.member_a = p_uid then dp.member_b else dp.member_a end, dp.expires_at, dp.mutual_fit
      into v_drip_id, v_drip_partner, v_drip_exp, v_drip_fit
    from public.drip_picks dp
    -- open for THIS viewer = the viewer has not acted on it: untouched, or only the other person liked (same states get_my_drip_pick returns).
    -- Never after passed / matched / expired, or once the viewer liked or passed them (those people are also out through the hard rules).
    where dp.expires_at > now()
      and ((dp.member_a = p_uid or dp.member_b = p_uid) and dp.outcome = 'open'
           or (dp.outcome = 'liked_by_a' and dp.member_b = p_uid)
           or (dp.outcome = 'liked_by_b' and dp.member_a = p_uid))
    order by dp.created_at desc limit 1;
  end if;

  with
  ex_ids as materialized (select distinct x as id from unnest(coalesce(p_excluded, '{}'::uuid[])) x),
  cc as materialized (select c.candidate_id as id, c.base_fit from public.candidate_cache c where c.viewer_id = p_uid),
  lk as materialized (select l.liker_id as id, max(l.created_at) as liked_at from public.likes l where l.liked_id = p_uid group by l.liker_id),
  -- prem_ok = the booster side rule, worked out ONCE per booster here (a home-country booster needs no lookup): a Premium boost reaches the viewer's home country when the booster has it among their
  -- entitled / unlocked countries (entitled_country_codes is the expensive part, so it must not run inside the join below)
  bo as materialized (select distinct on (pb.user_id) pb.user_id as id, pb.kind,
                             (upper(btrim(pp.country_code)) = v_home
                              or (pb.kind = 'premium' and v_home = any (coalesce(public.entitled_country_codes(pb.user_id), '{}'::text[])))) as prem_ok
                      from public.profile_boosts pb join public.profiles pp on pp.id = pb.user_id
                      where l_boost and pb.ends_at > now() and pb.started_at <= now() and pb.user_id <> p_uid
                      order by pb.user_id, pb.ends_at desc),
  -- the fresh pool: brand-new members (above) and members just back after 14+ days away are scored live, so the nightly cache never hides them
  fr as materialized (select s.member_id as id from (select distinct on (st.member_id) st.member_id, st.comeback_until from public.member_stats st
                      where st.stat_date >= (now() at time zone 'UTC')::date - 1 order by st.member_id, st.stat_date desc) s
                      where s.comeback_until > now()),
  nw as materialized (select p.id from public.profiles p
                      where p.created_at > now() - make_interval(hours => v_new_h) and p.account_status = 'active' and p.is_admin = false and p.is_archived = false),
  ids as (select id from cc union select id from lk union select id from bo union select id from nw union select id from fr
          union select v_drip_partner where v_drip_partner is not null),
  el as materialized (
    select e.candidate_id as id, e.distance_km as dist, e.last_active as la
    from public.deck_eligible(p_uid, (select array_agg(i.id) from ids i), p_lat, p_lon, p_radius) e
    where not exists (select 1 from ex_ids x where x.id = e.candidate_id)
  ),
  sc as materialized (
    select e.id, e.dist, e.la, p.created_at, p.is_verified, upper(btrim(p.country_code)) as cc,
           f.base * public.deck_active_factor(e.la, cfg) as mutual_fit,
           st.like_rate, st.views_7d, st.below_floor,
           ph.n as photos,
           case when v_place then public.placement_weight(e.id) else 1.0 end as plc,
           case when l_mult then
                  least(v_hi, greatest(v_lo, coalesce(st.effort_mult, 1.0)::numeric
                        * (case when l_floor and coalesce(st.below_floor, false) then v_need_low else coalesce(st.need_mult, 1.0)::numeric end)
                        * coalesce(st.help_mult, 1.0)::numeric * coalesce(st.overload_mult, 1.0)::numeric))
                else 1.0::numeric end as mult
    from el e
    join public.profiles p on p.id = e.id
    left join cc on cc.id = e.id
    cross join lateral (
      select case when cc.id is not null and cc.base_fit is not null then cc.base_fit::numeric
                  else sqrt(public.deck_like_chance(v_row, p, v_pts)::numeric * public.deck_like_chance(p, v_row, v_pts)::numeric) end as base) f
    left join lateral (select s.effort_mult, s.need_mult, s.help_mult, s.overload_mult, s.views_7d, s.below_floor, s.like_rate
                       from public.member_stats s where s.member_id = e.id order by s.stat_date desc limit 1) st on true
    cross join lateral (select count(*)::int as n from (select 1 from public.user_images ui
                         where ui.user_id = e.id and ui.is_approved = true and ui.image_order <> -1 limit 3) q) ph
  ),
  rk as materialized (
    select s.*, s.mutual_fit * s.mult * case when s.photos > 0 then 1.0 else v_nophoto end as rank,
           s.mutual_fit * s.mult * case when s.photos > 0 then 1.0 else v_nophoto end * s.plc as rank_best,
           cume_dist() over (order by s.mutual_fit desc, s.id) as fit_cd
    from sc s
  ),
  dr as (select r.id from rk r where r.id = v_drip_partner),
  -- Liked you: REAL people who liked the viewer; likers over the like-rate cap rank last, unverified ones over the cap never; verified first.
  lp as (
    select r.id, row_number() over (order by (coalesce(r.like_rate, 0) > v_cap), not coalesce(r.is_verified, false), lk.liked_at desc, r.rank desc, r.id) as rn
    from rk r join lk on lk.id = r.id
    where r.photos >= v_min_photos and not (coalesce(r.like_rate, 0) > v_cap and not coalesce(r.is_verified, false))
      and not exists (select 1 from dr where dr.id = r.id)
  ),
  liked_pick as (select id, rn from lp where rn <= cardinality(v_pos_liked)),
  bp as (
    select r.id, row_number() over (order by r.rank desc, r.id) as rn
    from rk r join bo on bo.id = r.id
    where r.mutual_fit >= v_boost_min and r.photos > 0
      -- booster side (same as get_boosted_profiles_for_me): the viewer's home country is the booster's own, or the booster is a
      -- Premium boost and has the viewer's home country among their entitled / unlocked countries
      and bo.prem_ok
      and not exists (select 1 from dr where dr.id = r.id) and not exists (select 1 from liked_pick x where x.id = r.id)
  ),
  boost_pick as (select id, rn from bp where rn <= cardinality(v_pos_boost)),
  xp as (
    select r.id, row_number() over (order by (r.created_at > now() - make_interval(hours => v_new_h)) desc, r.rank desc, r.id) as rn
    from rk r
    where r.photos > 0
      and (r.created_at > now() - make_interval(hours => v_new_h)
           or (r.mutual_fit >= v_exp_min and r.fit_cd > v_fair_top and r.fit_cd <= v_exp_top))
      and not exists (select 1 from dr where dr.id = r.id)
      and not exists (select 1 from liked_pick x where x.id = r.id) and not exists (select 1 from boost_pick x where x.id = r.id)
  ),
  explore_pick as (select id, rn from xp where rn <= cardinality(v_pos_explore)),
  -- Fair share: a good fit (viewer's top 40%) who was seen least this week; people below the daily floor go to the front of the line
  fp as (
    select r.id, row_number() over (order by (l_floor and coalesce(r.below_floor, false)) desc, coalesce(r.views_7d, 0), r.rank desc, r.id) as rn
    from rk r
    where r.fit_cd <= v_fair_top and r.photos > 0
      and not exists (select 1 from dr where dr.id = r.id)
      and not exists (select 1 from liked_pick x where x.id = r.id) and not exists (select 1 from boost_pick x where x.id = r.id)
      and not exists (select 1 from explore_pick x where x.id = r.id)
  ),
  fair_pick as (select id, rn from fp where rn <= cardinality(v_pos_fair)),
  sp as (
    select x.id, 'liked_you'::text as slot, u.pos from liked_pick x join unnest(v_pos_liked) with ordinality u(pos, ord) on u.ord = x.rn
    union all select x.id, 'boost', u.pos from boost_pick x join unnest(v_pos_boost) with ordinality u(pos, ord) on u.ord = x.rn
    union all select x.id, 'explore', u.pos from explore_pick x join unnest(v_pos_explore) with ordinality u(pos, ord) on u.ord = x.rn
    union all select x.id, 'fair_share', u.pos from fair_pick x join unnest(v_pos_fair) with ordinality u(pos, ord) on u.ord = x.rn
  ),
  -- Best fit = highest Rank first. A Premium member with unlocked countries gets those countries in turn (home, then each unlocked one, best
  -- of each first), the way the old feed alternated them; with one country this is plain Rank order.
  bf0 as (
    select r.id, r.rank_best as rank, r.cc, row_number() over (partition by r.cc order by r.rank_best desc, r.id) as cr
    from rk r
    where not exists (select 1 from dr where dr.id = r.id) and not exists (select 1 from sp where sp.id = r.id)
  ),
  bf as (
    select b.id, row_number() over (order by case when cardinality(v_codes) > 1 then b.cr else 0 end,
                                             case when cardinality(v_codes) > 1 then coalesce(array_position(v_codes, b.cc), 99) else 0 end,
                                             b.rank desc, b.id) as rn
    from bf0 b
  ),
  free_pos as (
    select g.pos, row_number() over (order by g.pos) as rn
    from generate_series(1, p_limit) g(pos)
    where not exists (select 1 from sp where sp.pos = g.pos) and not (g.pos = 1 and exists (select 1 from dr))
  ),
  placed as (
    select dr.id, 'drip_pick'::text as slot, 1 as pos from dr
    union all select sp.id, sp.slot, sp.pos from sp where sp.pos <= p_limit
    union all select bf.id, 'best_fit', fp2.pos from bf join free_pos fp2 on fp2.rn = bf.rn
  ),
  -- when fewer people exist than positions, close the gaps
  fin as (
    select pl.id, pl.slot, row_number() over (order by pl.pos) as position
    from placed pl
  ),
  sizes as (
    select (select count(*) from lp) as n_lp, (select count(*) from bp) as n_bp, (select count(*) from xp) as n_xp,
           (select count(*) from fp) as n_fp, (select count(*) from bf) as n_bf, (select count(*) from rk) as n_rk
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'position', f.position,
           'slot', f.slot,
           'reason', rs.reason, 'reason_key', rs.rkey, 'reason_n', rs.rn_,
           'chance_shown', round(greatest(0.001, least(1.0, case f.slot
               when 'drip_pick' then 1.0
               when 'liked_you' then cardinality(v_pos_liked)::numeric / greatest(1, z.n_lp)
               when 'boost' then cardinality(v_pos_boost)::numeric / greatest(1, z.n_bp)
               when 'explore' then cardinality(v_pos_explore)::numeric / greatest(1, z.n_xp)
               when 'fair_share' then cardinality(v_pos_fair)::numeric / greatest(1, z.n_fp)
               else (p_limit - cardinality(v_pos_liked) - cardinality(v_pos_boost) - cardinality(v_pos_explore) - cardinality(v_pos_fair))::numeric / greatest(1, z.n_bf) end)), 4),
           'rank', round(r.rank, 4), 'placement', round(r.plc, 3), 'mutual_fit', round(r.mutual_fit, 4),
           'distance_km', round(r.dist::numeric, 1),
           'images', coalesce(im.urls, '[]'::jsonb), 'image_meta', coalesce(im.meta, '[]'::jsonb),
           'profile', public.deck_safe_profile(pr)) order by f.position), '[]'::jsonb),
         max(z.n_rk)
    into v_cards, v_pool
  from fin f
  join rk r on r.id = f.id
  join public.profiles pr on pr.id = f.id
  cross join sizes z
  cross join lateral (
    select case when f.slot in ('boost', 'drip_pick') then null                                    -- Boost is never labelled
                when f.slot = 'liked_you' then case when v_premium then 'Likes you' else null end   -- liked-you label follows the Premium rules
                when pr.created_at > now() - make_interval(hours => v_new_h) then 'New here'
                when sh.n >= 2 then sh.n || ' shared interests'
                when r.la > now() - interval '24 hours' then 'Active today' end as reason,
           case when f.slot in ('boost', 'drip_pick') then null
                when f.slot = 'liked_you' then case when v_premium then 'likes_you' else null end
                when pr.created_at > now() - make_interval(hours => v_new_h) then 'new_here'
                when sh.n >= 2 then 'shared_interests'
                when r.la > now() - interval '24 hours' then 'active_today' end as rkey,
           case when f.slot not in ('boost', 'drip_pick', 'liked_you') and sh.n >= 2 then sh.n end as rn_
    from (select count(distinct lower(btrim(i)))::int as n from unnest(pr.interests) i where lower(btrim(i)) = any (v_ints)) sh
  ) rs
  left join lateral (
    select jsonb_agg(q.image_url order by q.image_order) as urls,
           jsonb_agg(jsonb_build_object('url', q.image_url, 'label', q.label, 'caption', q.caption) order by q.image_order) as meta
    from (select ui.image_url, ui.image_order, ui.label, ui.caption from public.user_images ui
          where f.position <= 3 and ui.user_id = f.id and ui.is_approved = true and ui.image_order <> -1
          order by ui.image_order limit 3) q
  ) im on true
  where f.position <= p_limit;

  -- small decks: closing the gaps can bring Boost cards too close together; keep the spacing rule (never drops a person)
  v_cards := public.deck_fix_boost_spacing(v_cards);

  -- last resort: archived members who pass every other hard rule (config deck_extra.archived_fill, default on)
  v_cards := public.deck_archived_mix(p_uid, p_excluded, p_lat, p_lon, p_radius, p_limit, v_cards);
  v_cards := v_cards || public.deck_archived_fill(p_uid, p_excluded, p_lat, p_lon, p_radius, p_limit, v_cards);

  return jsonb_build_object(
    'deck_id', p_deck, 'mode', case when v_dry then 'dry_spell' else 'normal' end, 'fallback', false,
    'exhausted', jsonb_array_length(v_cards) < p_limit, 'pool', coalesce(v_pool, 0), 'cards', v_cards,
    'drip_pick', case when v_drip_id is not null and exists (select 1 from jsonb_array_elements(v_cards) c where c ->> 'slot' = 'drip_pick')
                      then jsonb_build_object('id', v_drip_id, 'expires_at', v_drip_exp) else null end);
end;
$$;

create or replace function public.deck_build_fallback(
  p_uid uuid, p_excluded uuid[], p_lat double precision, p_lon double precision, p_radius double precision, p_limit int, p_deck uuid)
returns jsonb language plpgsql volatile security definer set search_path = '' as
$$
declare
  v_cards jsonb;
  v_partner uuid;
  v_id uuid;
  v_exp timestamptz;
begin
  -- the viewer's open Drip Pick (same "open for this viewer" rule as the deck) goes on card 1 here too
  if public.matching_enabled(p_uid, 'drip_pick') then
    select dp.id, case when dp.member_a = p_uid then dp.member_b else dp.member_a end, dp.expires_at into v_id, v_partner, v_exp
    from public.drip_picks dp
    where dp.expires_at > now()
      and ((dp.member_a = p_uid or dp.member_b = p_uid) and dp.outcome = 'open'
           or (dp.outcome = 'liked_by_a' and dp.member_b = p_uid)
           or (dp.outcome = 'liked_by_b' and dp.member_a = p_uid))
    order by dp.created_at desc limit 1;
  end if;
  select coalesce(jsonb_agg(jsonb_build_object(
           'position', t.position, 'slot', case when t.id = v_partner then 'drip_pick' else 'best_fit' end, 'reason', null, 'reason_key', null, 'reason_n', null, 'chance_shown', 1.0,
           'rank', 0, 'mutual_fit', 0, 'distance_km', round(t.dist::numeric, 1),
           'images', coalesce(im.urls, '[]'::jsonb), 'image_meta', coalesce(im.meta, '[]'::jsonb),
           'profile', public.deck_safe_profile(pr)) order by t.position), '[]'::jsonb)
    into v_cards
  from (
    select e.candidate_id as id, e.distance_km as dist,
           row_number() over (order by (e.candidate_id = v_partner) desc, e.distance_km nulls last, e.last_active desc, e.candidate_id) as position
    from public.deck_eligible(p_uid, null, p_lat, p_lon, p_radius) e
    where not exists (select 1 from unnest(coalesce(p_excluded, '{}'::uuid[])) x where x = e.candidate_id)
    order by (e.candidate_id = v_partner) desc, e.distance_km nulls last, e.last_active desc, e.candidate_id
    limit p_limit
  ) t
  join public.profiles pr on pr.id = t.id
  left join lateral (
    select jsonb_agg(q.image_url order by q.image_order) as urls,
           jsonb_agg(jsonb_build_object('url', q.image_url, 'label', q.label, 'caption', q.caption) order by q.image_order) as meta
    from (select ui.image_url, ui.image_order, ui.label, ui.caption from public.user_images ui
          where t.position <= 3 and ui.user_id = t.id and ui.is_approved = true and ui.image_order <> -1
          order by ui.image_order limit 3) q
  ) im on true;

  v_cards := public.deck_archived_mix(p_uid, p_excluded, p_lat, p_lon, p_radius, p_limit, v_cards);
  v_cards := v_cards || public.deck_archived_fill(p_uid, p_excluded, p_lat, p_lon, p_radius, p_limit, v_cards);
  return jsonb_build_object('deck_id', p_deck, 'mode', 'normal', 'fallback', true, 'exhausted', jsonb_array_length(v_cards) < p_limit,
                            'pool', jsonb_array_length(v_cards), 'cards', v_cards,
                            'drip_pick', case when v_partner is not null and exists (select 1 from jsonb_array_elements(v_cards) c where c ->> 'slot' = 'drip_pick')
                                              then jsonb_build_object('id', v_id, 'expires_at', v_exp) else null end);
end;
$$;

revoke all on function public.deck_build_v2(uuid,uuid[],double precision,double precision,double precision,integer,uuid) from public, anon, authenticated;
revoke all on function public.deck_build_fallback(uuid,uuid[],double precision,double precision,double precision,integer,uuid) from public, anon, authenticated;

create or replace function public.get_smart_suggestion(p_id uuid)
 returns jsonb language plpgsql security definer set search_path to ''
as $function$
declare
  v_uid uuid := auth.uid();
  s public.smart_suggestions;
  c record;
  v_age integer;
begin
  if v_uid is null then
    return jsonb_build_object('ok', false, 'error', 'not_signed_in');
  end if;
  select * into s from public.smart_suggestions where id = p_id and user_id = v_uid;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'not_found');
  end if;
  update public.smart_suggestions set opened_at = coalesce(opened_at, now()) where id = s.id;
  select p.first_name, p.date_of_birth, p.city, p.account_status, p.is_archived into c from public.profiles p where p.id = s.profile_id;
  v_age := case when c.date_of_birth is not null then extract(year from age(c.date_of_birth))::int end;
  if public.user_is_premium_now(v_uid) or mod(abs(hashtext(s.id::text)), 2) = 0 then
    return jsonb_build_object('ok', true, 'locked', false, 'profile_id', s.profile_id,
                              'available', coalesce(c.account_status = 'active' and c.is_archived is not true, false),
                              'reason', s.reason, 'tease', s.tease, 'age', v_age, 'city', c.city);
  end if;
  -- the other half of free members: what they have in common, never who
  return jsonb_build_object('ok', true, 'locked', true, 'reason', s.reason, 'tease', s.tease, 'age', v_age, 'city', c.city);
end;
$function$;

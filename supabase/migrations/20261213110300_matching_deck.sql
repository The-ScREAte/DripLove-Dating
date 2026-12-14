-- Matching & visibility, WP-A1 part 4: the deck builder (get_discover_deck), its fallback, and card-view logging.
-- Idempotent. get_discover_deck / log_card_views are the only functions here the app may call.

-- 1) deck_prepare: make sure the viewer's own stats row and candidate cache are fresh (lazy, only when missing / old / settings changed) ----
-- Returns false only when there is NO usable cache and another builder holds this viewer (then the caller uses the fallback deck): a lazy
-- rebuild never waits for the job. Admin accounts are never in a deck pool, so they get no stats row.
create or replace function public.deck_prepare(p_uid uuid)
returns boolean language plpgsql volatile security definer set search_path = '' as
$$
declare
  ex jsonb := coalesce(public.deck_cfg('deck_extra'), '{}'::jsonb);
  cfg jsonb := public.deck_cfg('deck');
  v public.profiles%rowtype;
  v_at timestamptz;
  v_cc_at timestamptz;
  v_cc_sig text;
  k int;
begin
  select * into v from public.profiles where id = p_uid;
  if not found then return true; end if;

  if not v.is_admin then
    select s.computed_at into v_at from public.member_stats s where s.member_id = p_uid order by s.stat_date desc limit 1;
    if v_at is null or v_at < now() - make_interval(hours => coalesce((ex ->> 'stats_stale_hours')::int, 6)) then
      perform public.refresh_member_stats(p_uid);
    end if;
  end if;

  select m.computed_at, m.sig into v_cc_at, v_cc_sig from public.candidate_cache_meta m where m.viewer_id = p_uid;
  if v_cc_at is null
     or v_cc_sig is distinct from public.deck_settings_sig(v, public.entitled_country_codes(p_uid))
     or v_cc_at < now() - make_interval(hours => coalesce((ex ->> 'cache_stale_hours')::int, 36)) then
    k := public.deck_cache_viewer(p_uid, cfg, null);
    if k < 0 and v_cc_at is null then return false; end if;   -- busy and nothing cached yet
  end if;
  return true;
end;
$$;

-- Archived last-resort fill: archived members who pass every OTHER hard rule (deck_eligible with p_archived = true), appended after the
-- deck's cards as plain best_fit (no reason, never a special slot), flagged is_archived in the profile. Returns the NEW cards only.
-- Order = the old feed's archived tiers (photo + recent, photo + old, no photo recent, no photo old), a stable per-day shuffle inside a tier.
create or replace function public.deck_archived_fill(
  p_uid uuid, p_excluded uuid[], p_lat double precision, p_lon double precision, p_radius double precision, p_limit int, p_cards jsonb)
returns jsonb language plpgsql volatile security definer set search_path = '' as
$$
declare
  ex jsonb := coalesce(public.deck_cfg('deck_extra'), '{}'::jsonb);
  v_placed uuid[] := coalesce((select array_agg((c -> 'profile' ->> 'id')::uuid) from jsonb_array_elements(p_cards) c), '{}'::uuid[]);
  v_n int := jsonb_array_length(p_cards);
  v_more jsonb;
begin
  if v_n >= p_limit or not coalesce((ex ->> 'archived_fill')::boolean, true) then return '[]'::jsonb; end if;
  select coalesce(jsonb_agg(jsonb_build_object(
           'position', v_n + t.rn, 'slot', 'best_fit', 'reason', null, 'reason_key', null, 'reason_n', null,
           'chance_shown', round(least(1.0, (p_limit - v_n)::numeric / greatest(1, t.pool)), 4),
           'rank', 0, 'mutual_fit', 0, 'distance_km', round(t.dist::numeric, 1),
           'images', coalesce(im.urls, '[]'::jsonb), 'image_meta', coalesce(im.meta, '[]'::jsonb),
           'profile', public.deck_safe_profile(pr) || jsonb_build_object('is_archived', true)) order by t.rn), '[]'::jsonb)
    into v_more
  from (
    select z.id, z.dist, row_number() over (order by z.tier, z.h) as rn, count(*) over () as pool
    from (
      select e.candidate_id as id, e.distance_km as dist,
             (case when ph.n > 0 then 1 else 3 end
              + case when coalesce(greatest(p.last_app_open_at, p.last_login_at, p.last_streak_date::timestamp at time zone 'UTC'), p.created_at)
                          >= now() - public.archived_recent_window() then 0 else 1 end) as tier,
             (('x' || substr(md5(p_uid::text || ':' || e.candidate_id::text || ':' || current_date::text), 1, 12))::bit(48)::bigint) as h
      from public.deck_eligible(p_uid, null, p_lat, p_lon, p_radius, true) e
      join public.profiles p on p.id = e.candidate_id
      cross join lateral (select count(*)::int as n from (select 1 from public.user_images ui
                           where ui.user_id = e.candidate_id and ui.is_approved = true and ui.image_order <> -1 limit 1) q) ph
      where not exists (select 1 from unnest(coalesce(p_excluded, '{}'::uuid[]) || v_placed) x where x = e.candidate_id)
    ) z
    order by z.tier, z.h
    limit p_limit - v_n
  ) t
  join public.profiles pr on pr.id = t.id
  left join lateral (
    select jsonb_agg(q.image_url order by q.image_order) as urls,
           jsonb_agg(jsonb_build_object('url', q.image_url, 'label', q.label, 'caption', q.caption) order by q.image_order) as meta
    from (select ui.image_url, ui.image_order, ui.label, ui.caption from public.user_images ui
          where v_n + t.rn <= 3 and ui.user_id = t.id and ui.is_approved = true and ui.image_order <> -1
          order by ui.image_order limit 3) q
  ) im on true;
  return v_more;
end;
$$;

-- 2) The builder -----------------------------------------------------------------------------------------------------------------------------
-- Seven steps (SPEC): gather (cache + likers + boosters + new members) -> filter (deck_eligible = the hard rules) -> MutualFit ->
-- Rank = MutualFit * clamp(Effort*Need*Help*Overload, 0.25, 2.0) -> fill slots in order Liked you, Boost, New and explore, Fair share,
-- Best fit (each person once) -> fixed positions (an empty special position goes to the next Best fit) -> send.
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

  -- last resort: archived members who pass every other hard rule (config deck_extra.archived_fill, default on)
  v_cards := v_cards || public.deck_archived_fill(p_uid, p_excluded, p_lat, p_lon, p_radius, p_limit, v_cards);

  return jsonb_build_object(
    'deck_id', p_deck, 'mode', case when v_dry then 'dry_spell' else 'normal' end, 'fallback', false,
    'exhausted', jsonb_array_length(v_cards) < p_limit, 'pool', coalesce(v_pool, 0), 'cards', v_cards,
    'drip_pick', case when v_drip_id is not null and exists (select 1 from jsonb_array_elements(v_cards) c where c ->> 'slot' = 'drip_pick')
                      then jsonb_build_object('id', v_drip_id, 'expires_at', v_drip_exp) else null end);
end;
$$;

-- 3) Fallback deck: distance and activity only, no special slots (used when the builder fails or the preparation was slow / busy).
-- It gets the same archived last-resort fill, so an error never yields an empty deck while people exist. -----------------------------------
create or replace function public.deck_build_fallback(
  p_uid uuid, p_excluded uuid[], p_lat double precision, p_lon double precision, p_radius double precision, p_limit int, p_deck uuid)
returns jsonb language plpgsql volatile security definer set search_path = '' as
$$
declare
  v_cards jsonb;
begin
  select coalesce(jsonb_agg(jsonb_build_object(
           'position', t.position, 'slot', 'best_fit', 'reason', null, 'reason_key', null, 'reason_n', null, 'chance_shown', 1.0,
           'rank', 0, 'mutual_fit', 0, 'distance_km', round(t.dist::numeric, 1),
           'images', coalesce(im.urls, '[]'::jsonb), 'image_meta', coalesce(im.meta, '[]'::jsonb),
           'profile', public.deck_safe_profile(pr)) order by t.position), '[]'::jsonb)
    into v_cards
  from (
    select e.candidate_id as id, e.distance_km as dist,
           row_number() over (order by e.distance_km nulls last, e.last_active desc, e.candidate_id) as position
    from public.deck_eligible(p_uid, null, p_lat, p_lon, p_radius) e
    where not exists (select 1 from unnest(coalesce(p_excluded, '{}'::uuid[])) x where x = e.candidate_id)
    order by e.distance_km nulls last, e.last_active desc, e.candidate_id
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

  v_cards := v_cards || public.deck_archived_fill(p_uid, p_excluded, p_lat, p_lon, p_radius, p_limit, v_cards);
  return jsonb_build_object('deck_id', p_deck, 'mode', 'normal', 'fallback', true, 'exhausted', jsonb_array_length(v_cards) < p_limit,
                            'pool', jsonb_array_length(v_cards), 'cards', v_cards, 'drip_pick', null);
end;
$$;

-- 4) get_discover_deck: what the app calls ---------------------------------------------------------------------------------------------------
-- The builder knows the TRUE slot of every card. What is stored (deck_builds.served) is that truth; what is SENT hides what a member may not
-- see: a free member never receives 'liked_you' (the card goes out as an ordinary best_fit with a best_fit chance), and no one receives another
-- member's rank or multipliers (mutual_fit is rounded to 2 decimals).
create or replace function public.get_discover_deck(
  p_excluded_ids uuid[] default '{}'::uuid[],
  p_lat double precision default null, p_lon double precision default null, p_radius_km double precision default null,
  p_limit int default 50, p_deck_id uuid default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as
$$
declare
  uid uuid := auth.uid();
  t0 timestamptz := clock_timestamp();
  cfg jsonb;
  v_limit int;
  v_deck uuid := coalesce(p_deck_id, gen_random_uuid());
  v_fb boolean := false;
  v_err text;
  v_res jsonb;
  v_ms int;
  v_map jsonb;
  v_best_chance numeric;
  v_premium boolean;
  v_ready boolean := true;
begin
  if uid is null then raise exception 'not_authenticated'; end if;
  -- the legacy deck is used (the app catches this) unless the new deck is switched on for this member
  if not public.matching_enabled(uid, 'slots') then raise exception 'deck_v2_off'; end if;
  cfg := public.deck_cfg('deck');
  v_limit := least(greatest(coalesce(p_limit, 50), 1), coalesce((cfg ->> 'deck_size')::int, 50));

  -- step 0: lazy preparation (own stats row, candidate cache). Its work is kept even when it was slow, so the next call is quick.
  begin
    v_ready := public.deck_prepare(uid);
  exception when others then
    v_fb := true; v_err := 'prepare: ' || sqlerrm;
  end;
  if not v_fb and not v_ready then
    v_fb := true; v_err := 'prepare_busy';
  end if;
  if not v_fb and (extract(epoch from (clock_timestamp() - t0)) * 1000) > coalesce((cfg ->> 'fallback_ms')::int, 300) then
    v_fb := true; v_err := 'slow_prepare';
  end if;

  if not v_fb then
    begin
      v_res := public.deck_build_v2(uid, p_excluded_ids, p_lat, p_lon, p_radius_km, v_limit, v_deck);
    exception when others then
      v_fb := true; v_err := 'build: ' || sqlerrm;
    end;
  end if;
  if v_fb then
    v_res := public.deck_build_fallback(uid, p_excluded_ids, p_lat, p_lon, p_radius_km, v_limit, v_deck);
  end if;

  v_ms := round(extract(epoch from (clock_timestamp() - t0)) * 1000)::int;

  -- the served truth: {shown_id: {position, slot, chance, rank, placement, mutual_fit}}
  select coalesce(jsonb_object_agg(c -> 'profile' ->> 'id', jsonb_build_object(
           'position', c -> 'position', 'slot', c -> 'slot', 'chance', c -> 'chance_shown',
           'rank', c -> 'rank', 'placement', c -> 'placement', 'mutual_fit', c -> 'mutual_fit')), '{}'::jsonb)
    into v_map from jsonb_array_elements(v_res -> 'cards') c;

  if public.matching_enabled(uid, 'logging') then
    begin
      insert into public.deck_builds (viewer_id, deck_id, mode, built_ms, cards, fallback, error, slots, served)
      values (uid, v_deck, v_res ->> 'mode', v_ms, jsonb_array_length(v_res -> 'cards'), v_fb,
              case when v_ms > coalesce((cfg ->> 'fallback_ms')::int, 300) and v_err is null then 'slow_build' else v_err end,
              (select jsonb_object_agg(s.slot, s.n) from (select c ->> 'slot' as slot, count(*) as n
                                                          from jsonb_array_elements(v_res -> 'cards') c group by 1) s), v_map);
    exception when others then null;   -- logging never breaks the deck
    end;
  end if;

  -- what the client may see
  v_premium := public._is_premium_now(uid);
  v_best_chance := (select (c ->> 'chance_shown')::numeric from jsonb_array_elements(v_res -> 'cards') c where c ->> 'slot' = 'best_fit' limit 1);
  return (v_res - 'cards') || jsonb_build_object('built_ms', v_ms, 'cards', coalesce((
    select jsonb_agg(
             ((c - 'rank' - 'placement') || jsonb_build_object('mutual_fit', round(coalesce((c ->> 'mutual_fit')::numeric, 0), 2)))
             || case when not v_premium and c ->> 'slot' = 'liked_you'
                     then jsonb_build_object('slot', 'best_fit', 'chance_shown', coalesce(v_best_chance, 1.0)) else '{}'::jsonb end
             order by (c ->> 'position')::int)
    from jsonb_array_elements(v_res -> 'cards') c), '[]'::jsonb));
end;
$$;

-- 5) log_card_views: a card that was ON SCREEN. ----------------------------------------------------------------------------------------------
-- With a deck id: ONLY cards that deck really served are accepted, and the stored slot and position replace whatever the client sent; one row
-- per (viewer, deck, card) - a longer view of the same card raises the stored time. Without a deck id (the old deck): slot stays NULL, one row
-- per (viewer, card, UTC day), and at most deck_extra.legacy_views_per_day (300) such rows per viewer per day, counting the batch being added.
-- At most 100 entries per call; on-screen time is clamped to 0..60000 ms.
create or replace function public.log_card_views(p_deck_id uuid, p_views jsonb)
returns void language plpgsql volatile security definer set search_path = '' as
$$
declare
  uid uuid := auth.uid();
  v_test boolean;
  v_map jsonb;
  v_room int;
  v_batch jsonb;
begin
  if uid is null then return; end if;
  if p_views is null or jsonb_typeof(p_views) <> 'array' then return; end if;
  if not public.matching_enabled(uid, 'logging') then return; end if;
  v_test := public.is_test_member(uid);

  select coalesce(jsonb_agg(jsonb_build_object('shown_id', y.shown_id, 'pos', y.pos, 'ms', y.ms, 'at', y.at)), '[]'::jsonb) into v_batch
  from (
    select distinct on (x.shown_id) x.shown_id, x.pos, x.ms, x.at
    from (
      select (e.value ->> 'shown_id')::uuid as shown_id,
             case when (e.value ->> 'position') ~ '^\d{1,4}$' then (e.value ->> 'position')::int end as pos,
             least(greatest(case when (e.value ->> 'on_screen_ms') ~ '^\d{1,9}(\.\d+)?$' then round((e.value ->> 'on_screen_ms')::numeric)::int else 0 end, 0), 60000) as ms,
             case when (e.value ->> 'shown_at') ~ '^\d{4}-\d{2}-\d{2}' and (e.value ->> 'shown_at')::timestamptz between now() - interval '2 days' and now() + interval '5 minutes'
                  then (e.value ->> 'shown_at')::timestamptz else now() end as at
      from (select value from jsonb_array_elements(p_views) with ordinality t(value, ord) where jsonb_typeof(t.value) = 'object' order by t.ord limit 100) e
      where (e.value ->> 'shown_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
    ) x
    where x.shown_id <> uid
    order by x.shown_id, x.ms desc
  ) y;

  if p_deck_id is not null then
    select coalesce(jsonb_object_agg(e.key, e.value), '{}'::jsonb) into v_map
    from public.deck_builds b, jsonb_each(b.served) e where b.viewer_id = uid and b.deck_id = p_deck_id and b.served is not null;
    insert into public.card_views (viewer_id, shown_id, position, slot_type, deck_id, shown_at, on_screen_ms, is_test)
    select uid, b.shown_id, (v_map -> b.shown_id::text ->> 'position')::int, v_map -> b.shown_id::text ->> 'slot', p_deck_id, b.at,
           -- a view counts once per (viewer, card, UTC day) across decks: when another deck already holds today's counted view of this
           -- card, this one is still logged but below the 1 s line, so refetching decks cannot inflate anyone's views
           case when b.ms >= 1000 and exists (select 1 from public.card_views x where x.viewer_id = uid and x.shown_id = b.shown_id and x.counted
                       and x.deck_id is distinct from p_deck_id
                       and x.shown_at >= date_trunc('day', b.at at time zone 'UTC') at time zone 'UTC'
                       and x.shown_at <  date_trunc('day', b.at at time zone 'UTC') at time zone 'UTC' + interval '1 day')
                then 999 else b.ms end, v_test
    from jsonb_to_recordset(v_batch) as b(shown_id uuid, pos int, ms int, at timestamptz)
    where v_map ? b.shown_id::text
    on conflict (viewer_id, deck_id, shown_id) where deck_id is not null
    do update set on_screen_ms = greatest(public.card_views.on_screen_ms, excluded.on_screen_ms);
  else
    select greatest(0, coalesce((public.deck_cfg('deck_extra') ->> 'legacy_views_per_day')::int, 300) - count(*)::int) into v_room
    from public.card_views cv where cv.viewer_id = uid and cv.deck_id is null and cv.shown_at > now() - interval '1 day';
    insert into public.card_views (viewer_id, shown_id, position, slot_type, deck_id, shown_at, on_screen_ms, is_test)
    -- Old deck, no deck id: nothing says what was served, so the cheapest safe guard is kept: the card must be an active, non-admin member,
    -- one row per card per UTC day, 300 rows a day per viewer, and a card another deck already counted today is not counted again.
    select uid, b.shown_id, b.pos, null, null, b.at,
           case when b.ms >= 1000 and exists (select 1 from public.card_views x where x.viewer_id = uid and x.shown_id = b.shown_id and x.counted
                       and x.deck_id is not null
                       and x.shown_at >= date_trunc('day', b.at at time zone 'UTC') at time zone 'UTC'
                       and x.shown_at <  date_trunc('day', b.at at time zone 'UTC') at time zone 'UTC' + interval '1 day')
                then 999 else b.ms end, v_test
    from jsonb_to_recordset(v_batch) as b(shown_id uuid, pos int, ms int, at timestamptz)
    where exists (select 1 from public.profiles p where p.id = b.shown_id and p.account_status = 'active' and p.is_admin = false)
    order by b.at
    limit v_room
    on conflict (viewer_id, shown_id, ((shown_at at time zone 'UTC')::date)) where deck_id is null
    do update set on_screen_ms = greatest(public.card_views.on_screen_ms, excluded.on_screen_ms);
  end if;
exception when others then
  return;   -- logging must never break the app
end;
$$;

-- Permissions: the two app-facing functions go to signed-in members only; everything else is internal.
do $$
declare f text;
begin
  foreach f in array array[
    'public.deck_prepare(uuid)', 'public.deck_archived_fill(uuid,uuid[],double precision,double precision,double precision,integer,jsonb)',
    'public.deck_build_v2(uuid,uuid[],double precision,double precision,double precision,integer,uuid)',
    'public.deck_build_fallback(uuid,uuid[],double precision,double precision,double precision,integer,uuid)']
  loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
  end loop;
  revoke all on function public.get_discover_deck(uuid[], double precision, double precision, double precision, integer, uuid) from public, anon;
  revoke all on function public.log_card_views(uuid, jsonb) from public, anon;
  grant execute on function public.get_discover_deck(uuid[], double precision, double precision, double precision, integer, uuid) to authenticated;
  grant execute on function public.log_card_views(uuid, jsonb) to authenticated;
end $$;

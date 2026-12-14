-- Matching & visibility, WP-A2 part 3: CIRCLE RANKING and PROFILE STRENGTH.
--
-- get_circle_ranked(p_limit, p_excluded_ids): Rank-ordered candidates for Circle (Recommended 4 + Similar 4 are composed client
--   side from this list), the open Drip Pick shown above both rows, and a slot tag per person (boost | explore | fair_share | best_fit)
--   so the client can hold "at most 1 Boost, at least 1 Fair share" in Recommended.
--   Rank = MutualFit * clamp(Effort*Need*Help*Overload, lo, hi) of the CANDIDATE (member_stats, the deck builder's multipliers; one
--   value each; below-floor Need 1.3 replaces need_mult when the 'floor' layer is on, exactly as get_discover_deck does), MutualFit from public.candidate_cache (the same top-500 list the deck uses). With the 'multipliers' layer off the
--   multiplier is 1.0. Hard rules applied live: blocks / past swipes / matches / cooldowns / hellos (queue_hidden_ids), the client's
--   own exclusions, active + not archived + not admin + approved photo, active in the last 14 days, COUNTRY (entitled_country_codes of
--   the viewer; a booster must also be allowed to be seen by the viewer's country), gender setting both ways, the viewer's age range,
--   the viewer's distance (home country only). A candidate with a live Boost is tagged 'boost' only when the viewer's 'boost' layer is on and the booster's own
--   country entitlement reaches the viewer's country (otherwise they are an ordinary candidate).
--   No candidate list yet -> the deck builder's public.refresh_candidate_cache(viewer) is called when it exists.
--   Raises 'deck_v2_off' when the 'slots' layer is off for the member (the client then keeps the old Circle path).
-- get_profile_strength(): the 0-100 Effort score in four parts, the multiplier it earns, the best next step and (only with 200+ counted
--   views and under 2% liked) profile tips. Looks, popularity and payments are never part of it.

-- 1) Circle -----------------------------------------------------------------------------------------------------------------------
create or replace function public.get_circle_ranked(p_limit int default 40, p_excluded_ids uuid[] default '{}')
returns jsonb language plpgsql security definer set search_path = '' as
$$
declare
  v_uid uuid := auth.uid();
  me public.profiles;
  ent text[];
  hidden uuid[];
  v_drip jsonb;
  v_lim int := greatest(1, least(coalesce(p_limit, 40), 100));
  v_deck jsonb := coalesce(public.deck_cfg('deck'), '{}'::jsonb);
  v_lo numeric := coalesce((v_deck->'multiplier_bounds'->>0)::numeric, 0.25);
  v_hi numeric := coalesce((v_deck->'multiplier_bounds'->>1)::numeric, 2.0);
  v_new_h int := coalesce((v_deck->'explore'->>'new_hours')::int, 72);
  v_active_d int := coalesce((v_deck->>'active_days')::int, 14);
  v_mult_on boolean;
  v_floor_on boolean;
  v_need_low numeric := coalesce((v_deck->'need'->>'low')::numeric, 1.3);
  v_boost_on boolean;
  v_min_age int;
  v_max_age int;
  v_max_km numeric;
  v_home text;
  v_out jsonb;
begin
  if v_uid is null then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  if not public.matching_enabled(v_uid, 'slots') then
    raise exception 'deck_v2_off';
  end if;

  select * into me from public.profiles p where p.id = v_uid;
  if not found then
    return jsonb_build_object('drip_pick', null, 'candidates', '[]'::jsonb);
  end if;
  v_drip := public.matching_my_drip_pick(v_uid);
  ent := coalesce(public.entitled_country_codes(v_uid), '{}'::text[]);
  if cardinality(ent) = 0 then
    return jsonb_build_object('drip_pick', v_drip, 'candidates', '[]'::jsonb);
  end if;

  if to_regprocedure('public.refresh_candidate_cache(uuid)') is not null
     and not exists (select 1 from public.candidate_cache c where c.viewer_id = v_uid) then
    begin
      execute 'select public.refresh_candidate_cache($1)' using v_uid;
    exception when others then
      raise warning 'get_circle_ranked: refresh_candidate_cache failed: %', sqlerrm;
    end;
  end if;

  v_mult_on := public.matching_enabled(v_uid, 'multipliers');
  v_floor_on := public.matching_enabled(v_uid, 'floor');
  v_boost_on := public.matching_enabled(v_uid, 'boost');
  v_home := upper(btrim(coalesce(me.country_code, '')));
  v_min_age := greatest(coalesce(nullif(me.min_age, 0), 18), 18);
  v_max_age := coalesce(nullif(me.max_age, 0), 99);
  v_max_km := least(greatest(coalesce(me.max_distance::numeric, me.distance_preference::numeric, 50), 1), 5000);
  hidden := public.queue_hidden_ids(v_uid) || coalesce(p_excluded_ids, '{}'::uuid[])
            || case when v_drip is not null then array[(v_drip->'profile'->>'id')::uuid] else '{}'::uuid[] end;

  with live as (
    select distinct b.user_id from public.profile_boosts b where b.started_at <= now() and b.ends_at > now()
  ), cand as (
    select cc.candidate_id as id, cc.mutual_fit::numeric as fit, p as prof, (lv.user_id is not null) as is_live,
           coalesce(ms.effort_mult, 1)::numeric
             * (case when v_floor_on and coalesce(ms.below_floor, false) then v_need_low else coalesce(ms.need_mult, 1)::numeric end) * coalesce(ms.help_mult, 1)::numeric * coalesce(ms.overload_mult, 1)::numeric as raw_mult,
           coalesce(ms.views_7d, 0) as views7,
           case when upper(btrim(p.country_code)) = v_home and me.latitude is not null and me.longitude is not null
                     and p.latitude is not null and p.longitude is not null
                then round(public.calculate_distance(me.latitude, me.longitude, p.latitude, p.longitude), 1) end as dist
    from public.candidate_cache cc
    join public.profiles p on p.id = cc.candidate_id
    left join live lv on lv.user_id = p.id
    left join lateral (select m.* from public.member_stats m where m.member_id = p.id order by m.stat_date desc limit 1) ms on true
    where cc.viewer_id = v_uid
      and not (cc.candidate_id = any (hidden))
      and p.account_status = 'active' and p.is_admin is not true and coalesce(p.is_archived, false) = false
      and p.date_of_birth is not null
      and upper(btrim(coalesce(p.country_code, ''))) = any (ent)                                             -- COUNTRY (viewer side)
      and (lower(coalesce(me.preference, 'everyone')) in ('everyone', 'both', '') or lower(p.gender) = lower(me.preference))
      and (lower(coalesce(p.preference, 'everyone')) in ('everyone', 'both', '') or me.gender is null
           or lower(p.preference) = lower(me.gender))
      and extract(year from age(p.date_of_birth))::int between v_min_age and v_max_age
      and (upper(btrim(p.country_code)) <> v_home or me.latitude is null or me.longitude is null
           or p.latitude is null or p.longitude is null
           or public.calculate_distance(me.latitude, me.longitude, p.latitude, p.longitude) <= v_max_km)  -- distance: home country only
      and exists (select 1 from public.user_images ui where ui.user_id = p.id and ui.is_approved = true and ui.image_order <> -1)
      and public.user_last_active_at(p.id) >= now() - make_interval(days => v_active_d)
  ), scored as (
    select c.*, c.fit * case when v_mult_on then least(v_hi, greatest(v_lo, c.raw_mult)) else 1 end as rnk,
           percent_rank() over (order by c.fit desc) as pr_fit,
           -- a live booster counts as a Boost for this viewer only if the booster is also allowed to reach the viewer's country
           (c.is_live and v_boost_on and v_home = any (coalesce(public.entitled_country_codes(c.id), '{}'::text[]))) as boosted
    from cand c
  ), med as (
    select coalesce(percentile_cont(0.5) within group (order by s.views7), 0) as m from scored s where s.pr_fit <= 0.4
  ), tagged as (
    select s.*,
           case when s.boosted then 'boost'
                when (s.prof).created_at >= now() - make_interval(hours => v_new_h) then 'explore'
                when s.pr_fit <= 0.4 and s.views7 <= (select m from med) then 'fair_share'
                else 'best_fit' end as slot
    from scored s
  ), top as (
    select * from tagged order by rnk desc, id limit v_lim
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'profile_id', t.id, 'slot', t.slot, 'rank', round(t.rnk, 4), 'mutual_fit', round(t.fit, 4),
           'reason', case when t.slot = 'boost' then null else public.matching_card_reason(me, t.prof) end,
           'distance_km', t.dist, 'profile', public.matching_safe_profile(t.prof)) order by t.rnk desc, t.id), '[]'::jsonb)
    into v_out
  from top t;

  return jsonb_build_object('drip_pick', v_drip, 'candidates', v_out);
end;
$$;

-- 2) Profile strength ---------------------------------------------------------------------------------------------------------------
create or replace function public.get_profile_strength()
returns jsonb language plpgsql stable security definer set search_path = '' as
$$
declare
  v_uid uuid := auth.uid();
  me public.profiles;
  ef jsonb := coalesce(public.deck_cfg('deck')->'effort', '{}'::jsonb);
  v_min numeric := coalesce((ef->>'min')::numeric, 0.7);
  v_max numeric := coalesce((ef->>'max')::numeric, 1.5);
  p_act numeric := coalesce((ef->>'activity_pts')::numeric, 35);
  p_q numeric := coalesce((ef->>'quality_pts')::numeric, 25);
  p_resp numeric := coalesce((ef->>'responsiveness_pts')::numeric, 25);
  p_cond numeric := coalesce((ef->>'conduct_pts')::numeric, 15);
  v_cap numeric := coalesce((public.deck_cfg('deck')->>'like_rate_cap')::numeric, 0.9);
  v_tip_views int := coalesce((public.deck_cfg('deck')->'tips'->>'views')::int, 200);
  v_tip_share numeric := coalesce((public.deck_cfg('deck')->'tips'->>'like_share_below')::numeric, 0.02);
  v_days int;
  v_photos int;
  v_bio boolean;
  v_prompts int;
  v_verified boolean;
  v_den int;
  v_rep int;
  v_share numeric;
  v_upheld boolean;
  v_likes_out int;
  v_swipes int;
  v_like_rate numeric;
  v_views int;
  v_liked_in int;
  v_q_scale numeric;
  a_pts numeric; q_photos int; q_bio int; q_prompts int; q_verified int; q_pts numeric; r_pts numeric; c_reports int; c_rate int; c_pts numeric;
  v_score int;
  v_ep jsonb;
  v_mult numeric;
  v_steps jsonb;
  v_next jsonb;
  v_tips jsonb := '[]'::jsonb;
  v_tips_on boolean;
begin
  if v_uid is null then return null; end if;
  -- switch off = exactly as before (the app has no meter)
  if not public.matching_enabled(v_uid, 'slots') then return null; end if;
  select * into me from public.profiles p where p.id = v_uid;
  if not found then return null; end if;

  -- Activity: days with real swipes or messages in the last 7 (opening the app alone does not count)
  select count(distinct d)::int into v_days from (
    select public.matching_local_date(me.timezone, me.country_code, l.created_at) as d from public.likes l
      where l.liker_id = v_uid and l.created_at >= now() - interval '7 days'
    union all
    select public.matching_local_date(me.timezone, me.country_code, ps.passed_at) from public.passes ps
      where ps.passer_id = v_uid and ps.passed_at >= now() - interval '7 days'
    union all
    select public.matching_local_date(me.timezone, me.country_code, c.created_at) from public.chats c
      where c.sender_id = v_uid and c.created_at >= now() - interval '7 days'
  ) x;
  v_days := least(coalesce(v_days, 0), 7);
  a_pts := round(p_act * v_days / 7.0)::int;

  -- Profile quality: 3+ photos, a bio, 2+ prompts, photo verified (scaled to the configured points; 7 + 6 + 6 + 6 = 25, the weights of the stored effort score)
  select count(*)::int into v_photos from public.user_images ui where ui.user_id = v_uid and ui.is_approved = true and ui.image_order <> -1;
  v_bio := nullif(btrim(coalesce(me.bio, '')), '') is not null;
  v_prompts := (case when nullif(btrim(coalesce(me.fun_fact, '')), '') is not null then 1 else 0 end
              + case when nullif(btrim(coalesce(me.perfect_first_date, '')), '') is not null then 1 else 0 end
              + case when nullif(btrim(coalesce(me.last_googled, '')), '') is not null then 1 else 0 end);
  v_verified := coalesce(me.is_verified, false);
  v_q_scale := p_q / 25.0;
  q_photos := case when v_photos >= 3 then round(7 * v_q_scale)::int else 0 end;
  q_bio := case when v_bio then round(6 * v_q_scale)::int else 0 end;
  q_prompts := case when v_prompts >= 2 then round(6 * v_q_scale)::int else 0 end;
  q_verified := case when v_verified then round(6 * v_q_scale)::int else 0 end;
  q_pts := least(round(p_q)::int, q_photos + q_bio + q_prompts + q_verified);

  -- Responsiveness (same rule as member_stats): of the matches from the last 60 days where the other person wrote, the share I
  -- answered within 48 h (a first message still inside its 48 h is not counted against me yet). Nothing to measure: half points.
  select count(*) filter (where q.replied or q.first_at < now() - interval '48 hours')::int, count(*) filter (where q.replied)::int
    into v_den, v_rep from (
    select f.first_at,
           exists (select 1 from public.chats c2 where c2.match_id = m.id and c2.sender_id = v_uid
                   and c2.created_at > f.first_at and c2.created_at <= f.first_at + interval '48 hours') as replied
    from public.matches m
    cross join lateral (select min(c.created_at) as first_at from public.chats c where c.match_id = m.id and c.sender_id <> v_uid) f
    where (m.user1_id = v_uid or m.user2_id = v_uid) and m.created_at >= now() - interval '60 days' and f.first_at is not null
  ) q;
  v_share := case when v_den > 0 then v_rep::numeric / v_den end;
  r_pts := case when v_share is null then round(p_resp / 2)::int else round(p_resp * v_share)::int end;

  -- Good conduct: no upheld reports, and a like rate under the cap (needs 20+ swipes in 30 days to count)
  v_upheld := exists (select 1 from public.reported_images ri where ri.reported_user_id = v_uid and ri.status in ('upheld', 'resolved', 'actioned', 'confirmed'))
           or exists (select 1 from public.reported_chats rc where rc.reported_user_id = v_uid and rc.status in ('upheld', 'resolved', 'actioned', 'confirmed'));
  select count(*)::int into v_likes_out from public.likes l where l.liker_id = v_uid and l.created_at >= now() - interval '30 days';
  select v_likes_out + count(*)::int into v_swipes from public.passes ps where ps.passer_id = v_uid and ps.passed_at >= now() - interval '30 days';
  v_like_rate := case when v_swipes > 0 then v_likes_out::numeric / v_swipes end;
  c_reports := case when v_upheld then 0 else round(p_cond * 8 / 15.0)::int end;
  c_rate := case when v_swipes >= 20 and v_like_rate >= v_cap then 0 else round(p_cond * 7 / 15.0)::int end;
  c_pts := least(round(p_cond)::int, c_reports + c_rate);

  v_score := least(100, round(a_pts + q_pts + r_pts + c_pts)::int);
  -- the deck's own numbers win whenever its function exists: meter, stored effort score and deck always agree
  if to_regprocedure('public.deck_effort_parts(uuid)') is not null then
    begin
      execute 'select public.deck_effort_parts($1)' into v_ep using v_uid;
      if v_ep is not null then
        a_pts := (v_ep->'activity'->>'points')::numeric; q_pts := (v_ep->'quality'->>'points')::numeric;
        r_pts := (v_ep->'responsiveness'->>'points')::numeric; c_pts := (v_ep->'conduct'->>'points')::numeric;
        v_score := least(100, coalesce(round((v_ep->>'score')::numeric)::int, round(a_pts + q_pts + r_pts + c_pts)::int));
      end if;
    exception when others then
      v_ep := null;
    end;
  end if;
  v_mult := case when v_score <= 50 then v_min + (1.0 - v_min) / 50.0 * v_score
                 else 1.0 + (v_max - 1.0) / 50.0 * (v_score - 50) end;

  -- best next step = the biggest points still on the table
  v_steps := jsonb_build_array(
    jsonb_build_object('key', 'add_photos', 'title', 'Add more photos', 'hint', 'Profiles with 3 or more photos earn more visibility.',
                       'gain', case when v_photos < 3 then round(7 * v_q_scale) else 0 end),
    jsonb_build_object('key', 'swipe_more_days', 'title', 'Be active on more days',
                       'hint', 'Swipe or send a message on more days this week; opening the app alone does not count.',
                       'gain', round(p_act) - a_pts),
    jsonb_build_object('key', 'verify_photo', 'title', 'Verify your photo', 'hint', 'A verified photo shows people you are real and earns more visibility.',
                       'gain', case when v_verified then 0 else round(6 * v_q_scale) end),
    jsonb_build_object('key', 'write_bio', 'title', 'Write a short bio', 'hint', 'A line or two about you gives people something to start a chat with.',
                       'gain', case when v_bio then 0 else round(6 * v_q_scale) end),
    jsonb_build_object('key', 'add_prompts', 'title', 'Answer 2 prompts', 'hint', 'Answer at least two prompts on your profile.',
                       'gain', case when v_prompts >= 2 then 0 else round(6 * v_q_scale) end),
    jsonb_build_object('key', 'reply_faster', 'title', 'Reply to your matches within 48 hours',
                       'hint', 'Matches you answer within two days lift your score.',
                       'gain', case when v_share is null then 0 else round(p_resp) - r_pts end),
    jsonb_build_object('key', 'like_selectively', 'title', 'Like only the people you really like',
                       'hint', 'Liking almost everyone lowers your score.',
                       'gain', case when v_swipes >= 20 and v_like_rate >= v_cap then round(p_cond * 7 / 15.0) else 0 end));
  select to_jsonb(s) - 'gain' into v_next from jsonb_array_elements(v_steps) s
  where (s->>'gain')::numeric > 0 order by (s->>'gain')::numeric desc limit 1;
  if v_next is null then
    v_next := jsonb_build_object('key', 'keep_going', 'title', 'You are all set', 'hint', 'Keep swiping and replying to keep your score up.');
  end if;

  -- tips: only with enough counted views and almost no likes (no push, no extra visibility)
  select count(*)::int into v_views from public.card_views cv
  where cv.shown_id = v_uid and cv.counted and cv.shown_at >= now() - interval '30 days';
  select count(*)::int into v_liked_in from public.deck_swipes ds
  where ds.shown_id = v_uid and ds.liked and ds.created_at >= now() - interval '30 days';
  v_tips_on := v_views >= v_tip_views and (v_liked_in::numeric / greatest(v_views, 1)) < v_tip_share;
  if v_tips_on then
    v_tips := jsonb_build_array(jsonb_build_object('key', 'lead_photo', 'title', 'Lead with a clear photo of you',
                'hint', 'Make your first photo bright and clear, with your face easy to see.'));
    if v_photos < 3 then
      v_tips := v_tips || jsonb_build_array(jsonb_build_object('key', 'more_photos', 'title', 'Show more of your life',
                'hint', 'Add photos of what you enjoy doing, with friends, or out and about.'));
    end if;
    if not v_bio then
      v_tips := v_tips || jsonb_build_array(jsonb_build_object('key', 'bio', 'title', 'Say something about you',
                'hint', 'A short, friendly bio gives people a reason to like you.'));
    end if;
    if v_prompts < 2 then
      v_tips := v_tips || jsonb_build_array(jsonb_build_object('key', 'prompts', 'title', 'Answer a couple of prompts',
                'hint', 'Your answers give people an easy way to start a chat.'));
    end if;
  end if;

  return jsonb_build_object(
    'score', v_score,
    'effort_multiplier', round(v_mult, 3),
    'parts', jsonb_build_object(
      'activity', jsonb_build_object('points', round(a_pts, 1), 'max', round(p_act)::int, 'days_active_7d', v_days),
      'quality', jsonb_build_object('points', round(q_pts, 1), 'max', round(p_q)::int, 'photos', v_photos, 'bio', v_bio,
                                    'prompts', v_prompts, 'verified', v_verified),
      'responsiveness', jsonb_build_object('points', round(r_pts, 1), 'max', round(p_resp)::int, 'replied_share', round(v_share, 2),
                                           'matches_measured', v_den),
      'conduct', jsonb_build_object('points', round(c_pts, 1), 'max', round(p_cond)::int, 'upheld_reports', v_upheld,
                                    'like_rate', round(v_like_rate, 2))),
    'next_step', v_next,
    'tips', v_tips,
    'counted_views_30d', v_views);
end;
$$;

-- 3) Who may call what ----------------------------------------------------------------------------------------------------------
revoke all on function public.get_circle_ranked(int, uuid[]) from public, anon;
grant execute on function public.get_circle_ranked(int, uuid[]) to authenticated;
revoke all on function public.get_profile_strength() from public, anon;
grant execute on function public.get_profile_strength() to authenticated;

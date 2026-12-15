-- The deck never runs dry while real people remain inside the member's own filters and country.
--  1) Returners: people whose 30-day pass memory, unmatch cool-down or unanswered hello just ended re-enter the pool live
--     (scored like everyone else, so they land wherever their fit puts them - no special slot, nothing that looks placed).
--  2) Live top-up: when the nightly candidate cache (500 people) is used up, real eligible members are scored live and
--     appended BEFORE the archived members, so archived people only fill after every real person inside the filters is seen.
create or replace function public.deck_live_topup(
  p_uid uuid, p_excluded uuid[], p_lat double precision, p_lon double precision, p_radius double precision, p_limit int, p_cards jsonb)
returns jsonb language plpgsql volatile security definer set search_path = '' as
$$
declare
  cfg jsonb := public.deck_cfg('deck');
  ex jsonb := coalesce(public.deck_cfg('deck_extra'), '{}'::jsonb);
  v_row public.profiles%rowtype;
  v_pts jsonb := cfg -> 'fit_points';
  v_nophoto numeric := coalesce((ex ->> 'no_photo_weight')::numeric, 0.35);
  v_placed uuid[] := coalesce((select array_agg((c -> 'profile' ->> 'id')::uuid) from jsonb_array_elements(p_cards) c), '{}'::uuid[]);
  v_n int := jsonb_array_length(p_cards);
  v_more jsonb;
begin
  if v_n >= p_limit then return '[]'::jsonb; end if;
  select * into v_row from public.profiles where id = p_uid;
  if not found then return '[]'::jsonb; end if;
  select coalesce(jsonb_agg(jsonb_build_object(
           'position', v_n + t.rn, 'slot', 'best_fit', 'reason', null, 'reason_key', null, 'reason_n', null,
           'chance_shown', 1.0, 'rank', round(t.rank, 4), 'mutual_fit', round(t.fit, 4),
           'distance_km', round(t.dist::numeric, 1),
           'images', coalesce(im.urls, '[]'::jsonb), 'image_meta', coalesce(im.meta, '[]'::jsonb),
           'profile', public.deck_safe_profile(pr)) order by t.rn), '[]'::jsonb)
    into v_more
  from (
    select z.id, z.dist, z.fit, z.rank, row_number() over (order by z.rank desc, z.id) as rn
    from (
      select e.id, e.dist,
             sqrt(public.deck_like_chance(v_row, p, v_pts)::numeric * public.deck_like_chance(p, v_row, v_pts)::numeric)
               * public.deck_active_factor(e.la, cfg) as fit,
             sqrt(public.deck_like_chance(v_row, p, v_pts)::numeric * public.deck_like_chance(p, v_row, v_pts)::numeric)
               * public.deck_active_factor(e.la, cfg) * case when ph.n > 0 then 1.0 else v_nophoto end as rank
      from (select q.candidate_id as id, q.distance_km as dist, q.last_active as la
            from public.deck_eligible(p_uid, null, p_lat, p_lon, p_radius) q
            order by q.last_active desc nulls last, q.distance_km nulls last, q.candidate_id
            limit 400) e
      join public.profiles p on p.id = e.id
      cross join lateral (select count(*)::int as n from (select 1 from public.user_images ui
                           where ui.user_id = e.id and ui.is_approved = true and ui.image_order <> -1 limit 1) q) ph
      where not exists (select 1 from unnest(coalesce(p_excluded, '{}'::uuid[]) || v_placed) x where x = e.id)
    ) z
    order by z.rank desc, z.id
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
revoke all on function public.deck_live_topup(uuid,uuid[],double precision,double precision,double precision,integer,jsonb) from public, anon, authenticated;

-- patch deck_build_v2 in place (same technique as the archived-mix migration)
do $patch$
declare
  v_def text := pg_get_functiondef('public.deck_build_v2(uuid,uuid[],double precision,double precision,double precision,integer,uuid)'::regprocedure);
  v_new text;
begin
  if v_def like '%deck_live_topup%' then return; end if;
  v_new := replace(v_def, '  ids as (select id from cc union select id from lk',
$r$  rt as materialized (
    select ps.passed_id as id from public.passes ps
    where ps.passer_id = p_uid and ps.passed_at >= now() - interval '150 days'
      and not public.pass_is_hidden(ps.passer_id, ps.passed_id, ps.passed_at, ps.pass_count)  -- every pass that has ended: always in the pool, scored live
    union select case when c.user1_id = p_uid then c.user2_id else c.user1_id end from public.match_cooldowns c
    where (c.user1_id = p_uid or c.user2_id = p_uid) and c.expires_at <= now() and c.expires_at > now() - interval '10 days'
    union select case when i.sender_id = p_uid then i.recipient_id else i.sender_id end from public.icebreakers i
    where (i.sender_id = p_uid or i.recipient_id = p_uid) and i.status = 'pending' and i.expires_at <= now() and i.expires_at > now() - interval '10 days'),
  ids as (select id from cc union select id from lk$r$);
  v_new := replace(v_new, 'union select v_drip_partner where v_drip_partner is not null),',
                          'union select v_drip_partner where v_drip_partner is not null union select id from rt),');
  v_new := replace(v_new, '  v_cards := public.deck_fix_boost_spacing(v_cards);',
$r$  v_cards := public.deck_fix_boost_spacing(v_cards);
  -- real people still inside the filters come before any archived member
  v_cards := v_cards || public.deck_live_topup(p_uid, p_excluded, p_lat, p_lon, p_radius, p_limit, v_cards);$r$);
  if v_new = v_def or v_new not like '%deck_live_topup%' or v_new not like '%union select id from rt%' then
    raise exception 'deck_build_v2 anchors not found';
  end if;
  execute v_new;
end
$patch$;

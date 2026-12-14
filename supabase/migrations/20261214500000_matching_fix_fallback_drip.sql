-- Fallback deck puts the viewer's open Drip Pick on card 1 (a cold cache serves the fallback deck first). Idempotent.
-- The cache build for a viewer with no cache is already scheduled by the call itself: deck_prepare builds it before the fallback decision, and
-- that work is kept (it is outside the build's exception block), so the next call is warm.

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

  v_cards := v_cards || public.deck_archived_fill(p_uid, p_excluded, p_lat, p_lon, p_radius, p_limit, v_cards);
  return jsonb_build_object('deck_id', p_deck, 'mode', 'normal', 'fallback', true, 'exhausted', jsonb_array_length(v_cards) < p_limit,
                            'pool', jsonb_array_length(v_cards), 'cards', v_cards,
                            'drip_pick', case when v_partner is not null and exists (select 1 from jsonb_array_elements(v_cards) c where c ->> 'slot' = 'drip_pick')
                                              then jsonb_build_object('id', v_id, 'expires_at', v_exp) else null end);
end;
$$;

revoke all on function public.deck_build_fallback(uuid,uuid[],double precision,double precision,double precision,integer,uuid) from public, anon, authenticated;

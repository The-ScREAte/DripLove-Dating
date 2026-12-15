-- New members are shown by REAL on-screen views, and the "new" slot rotates toward whoever has been seen least.
-- Views only count when a card is on screen for a second (card_views.counted), so a viewer who goes inactive, or a deck that was
-- built but never swiped, spends none of a new member's share: the next deck build simply picks them again. Nothing is
-- "assigned" to particular people, so there is nothing to reassign when someone leaves.
-- Before: the two "new" slots went to the highest-ranked new members every time. Now the least-seen new members come first (in steps of
-- 20 views, so a stale stats row cannot send everybody the same person), then the viewer's own best fit.
do $patch$
declare
  v_def text := pg_get_functiondef('public.deck_build_v2(uuid,uuid[],double precision,double precision,double precision,integer,uuid)'::regprocedure);
  v_new text;
begin
  if v_def like '%least(coalesce(r.views_7d, 0), 100) / 20%' then return; end if;
  v_new := replace(v_def,
    'row_number() over (order by (r.created_at > now() - make_interval(hours => v_new_h)) desc, r.rank desc, r.id) as rn',
    'row_number() over (order by (r.created_at > now() - make_interval(hours => v_new_h)) desc, least(coalesce(r.views_7d, 0), 100) / 20, r.rank desc, r.id) as rn');
  if v_new = v_def then raise exception 'explore anchor not found'; end if;
  execute v_new;
end
$patch$;

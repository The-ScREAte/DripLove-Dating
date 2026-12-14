-- Matching & visibility, WP-A1 part 3: member stats (effort / Need / Help / Overload / dry spell) and group stats (view floor).
-- Idempotent. Not callable from the app. Everything is derived from real activity: likes, passes, matches, messages, counted card views
-- (on screen >= 1 s). Looks, popularity and payments are never part of any number here.

-- 1) The ONE set-based core: every number of a member's stats row, computed once, used by refresh_member_stats (cron / lazy) AND by
-- deck_effort_parts (the profile-strength meter), so the meter and the deck always agree. p_member null = every non-archived member.
create or replace function public.deck_member_core(p_member uuid default null)
returns table (member_id uuid, stat_date date, group_id text, views_today int, views_7d int, likes_waiting int, replies_waiting int,
               swipes_since_match int, last_match_at timestamptz, active_days_7d int, effort_score int, effort_mult real, help_mult real,
               overload_mult real, dry_spell boolean, last_active_at timestamptz, comeback_until timestamptz, overload_likes boolean,
               like_rate real, active_days_since_match int, p_act numeric, p_qual numeric, p_resp numeric, p_cond numeric)
language plpgsql stable security definer set search_path = '' as
$$
#variable_conflict use_column
declare
  cfg jsonb := public.deck_cfg('deck');
  ex  jsonb := coalesce(public.deck_cfg('deck_extra'), '{}'::jsonb);
  ef  jsonb := cfg -> 'effort';
  ov  jsonb := cfg -> 'overload';
  hp  jsonb := cfg -> 'help';
  ds  jsonb := cfg -> 'dry_spell';
  e_min   numeric := coalesce((ef ->> 'min')::numeric, 0.7);
  e_max   numeric := coalesce((ef ->> 'max')::numeric, 1.5);
  e_act   numeric := coalesce((ef ->> 'activity_pts')::numeric, 35);
  e_qual  numeric := coalesce((ef ->> 'quality_pts')::numeric, 25);
  e_resp  numeric := coalesce((ef ->> 'responsiveness_pts')::numeric, 25);
  e_cond  numeric := coalesce((ef ->> 'conduct_pts')::numeric, 15);
  o_likes int := coalesce((ov ->> 'likes_waiting')::int, 100);
  o_clear int := coalesce((ov ->> 'likes_clear')::int, 50);
  o_repl  int := coalesce((ov ->> 'replies_waiting')::int, 8);
  o_lm    numeric := coalesce((ov ->> 'likes_mult')::numeric, 0.5);
  o_rm    numeric := coalesce((ov ->> 'replies_mult')::numeric, 0.3);
  h_new_h int := coalesce((hp ->> 'new_member_hours')::int, 72);
  h_come  numeric := coalesce((hp ->> 'comeback')::numeric, 1.25);
  h_come_d int := coalesce((hp ->> 'comeback_days_away')::int, 14);
  h_come_h int := coalesce((hp ->> 'comeback_hours')::int, 24);
  d_swipes int := coalesce((ds ->> 'swipes')::int, 40);
  d_days   int := coalesce((ds ->> 'active_days')::int, 3);
  r_hours  int := coalesce((ex ->> 'responsiveness_hours')::int, 48);
  rp_days  int := coalesce((ex ->> 'reply_window_days')::int, 30);
  sw_days  int := coalesce((ex ->> 'swipe_window_days')::int, 30);
  lr_min   int := coalesce((ex ->> 'like_rate_min_swipes')::int, 20);
  lr_cap   numeric := coalesce((cfg ->> 'like_rate_cap')::numeric, 0.9);
begin
  return query
  with tzv as materialized (select name from pg_catalog.pg_timezone_names),
  mem as (
    select p.id, p.created_at, p.is_verified, p.bio, p.fun_fact, p.perfect_first_date, p.last_googled,
           public.deck_group_id(p) as gid,
           case when p.timezone is not null and exists (select 1 from tzv where tzv.name = p.timezone) then p.timezone else 'UTC' end as tz,
           public.deck_last_active(p.id) as la
    from public.profiles p
    where p.account_status = 'active' and p.is_admin = false
      and ((p_member is null and p.is_archived = false) or p.id = p_member)
  ),
  calc as (
    select m.*,
           v.vt, v.v7,
           lw.n as likes_waiting,
           rw.n as replies_waiting,
           lm.at as last_match_at,
           sw.swipes as swipes_since_match,
           ev.d7 as active_days_7d, ev.dm as active_days_since_match,
           rs.elig as resp_elig, rs.replied as resp_replied,
           cr.likes30, cr.passes30, cr.reports,
           ph.photos,
           prev.last_active_at as prev_la, prev.comeback_until as prev_comeback, coalesce(prev.overload_likes, false) as prev_ol
    from mem m
    cross join lateral (
      select count(*) filter (where cv.shown_at >= date_trunc('day', now() at time zone m.tz) at time zone m.tz)::int as vt,
             count(*)::int as v7
      from public.card_views cv
      where cv.shown_id = m.id and cv.counted and cv.shown_at >= now() - interval '7 days') v
    -- likes the member has not reviewed yet: no like back, no pass, no match, no block, liker still active
    cross join lateral (
      select count(*)::int as n from public.likes l
      where l.liked_id = m.id
        and not exists (select 1 from public.likes l2 where l2.liker_id = m.id and l2.liked_id = l.liker_id)
        and not exists (select 1 from public.passes ps where ps.passer_id = m.id and ps.passed_id = l.liker_id)
        and not exists (select 1 from public.matches mt where (mt.user1_id = m.id and mt.user2_id = l.liker_id) or (mt.user2_id = m.id and mt.user1_id = l.liker_id))
        and not exists (select 1 from public.blocks b where (b.blocker_id = m.id and b.blocked_id = l.liker_id) or (b.blocker_id = l.liker_id and b.blocked_id = m.id))
        and exists (select 1 from public.profiles lp where lp.id = l.liker_id and lp.account_status = 'active')) lw
    -- matches whose latest message (last 30 days) is from the other person
    cross join lateral (
      select count(*)::int as n
      from public.matches mt
      cross join lateral (select c.sender_id, c.created_at from public.chats c where c.match_id = mt.id order by c.created_at desc limit 1) lc
      where (mt.user1_id = m.id or mt.user2_id = m.id) and lc.sender_id <> m.id
        and lc.created_at > now() - make_interval(days => rp_days)) rw
    cross join lateral (select max(mt.created_at) as at from public.matches mt where mt.user1_id = m.id or mt.user2_id = m.id) lm
    cross join lateral (
      select (select count(*) from public.likes l where l.liker_id = m.id and l.created_at > coalesce(lm.at, '-infinity'::timestamptz))
           + (select count(*) from public.passes ps where ps.passer_id = m.id and ps.passed_at > coalesce(lm.at, '-infinity'::timestamptz)) as swipes) sw
    -- active days = days (member-local) with a real swipe or a message sent. App opens alone never count.
    cross join lateral (
      select count(distinct e.d) filter (where e.ts >= now() - interval '7 days')::int as d7,
             count(distinct e.d) filter (where e.ts > coalesce(lm.at, '-infinity'::timestamptz))::int as dm
      from (
        select l.created_at as ts, (l.created_at at time zone m.tz)::date as d from public.likes l
          where l.liker_id = m.id and l.created_at >= now() - make_interval(days => sw_days)
        union all
        select ps.passed_at, (ps.passed_at at time zone m.tz)::date from public.passes ps
          where ps.passer_id = m.id and ps.passed_at >= now() - make_interval(days => sw_days)
        union all
        select c.created_at, (c.created_at at time zone m.tz)::date from public.chats c
          where c.sender_id = m.id and c.created_at >= now() - make_interval(days => sw_days)) e) ev
    -- responsiveness: of the matches (last 60 days) where the other person wrote, the share the member answered within 48 h
    -- (a first message still inside its 48 h is not counted against the member yet)
    cross join lateral (
      select count(*) filter (where q.replied or q.first_at < now() - make_interval(hours => r_hours))::int as elig,
             count(*) filter (where q.replied)::int as replied
      from (
        select f.first_at,
               exists (select 1 from public.chats r where r.match_id = mt.id and r.sender_id = m.id
                         and r.created_at > f.first_at and r.created_at <= f.first_at + make_interval(hours => r_hours)) as replied
        from public.matches mt
        cross join lateral (select min(c.created_at) as first_at from public.chats c where c.match_id = mt.id and c.sender_id <> m.id) f
        where (mt.user1_id = m.id or mt.user2_id = m.id) and mt.created_at >= now() - interval '60 days' and f.first_at is not null) q) rs
    cross join lateral (
      select (select count(*) from public.likes l where l.liker_id = m.id and l.created_at >= now() - make_interval(days => sw_days))::int as likes30,
             (select count(*) from public.passes ps where ps.passer_id = m.id and ps.passed_at >= now() - make_interval(days => sw_days))::int as passes30,
             ((select count(*) from public.reported_chats rc where rc.reported_user_id = m.id and rc.status in ('upheld', 'resolved', 'actioned', 'confirmed'))
            + (select count(*) from public.reported_images ri where ri.reported_user_id = m.id and ri.status in ('upheld', 'resolved', 'actioned', 'confirmed')))::int as reports) cr
    cross join lateral (select count(*)::int as photos from (select 1 from public.user_images ui where ui.user_id = m.id and ui.is_approved = true and ui.image_order <> -1 limit 3) q) ph
    left join lateral (select s.last_active_at, s.comeback_until, s.overload_likes from public.member_stats s where s.member_id = m.id order by s.stat_date desc limit 1) prev on true
  ),
  scored as (
    select c.*,
           round(e_act * c.active_days_7d / 7.0, 2) as p_act,
           round(e_qual * ( (case when c.photos >= 3 then 7 else 0 end)
                          + (case when nullif(btrim(c.bio), '') is not null then 6 else 0 end)
                          + (case when ((nullif(btrim(c.fun_fact), '') is not null)::int + (nullif(btrim(c.perfect_first_date), '') is not null)::int
                                         + (nullif(btrim(c.last_googled), '') is not null)::int) >= 2 then 6 else 0 end)
                          + (case when coalesce(c.is_verified, false) then 6 else 0 end) ) / 25.0, 2) as p_qual,
           round(e_resp * case when c.resp_elig = 0 then 0.5 else c.resp_replied::numeric / c.resp_elig end, 2) as p_resp,
           round(e_cond * ( (case when c.reports = 0 then 8 else 0 end)
                          + (case when (c.likes30 + c.passes30) < lr_min or c.likes30::numeric / nullif(c.likes30 + c.passes30, 0) < lr_cap then 7 else 0 end) ) / 15.0, 2) as p_cond
    from calc c
  ),
  fin as (
    select s.*,
           least(100, greatest(0, round(s.p_act + s.p_qual + s.p_resp + s.p_cond)::int)) as score,
           (s.likes_waiting >= o_likes or (s.prev_ol and s.likes_waiting >= o_clear)) as ol_now,
           (case when s.prev_comeback > now() then s.prev_comeback
                 when s.prev_la is not null and s.la - s.prev_la >= make_interval(days => h_come_d) then s.la + make_interval(hours => h_come_h)
                 else null end) as comeback
    from scored s
  )
  select f.id, (now() at time zone f.tz)::date, f.gid, f.vt, f.v7, f.likes_waiting, f.replies_waiting, f.swipes_since_match::int,
         f.last_match_at, f.active_days_7d, f.score,
         -- 0-50 -> 0.7 + 0.006*score; 51-100 -> 1.0 + 0.01*(score-50)   (0 -> 0.7, 50 -> 1.0, 100 -> 1.5)
         (case when f.score <= 50 then e_min + (1.0 - e_min) / 50.0 * f.score else 1.0 + (e_max - 1.0) / 50.0 * (f.score - 50) end)::real,
         -- Help: ONE value, the higher of new-member (day 1/2/3 = 1.5/1.25/1.1, ends after 72 h) and comeback (1.25 for 24 h)
         greatest(
           case when extract(epoch from (now() - f.created_at)) / 3600.0 < h_new_h
                then coalesce((hp -> 'new_member' ->> (floor(extract(epoch from (now() - f.created_at)) / 86400.0))::int)::numeric, 1.0) else 1.0 end,
           case when f.comeback > now() then h_come else 1.0 end)::real,
         -- Overload: ONE value, the lower of 100+ unreviewed likes (0.5, until under 50) and 8+ replies waiting (0.3)
         least(case when f.ol_now then o_lm else 1.0 end, case when f.replies_waiting >= o_repl then o_rm else 1.0 end)::real,
         (f.swipes_since_match >= d_swipes or f.active_days_since_match >= d_days),
         f.la, f.comeback, f.ol_now,
         case when (f.likes30 + f.passes30) >= lr_min then (f.likes30::numeric / (f.likes30 + f.passes30))::real else null end,
         f.active_days_since_match, f.p_act, f.p_qual, f.p_resp, f.p_cond
  from fin f;
end;
$$;

-- refresh_member_stats(p_member): one row per member per (member-local) day, upserted. Null = every non-archived member (cron).
create or replace function public.refresh_member_stats(p_member uuid default null)
returns integer language plpgsql volatile security definer set search_path = '' as
$$
declare
  n int := 0;
begin
  insert into public.member_stats as ms (member_id, stat_date, group_id, views_today, views_7d, likes_waiting, replies_waiting, swipes_since_match,
        last_match_at, active_days_7d, effort_score, effort_mult, help_mult, overload_mult, dry_spell, computed_at, last_active_at,
        comeback_until, overload_likes, like_rate, active_days_since_match, effort_parts)
  select c.member_id, c.stat_date, c.group_id, c.views_today, c.views_7d, c.likes_waiting, c.replies_waiting, c.swipes_since_match,
         c.last_match_at, c.active_days_7d, c.effort_score, c.effort_mult, c.help_mult, c.overload_mult, c.dry_spell, now(), c.last_active_at,
         c.comeback_until, c.overload_likes, c.like_rate, c.active_days_since_match,
         jsonb_build_object('activity', c.p_act, 'quality', c.p_qual, 'responsiveness', c.p_resp, 'conduct', c.p_cond)
  from public.deck_member_core(p_member) c
  on conflict (member_id, stat_date) do update set
    group_id = excluded.group_id, views_today = excluded.views_today, views_7d = excluded.views_7d, likes_waiting = excluded.likes_waiting,
    replies_waiting = excluded.replies_waiting, swipes_since_match = excluded.swipes_since_match, last_match_at = excluded.last_match_at,
    active_days_7d = excluded.active_days_7d, effort_score = excluded.effort_score, effort_mult = excluded.effort_mult,
    help_mult = excluded.help_mult, overload_mult = excluded.overload_mult, dry_spell = excluded.dry_spell, computed_at = excluded.computed_at,
    last_active_at = excluded.last_active_at, comeback_until = excluded.comeback_until, overload_likes = excluded.overload_likes,
    like_rate = excluded.like_rate, active_days_since_match = excluded.active_days_since_match, effort_parts = excluded.effort_parts;
  get diagnostics n = row_count;

  if p_member is null then
    -- Archived members get ONE seed row (their last activity) so a later comeback after 14+ days away can be recognised.
    insert into public.member_stats (member_id, stat_date, group_id, last_active_at, computed_at)
    select p.id, (now() at time zone 'UTC')::date, public.deck_group_id(p), public.deck_last_active(p.id), now()
    from public.profiles p
    where p.is_archived and p.is_admin = false
      and not exists (select 1 from public.member_stats s where s.member_id = p.id)
    on conflict (member_id, stat_date) do nothing;
    -- old daily rows go (a dormant member's last row is kept: it carries last_active_at for comeback detection)
    delete from public.member_stats o where o.stat_date < (now() at time zone 'UTC')::date - 30
      and exists (select 1 from public.member_stats s2 where s2.member_id = o.member_id and s2.stat_date > o.stat_date);
  end if;

  perform public.deck_apply_need(p_member);
  return n;
end;
$$;


-- The effort score and its four parts for ONE member, from the same core as the stats row (the profile-strength meter calls this).
create or replace function public.deck_effort_parts(p_member uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as
$$
declare
  ef jsonb := public.deck_cfg('deck') -> 'effort';
  r record;
begin
  select * into r from public.deck_member_core(p_member) c limit 1;
  if r.member_id is null then return null; end if;
  return jsonb_build_object(
    'score', r.effort_score,
    'activity', jsonb_build_object('points', r.p_act, 'max', coalesce((ef ->> 'activity_pts')::numeric, 35)),
    'quality', jsonb_build_object('points', r.p_qual, 'max', coalesce((ef ->> 'quality_pts')::numeric, 25)),
    'responsiveness', jsonb_build_object('points', r.p_resp, 'max', coalesce((ef ->> 'responsiveness_pts')::numeric, 25)),
    'conduct', jsonb_build_object('points', r.p_cond, 'max', coalesce((ef ->> 'conduct_pts')::numeric, 15)));
end;
$$;

-- 2) Need (one value) and the below-floor flag, from the group's latest numbers --------------------------------------------------------
-- need_mult here is WITHOUT the floor part: 1.3 when the member is in a dry spell or has views this week under half the group median,
-- 0.8 when over twice the median, else 1.0 (1.3 beats 0.8). The floor part (below_floor) is a separate flag so the 'floor' switch
-- can turn it off on its own; get_discover_deck applies it.
create or replace function public.deck_apply_need(p_member uuid default null)
returns void language plpgsql volatile security definer set search_path = '' as
$$
declare
  cfg jsonb := public.deck_cfg('deck');
  nd  jsonb := cfg -> 'need';
  fl  jsonb := cfg -> 'floor';
  n_low  numeric := coalesce((nd ->> 'low')::numeric, 1.3);
  n_high numeric := coalesce((nd ->> 'high')::numeric, 0.8);
  n_dry  numeric := coalesce((nd ->> 'dry_spell')::numeric, 1.3);
  lo_share numeric := coalesce((nd ->> 'low_below_median_share')::numeric, 0.5);
  hi_share numeric := coalesce((nd ->> 'high_above_median_share')::numeric, 2.0);
  elig_h int := coalesce((fl ->> 'eligible_active_hours')::int, 72);
  d date := (now() at time zone 'UTC')::date;
begin
  update public.member_stats ms
  set need_mult = x.nm, below_floor = x.bf
  from (
    select s.member_id, s.stat_date,
           (case when s.dry_spell then n_dry
                 when g.median_views_7d > 0 and s.views_7d < lo_share * g.median_views_7d then n_low
                 when g.median_views_7d > 0 and s.views_7d > hi_share * g.median_views_7d then n_high
                 else 1.0 end)::real as nm,
           coalesce(e.ok and g.floor > 0
                    and s.views_7d < g.floor * least(7, greatest(1, ceil(extract(epoch from (now() - p.created_at)) / 86400.0))), false) as bf
    from public.member_stats s
    join public.profiles p on p.id = s.member_id
    left join lateral (select gs.median_views_7d, gs.floor from public.group_stats gs where gs.group_id = s.group_id order by gs.stat_date desc limit 1) g on true
    cross join lateral (
      select (p.account_status = 'active' and p.is_admin = false and p.is_archived = false
              and s.last_active_at >= now() - make_interval(hours => elig_h)
              and exists (select 1 from public.user_images ui where ui.user_id = s.member_id and ui.is_approved = true and ui.image_order <> -1)) as ok) e
    where s.stat_date >= d - 1 and (p_member is null or s.member_id = p_member)
  ) x
  where ms.member_id = x.member_id and ms.stat_date = x.stat_date;
end;
$$;

-- 3) refresh_group_stats(): per group, the daily view floor and the capacity check ---------------------------------------------------------
-- Floor = min(20, 0.4 * the group's average daily views), counted over ELIGIBLE people only (active in the last 72 h, 1+ approved photo,
-- not archived / paused / banned). Capacity check: the views needed to lift everyone to the floor (floor_shortfall, views a day) against the
-- group's total views a day; over the Fair-share share (16%) three days in a row -> the group's floor is lowered by 2 and needs_alert is set
-- on that day's row (floor_adjust is the running total lowered so far). Fewer than 100 eligible people -> small_pool.
create or replace function public.refresh_group_stats()
returns integer language plpgsql volatile security definer set search_path = '' as
$$
declare
  fl jsonb := public.deck_cfg('deck') -> 'floor';
  f_max numeric := coalesce((fl ->> 'max_views')::numeric, 20);
  f_share numeric := coalesce((fl ->> 'share_of_local_average')::numeric, 0.4);
  elig_h int := coalesce((fl ->> 'eligible_active_hours')::int, 72);
  cap numeric := coalesce((fl ->> 'capacity_share')::numeric, 0.16);
  lower_by int := coalesce((fl ->> 'lower_by')::int, 2);
  min_pool int := coalesce((fl ->> 'min_pool')::int, 100);
  d date := (now() at time zone 'UTC')::date;
  n int := 0;
begin
  with pop as (
    select distinct on (s.member_id) s.member_id, s.group_id as gid, s.views_7d
    from public.member_stats s
    join public.profiles p on p.id = s.member_id
    where s.stat_date >= d - 1 and s.group_id is not null
      and p.account_status = 'active' and p.is_admin = false and p.is_archived = false
      and s.last_active_at >= now() - make_interval(hours => elig_h)
      and exists (select 1 from public.user_images ui where ui.user_id = p.id and ui.is_approved = true and ui.image_order <> -1)
    order by s.member_id, s.stat_date desc
  ),
  agg as (
    select gid, count(*)::int as n, (sum(views_7d) / 7.0 / count(*))::numeric as avg_daily,
           percentile_cont(0.5) within group (order by views_7d) as med
    from pop group by gid
  ),
  prior as (
    select distinct on (g.group_id) g.group_id, g.floor_adjust from public.group_stats g where g.stat_date < d order by g.group_id, g.stat_date desc
  ),
  base as (
    select a.*, coalesce(pr.floor_adjust, 0) as adj0, least(f_max, f_share * a.avg_daily) as raw_floor
    from agg a left join prior pr on pr.group_id = a.gid
  ),
  short as (
    select b.gid,
           sum(greatest(0, greatest(0, b.raw_floor - b.adj0) - p.views_7d / 7.0)) as shortfall,
           sum(p.views_7d / 7.0) as total
    from base b join pop p on p.gid = b.gid group by b.gid
  ),
  hist as (
    select g.group_id, count(*) as c, bool_and(g.over_capacity and not g.needs_alert) as ok2
    from public.group_stats g where g.stat_date in (d - 1, d - 2) group by g.group_id
  ),
  fin as (
    select b.gid, b.n, b.avg_daily, b.med, b.raw_floor, b.adj0, sh.shortfall, sh.total,
           (sh.total > 0 and sh.shortfall > cap * sh.total) as over_cap,
           coalesce(h.c = 2 and h.ok2, false) as streak
    from base b join short sh on sh.gid = b.gid left join hist h on h.group_id = b.gid
  )
  insert into public.group_stats (group_id, stat_date, members, avg_daily_views, median_views_7d, floor, floor_shortfall, floor_adjust,
                                  needs_alert, over_capacity, small_pool)
  select f.gid, d, f.n, f.avg_daily, f.med,
         greatest(0, f.raw_floor - (f.adj0 + case when f.over_cap and f.streak then lower_by else 0 end)),
         coalesce(f.shortfall, 0),
         f.adj0 + case when f.over_cap and f.streak then lower_by else 0 end,
         (f.over_cap and f.streak), f.over_cap, f.n < min_pool
  from fin f
  on conflict (group_id, stat_date) do update set
    members = excluded.members, avg_daily_views = excluded.avg_daily_views, median_views_7d = excluded.median_views_7d, floor = excluded.floor,
    floor_shortfall = excluded.floor_shortfall, floor_adjust = excluded.floor_adjust, needs_alert = excluded.needs_alert,
    over_capacity = excluded.over_capacity, small_pool = excluded.small_pool;
  get diagnostics n = row_count;

  perform public.deck_apply_need(null);
  delete from public.group_stats where stat_date < d - 60;
  return n;
end;
$$;

do $$
declare f text;
begin
  foreach f in array array['public.deck_member_core(uuid)', 'public.refresh_member_stats(uuid)', 'public.deck_effort_parts(uuid)', 'public.deck_apply_need(uuid)', 'public.refresh_group_stats()']
  loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
  end loop;
end $$;

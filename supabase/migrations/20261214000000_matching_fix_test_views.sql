-- Matching & visibility - fix 1 (live tests): test accounts' card views no longer count toward real members' stats.
-- deck_member_core is the one place views_today / views_7d are counted (member_stats -> Need, Fair share 'seen least', the view floor and the
-- group stats all read member_stats). A view is counted unless it was logged by a TEST account for a member who is not a test account.
-- Idempotent (create or replace); the next refresh_member_stats run applies it.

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
           public.deck_last_active(p.id) as la,
           public.is_test_member(p.id) as tm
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
      where cv.shown_id = m.id and cv.counted and cv.shown_at >= now() - interval '7 days'
        -- a TEST account's view of a REAL member never counts toward that member's numbers (views_today, views_7d, Need, Fair share, floor)
        and (not cv.is_test or m.tm)) v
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

revoke all on function public.deck_member_core(uuid) from public, anon, authenticated;

-- Matching & visibility, WP-A2 part 2: DRIP PICK (one mutual pick a day).
--
-- README
--  * run_drip_pick(p_now, p_only_users) runs from cron every 15 minutes. Pool of a run = members whose LOCAL time (profiles.timezone,
--    else the country default, else UTC) is in the deck_config 'drip_pick'.hour_local hour (19) and who have no pick today, are active
--    in the last 48 h, not paused (account_status = 'active'), not overloaded (matching_is_overloaded), not archived/admin, have an
--    approved photo, and have the 'drip_pick' layer on (matching_enabled). Nobody outside the pool is paired in that run, so both
--    people always get their pick at the same moment.
--  * Lists: each member's top `list_size` (20) by MutualFit from public.candidate_cache, no Boost, no paid priority, no multipliers.
--    A pair is acceptable only if (hard rules, both directions): each is entitled to the other's country (entitled_country_codes),
--    gender preference both ways, age range both ways, distance only inside the home country (each member's own max distance),
--    not in the other's queue_hidden_ids (blocks, past likes/passes, matches, cooldowns, hellos), never picked together before,
--    and MutualFit >= `min_fit` (0.30) from both caches. Both must also list each other in their top 20.
--  * Pairing: Gale-Shapley. The pool is split into two sides by a per-day hash of the member id (so every pair has a chance over
--    time); the side that proposes alternates by day-of-year parity (UTC date of p_now) and is recorded in proposer_side
--    ('a' = member_a proposed, member_a = the hash-side-0 member). At most one pick each; unmatched members get nothing (never
--    filler).
--  * Cross-timezone: members whose clock is NOT in the 19:00 hour (same country as a member who is, no pick in the last 20 h, active,
--    eligible) can be paired by that run, always together with a member who is in the hour (deck_config drip_pick.cross_timezone,
--    default true; at most max_partners = 1000 extra members per run). They see the pick when they next open the app.
--  * Lifetime: 24 h (expires_at); run_drip_pick first marks expired picks. get_my_drip_pick() hides a pick once the member has
--    acted on it or the other person is no longer visible to them.
--  * drip_pick_record_outcome(uid, target, kind) runs from AFTER triggers on likes and passes (every path: Discover, Circle batches,
--    direct inserts) and is also called by discover_swipe; it is idempotent: a pass by either ends it, a like by one side sets
--    liked_by_a/liked_by_b, the second like (or an already existing like from the other person) sets 'matched'.
--  ROLLBACK: select cron.unschedule('run-drip-pick'); drop the functions below (the table is the foundation's).

alter table public.drip_picks add column if not exists outcome_at timestamptz;
alter table public.drip_picks add column if not exists matched_at timestamptz;
create index if not exists drip_picks_member_a_idx on public.drip_picks (member_a, created_at desc);
create index if not exists drip_picks_member_b_idx on public.drip_picks (member_b, created_at desc);

-- 1) Gale-Shapley on explicit lists -----------------------------------------------------------------------------------------------
-- p_edges: [{"p":uuid,"r":uuid,"pr":int,"rr":int}, ...] one row per ACCEPTABLE (proposer, receiver) pair; pr = how the proposer ranks the
-- receiver (1 = best), rr = how the receiver ranks the proposer. Returns the stable matching (proposer-optimal).
create or replace function public.drip_pick_stable_match(p_edges jsonb)
returns table (proposer uuid, receiver uuid, proposer_rank int, receiver_rank int)
language plpgsql security definer set search_path = '' as
$$
begin
  drop table if exists pg_temp._gs_edges;
  drop table if exists pg_temp._gs_hold;
  drop table if exists pg_temp._gs_prop;
  create temp table _gs_edges (p uuid not null, r uuid not null, pr int not null, rr int not null, tried boolean not null default false,
                               primary key (p, r)) on commit drop;
  create temp table _gs_hold (r uuid primary key, p uuid not null, rr int not null) on commit drop;
  create temp table _gs_prop (p uuid primary key, r uuid not null, rr int not null) on commit drop;

  insert into _gs_edges (p, r, pr, rr)
  select (e->>'p')::uuid, (e->>'r')::uuid, (e->>'pr')::int, (e->>'rr')::int from jsonb_array_elements(coalesce(p_edges, '[]'::jsonb)) e
  on conflict do nothing;

  loop
    truncate _gs_prop;
    -- every free proposer proposes to the next receiver on their list
    insert into _gs_prop (p, r, rr)
    select distinct on (e.p) e.p, e.r, e.rr
    from _gs_edges e
    where not e.tried and not exists (select 1 from _gs_hold h where h.p = e.p)
    order by e.p, e.pr;
    exit when not exists (select 1 from _gs_prop);

    update _gs_edges e set tried = true from _gs_prop q where e.p = q.p and e.r = q.r;

    -- each receiver keeps the best of (who they hold, who just asked)
    insert into _gs_hold (r, p, rr)
    select b.r, b.p, b.rr
    from (select distinct on (u.r) u.r, u.p, u.rr
          from (select q.r, q.p, q.rr from _gs_prop q
                union all
                select h.r, h.p, h.rr from _gs_hold h where h.r in (select q.r from _gs_prop q)) u
          order by u.r, u.rr) b
    on conflict (r) do update set p = excluded.p, rr = excluded.rr;
  end loop;

  return query
  select h.p, h.r, e.pr, h.rr from _gs_hold h join _gs_edges e on e.p = h.p and e.r = h.r;
end;
$$;

-- 2) The daily run ----------------------------------------------------------------------------------------------------------------
create or replace function public.run_drip_pick(p_now timestamptz default now(), p_only_users uuid[] default null)
returns jsonb language plpgsql security definer set search_path = '' as
$$
declare
  cfg jsonb := coalesce(public.deck_cfg('drip_pick'), '{}'::jsonb);
  v_hour int := coalesce((cfg->>'hour_local')::int, 19);
  v_list int := coalesce((cfg->>'list_size')::int, 20);
  v_min numeric := coalesce((cfg->>'min_fit')::numeric, 0.30);
  v_active_h int := coalesce((cfg->>'active_hours')::int, 48);
  v_exp_h int := coalesce((cfg->>'expires_hours')::int, 24);
  v_cross boolean := coalesce((cfg->>'cross_timezone')::boolean, true);
  v_max_partners int := coalesce((cfg->>'max_partners')::int, 1000);
  v_prop int := (extract(doy from (p_now at time zone 'UTC'))::int) % 2;   -- the side (0/1) that proposes today
  v_day text := to_char(p_now at time zone 'UTC', 'YYYY-MM-DD');
  v_expired int;
  v_pool int;
  v_edges jsonb;
  v_n_edges int := 0;
  v_picks int := 0;
  v_pass int;
  v_pass_edges int;
  v_pass_picks int;
  v_marked int;
  v_rec record;
  v_refreshed int := 0;
begin
  if not pg_try_advisory_xact_lock(hashtextextended('run_drip_pick', 0)) then
    return jsonb_build_object('skipped', 'locked');
  end if;

  -- 24 h is up: whatever was not settled is over
  update public.drip_picks set outcome = 'expired', outcome_at = p_now
   where outcome in ('open', 'liked_by_a', 'liked_by_b') and expires_at <= p_now;
  get diagnostics v_expired = row_count;

  drop table if exists pg_temp._dp_pool;
  drop table if exists pg_temp._dp_dir;
  drop table if exists pg_temp._dp_rank;
  drop table if exists pg_temp._dp_mut;
  drop table if exists pg_temp._dp_edge;
  create temp table _dp_pool (
    id uuid primary key, cc text, gender text, pref text, age int, min_age int, max_age int, lat numeric, lon numeric,
    maxkm numeric, ent text[], hidden uuid[], side int, tz text, pdate date, done boolean not null default false, anchor boolean not null default true
  ) on commit drop;

  -- the pool
  insert into _dp_pool (id, cc, gender, pref, age, min_age, max_age, lat, lon, maxkm, ent, side, pdate)
  select p.id, upper(btrim(p.country_code)), lower(btrim(coalesce(p.gender, ''))),
         lower(btrim(coalesce(p.preference, 'everyone'))),
         extract(year from age((p_now at time zone 'UTC')::date, p.date_of_birth))::int,
         greatest(coalesce(nullif(p.min_age, 0), 18), 18), coalesce(nullif(p.max_age, 0), 99),
         p.latitude, p.longitude,
         least(greatest(coalesce(p.max_distance::numeric, p.distance_preference::numeric, 50), 1), 5000),
         public.entitled_country_codes(p.id),
         (abs(hashtextextended(p.id::text || ':' || v_day, 11)) % 2)::int,
         public.matching_local_date(p.timezone, p.country_code, p_now)
  from public.profiles p
  where p.account_status = 'active' and p.is_admin is not true and coalesce(p.is_archived, false) = false
    and p.date_of_birth is not null and nullif(btrim(coalesce(p.country_code, '')), '') is not null
    and nullif(btrim(coalesce(p.first_name, '')), '') is not null
    and (p_only_users is null or p.id = any(p_only_users))
    and public.matching_local_hour(p.timezone, p.country_code, p_now) = v_hour
    and public.matching_enabled(p.id, 'drip_pick')
    and exists (select 1 from public.user_images ui where ui.user_id = p.id and ui.is_approved = true and ui.image_order <> -1)
    and public.user_last_active_at(p.id) >= p_now - make_interval(hours => v_active_h)
    and not exists (select 1 from public.drip_picks d
                    where (d.member_a = p.id or d.member_b = p.id)
                      and (d.pick_date = public.matching_local_date(p.timezone, p.country_code, p_now)
                           or d.created_at > p_now - interval '20 hours'));

  -- partners: same-country members whose own clock is NOT in the 19:00 hour (never paired with each other, only with an anchor)
  insert into _dp_pool (id, cc, gender, pref, age, min_age, max_age, lat, lon, maxkm, ent, side, pdate, anchor)
  select p.id, upper(btrim(p.country_code)), lower(btrim(coalesce(p.gender, ''))),
         lower(btrim(coalesce(p.preference, 'everyone'))),
         extract(year from age((p_now at time zone 'UTC')::date, p.date_of_birth))::int,
         greatest(coalesce(nullif(p.min_age, 0), 18), 18), coalesce(nullif(p.max_age, 0), 99),
         p.latitude, p.longitude,
         least(greatest(coalesce(p.max_distance::numeric, p.distance_preference::numeric, 50), 1), 5000),
         public.entitled_country_codes(p.id),
         (abs(hashtextextended(p.id::text || ':' || v_day, 11)) % 2)::int,
         public.matching_local_date(p.timezone, p.country_code, p_now), false
  from public.profiles p
  where p.account_status = 'active' and p.is_admin is not true and coalesce(p.is_archived, false) = false
    and p.date_of_birth is not null and nullif(btrim(coalesce(p.country_code, '')), '') is not null
    and nullif(btrim(coalesce(p.first_name, '')), '') is not null
    and (p_only_users is null or p.id = any(p_only_users))
    and v_cross
    and public.matching_local_hour(p.timezone, p.country_code, p_now) <> v_hour
    and upper(btrim(p.country_code)) in (select a.cc from _dp_pool a)
    and public.matching_enabled(p.id, 'drip_pick')
    and exists (select 1 from public.user_images ui where ui.user_id = p.id and ui.is_approved = true and ui.image_order <> -1)
    and public.user_last_active_at(p.id) >= p_now - make_interval(hours => v_active_h)
    and not exists (select 1 from public.drip_picks d
                    where (d.member_a = p.id or d.member_b = p.id)
                      and (d.pick_date = public.matching_local_date(p.timezone, p.country_code, p_now)
                           or d.created_at > p_now - interval '20 hours'))
  limit v_max_partners;

  delete from _dp_pool pp where public.matching_is_overloaded(pp.id);
  select count(*) into v_pool from _dp_pool;

  -- members with no candidate list yet get one now (the deck builder's refresh, when it exists); bounded per run
  if to_regprocedure('public.refresh_candidate_cache(uuid)') is not null then
    for v_rec in select pp.id from _dp_pool pp
             where not exists (select 1 from public.candidate_cache cc where cc.viewer_id = pp.id)
             limit 200 loop
      begin
        execute 'select public.refresh_candidate_cache($1)' using v_rec.id;
        v_refreshed := v_refreshed + 1;
      exception when others then
        raise warning 'run_drip_pick: refresh_candidate_cache(%) failed: %', v_rec.id, sqlerrm;
      end;
    end loop;
  end if;

  update _dp_pool pp set hidden = public.queue_hidden_ids(pp.id);

  -- who may see whom (hard rules, one direction), with the viewer's own MutualFit
  create temp table _dp_dir on commit drop as
  select x.id as x, y.id as y, c.mutual_fit::numeric as fit
  from public.candidate_cache c
  join _dp_pool x on x.id = c.viewer_id
  join _dp_pool y on y.id = c.candidate_id
  where c.mutual_fit >= v_min
    and (x.anchor or y.anchor) and ((x.anchor and y.anchor) or x.cc = y.cc)          -- a partner outside the 19:00 hour only pairs inside the same country
    and y.cc = any (x.ent)                                                             -- COUNTRY: x may see y's country
    and (x.pref in ('everyone', 'both', '') or y.gender = x.pref)                      -- gender setting of x
    and y.age between x.min_age and x.max_age                                         -- age setting of x
    and (x.cc <> y.cc or x.lat is null or x.lon is null or y.lat is null or y.lon is null
         or public.calculate_distance(x.lat, x.lon, y.lat, y.lon) <= x.maxkm)        -- distance: home country only
    and not (y.id = any (x.hidden))                                                    -- blocks, past swipes, matches, cooldowns, hellos
    and not exists (select 1 from public.drip_picks d                                  -- never the same pair twice
                    where least(d.member_a, d.member_b) = least(x.id, y.id) and greatest(d.member_a, d.member_b) = greatest(x.id, y.id));

  -- acceptable in BOTH directions
  create temp table _dp_mut on commit drop as
  select m.x, m.y, m.fit from _dp_dir m join _dp_dir r on r.x = m.y and r.y = m.x;

  create temp table _dp_rank (x uuid, y uuid, fit numeric, rk bigint) on commit drop;
  create temp table _dp_edge (pass int, p uuid, r uuid, pr int, rr int, fit real) on commit drop;

  -- Up to 3 passes. Each pass splits the members still without a pick into two sides (new hash each pass) and runs Gale-Shapley
  -- across the sides, so a pair that happened to land on the same side in pass 1 gets another chance in pass 2/3. Stability
  -- (no blocking pair) holds inside a pass; later passes only pair people nobody picked earlier.
  for v_pass in 0 .. 2 loop
    update _dp_pool pp set side = (abs(hashtextextended(pp.id::text || ':' || v_day || ':' || v_pass, 11)) % 2)::int where not pp.done;

    truncate _dp_rank;
    insert into _dp_rank
    select m.x, m.y, m.fit, row_number() over (partition by m.x order by m.fit desc, m.y)
    from _dp_mut m
    join _dp_pool px on px.id = m.x and not px.done
    join _dp_pool py on py.id = m.y and not py.done and py.side <> px.side;

    insert into _dp_edge (pass, p, r, pr, rr, fit)
    select v_pass, a.x, a.y, a.rk::int, b.rk::int, least(a.fit, b.fit)::real
    from _dp_rank a
    join _dp_rank b on b.x = a.y and b.y = a.x
    join _dp_pool px on px.id = a.x
    where px.side = v_prop and a.rk <= v_list and b.rk <= v_list;

    select coalesce(jsonb_agg(jsonb_build_object('p', e.p, 'r', e.r, 'pr', e.pr, 'rr', e.rr)), '[]'::jsonb), count(*)::int
      into v_edges, v_pass_edges from _dp_edge e where e.pass = v_pass;
    v_n_edges := v_n_edges + v_pass_edges;
    continue when v_pass_edges = 0;

    with pairs as (
      select s.proposer, s.receiver, e.fit
      from public.drip_pick_stable_match(v_edges) s
      join _dp_edge e on e.pass = v_pass and e.p = s.proposer and e.r = s.receiver
    ), ins as (
      insert into public.drip_picks (pick_date, member_a, member_b, mutual_fit, proposer_side, outcome, expires_at, created_at)
      select pa.pdate,
             case when pp.side = 0 then pr.proposer else pr.receiver end,   -- member_a = the side-0 member of this pass
             case when pp.side = 0 then pr.receiver else pr.proposer end,
             pr.fit,
             case when v_prop = 0 then 'a' else 'b' end,
             'open', p_now + make_interval(hours => v_exp_h), p_now
      from pairs pr
      join _dp_pool pp on pp.id = pr.proposer
      join _dp_pool pa on pa.id = case when pp.side = 0 then pr.proposer else pr.receiver end
      on conflict do nothing
      returning member_a, member_b
    ), mark as (
      update _dp_pool q set done = true from ins where q.id in (ins.member_a, ins.member_b) returning 1
    )
    select (select count(*) from ins), (select count(*) from mark) into v_pass_picks, v_marked;
    v_picks := v_picks + v_pass_picks;
  end loop;

  return jsonb_build_object('pool', v_pool, 'edges', v_n_edges, 'picks', v_picks, 'expired', v_expired,
                            'proposer_side', v_prop, 'refreshed', v_refreshed);
end;
$$;

-- 3) What the app reads -----------------------------------------------------------------------------------------------------------
create or replace function public.matching_my_drip_pick(p_uid uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as
$$
declare
  d public.drip_picks;
  v_other uuid;
  me public.profiles;
  o public.profiles;
  v_dist numeric;
begin
  if p_uid is null or not public.matching_enabled(p_uid, 'drip_pick') then return null; end if;
  select * into d from public.drip_picks dp
  where (dp.member_a = p_uid or dp.member_b = p_uid)
    and dp.outcome in ('open', 'liked_by_a', 'liked_by_b') and dp.expires_at > now()
  order by dp.created_at desc limit 1;
  if not found then return null; end if;

  -- the pick I already acted on is gone for me
  if (d.member_a = p_uid and d.outcome = 'liked_by_a') or (d.member_b = p_uid and d.outcome = 'liked_by_b') then return null; end if;

  v_other := case when d.member_a = p_uid then d.member_b else d.member_a end;
  select * into me from public.profiles where id = p_uid;
  select * into o from public.profiles where id = v_other;
  if me.id is null or o.id is null or o.account_status <> 'active' or me.account_status <> 'active' then return null; end if;
  -- blocked / already liked, passed or matched: not shown
  if v_other = any (public.queue_hidden_ids(p_uid)) then return null; end if;
  if not (upper(btrim(coalesce(o.country_code, ''))) = any (public.entitled_country_codes(p_uid))) then return null; end if;

  if upper(btrim(me.country_code)) = upper(btrim(o.country_code))
     and me.latitude is not null and me.longitude is not null and o.latitude is not null and o.longitude is not null then
    v_dist := round(public.calculate_distance(me.latitude, me.longitude, o.latitude, o.longitude), 1);
  end if;

  return jsonb_build_object(
    'id', d.id, 'expires_at', d.expires_at, 'mutual_fit', d.mutual_fit, 'state', 'open',
    'profile', public.matching_safe_profile(o),
    'images', public.matching_card_images(v_other, 3),
    'distance_km', v_dist,
    'reason', public.matching_card_reason(me, o));
end;
$$;

create or replace function public.get_my_drip_pick()
returns jsonb language sql stable security definer set search_path = '' as
$$ select public.matching_my_drip_pick(auth.uid()) $$;

-- 4) Outcomes (called by discover_swipe; not callable by members) -------------------------------------------------------------------
create or replace function public.drip_pick_record_outcome(p_uid uuid, p_target uuid, p_kind text)
returns text language plpgsql security definer set search_path = '' as
$$
declare
  d public.drip_picks;
  v_new text;
  v_other_liked boolean;
begin
  if p_uid is null or p_target is null or p_uid = p_target or p_kind not in ('like', 'pass') then return null; end if;
  -- cheap early exit: only a still-open pick for exactly this pair matters (pair expression index)
  select * into d from public.drip_picks dp
  where least(dp.member_a, dp.member_b) = least(p_uid, p_target) and greatest(dp.member_a, dp.member_b) = greatest(p_uid, p_target)
    and dp.outcome in ('open', 'liked_by_a', 'liked_by_b')
  limit 1
  for update;
  if not found then return null; end if;

  if p_kind = 'pass' then
    v_new := 'passed';                                     -- a pass by either ends it
  else
    select exists (select 1 from public.likes l where l.liker_id = p_target and l.liked_id = p_uid) into v_other_liked;
    if v_other_liked
       or (p_uid = d.member_a and d.outcome = 'liked_by_b') or (p_uid = d.member_b and d.outcome = 'liked_by_a') then
      v_new := 'matched';
    else
      v_new := case when p_uid = d.member_a then 'liked_by_a' else 'liked_by_b' end;
    end if;
  end if;

  -- idempotent: calling twice (the deck's swipe function AND the table triggers) changes nothing the second time
  if v_new is distinct from d.outcome then
    update public.drip_picks
       set outcome = v_new, outcome_at = now(), matched_at = case when v_new = 'matched' then now() else matched_at end
     where id = d.id;
  end if;
  return v_new;
end;
$$;

-- Every like / pass path (Discover, Circle batches, direct inserts) records the outcome through these triggers; a failure here can
-- never fail the like or the pass.
create or replace function public.drip_pick_on_like()
returns trigger language plpgsql security definer set search_path = '' as
$$
begin
  begin
    perform public.drip_pick_record_outcome(new.liker_id, new.liked_id, 'like');
  exception when others then
    raise warning 'drip_pick_on_like: %', sqlerrm;
  end;
  return null;
end;
$$;

create or replace function public.drip_pick_on_pass()
returns trigger language plpgsql security definer set search_path = '' as
$$
begin
  begin
    perform public.drip_pick_record_outcome(new.passer_id, new.passed_id, 'pass');
  exception when others then
    raise warning 'drip_pick_on_pass: %', sqlerrm;
  end;
  return null;
end;
$$;

drop trigger if exists drip_pick_on_like on public.likes;
create trigger drip_pick_on_like after insert on public.likes for each row execute function public.drip_pick_on_like();
drop trigger if exists drip_pick_on_pass_ins on public.passes;
create trigger drip_pick_on_pass_ins after insert on public.passes for each row execute function public.drip_pick_on_pass();
drop trigger if exists drip_pick_on_pass_upd on public.passes;
create trigger drip_pick_on_pass_upd after update of passed_at on public.passes for each row execute function public.drip_pick_on_pass();

-- 5) Who may call what ----------------------------------------------------------------------------------------------------------
revoke all on function public.drip_pick_stable_match(jsonb) from public, anon, authenticated;
revoke all on function public.run_drip_pick(timestamptz, uuid[]) from public, anon, authenticated;
revoke all on function public.matching_my_drip_pick(uuid) from public, anon, authenticated;
revoke all on function public.drip_pick_record_outcome(uuid, uuid, text) from public, anon, authenticated;
revoke all on function public.drip_pick_on_like() from public, anon, authenticated;
revoke all on function public.drip_pick_on_pass() from public, anon, authenticated;
revoke all on function public.get_my_drip_pick() from public, anon;
grant execute on function public.get_my_drip_pick() to authenticated;

-- 6) Schedule: every 15 minutes (a no-op unless the 'drip_pick' layer is on for someone whose local clock is in the 19:00 hour) -------
do $$
begin
  if to_regnamespace('cron') is not null and to_regprocedure('cron.schedule(text,text,text)') is not null then
    perform cron.unschedule(j.jobid) from cron.job j where j.jobname = 'run-drip-pick';
    perform cron.schedule('run-drip-pick', '*/15 * * * *', 'select public.run_drip_pick();');
  end if;
end $$;

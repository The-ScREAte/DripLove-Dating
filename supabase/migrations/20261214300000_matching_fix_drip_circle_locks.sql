-- Matching & visibility - fixes from the UI tests.
--  1. The viewer's open Drip Pick partner is exempt from the Circle-reserved exclusion in deck_eligible (all other hard rules still apply).
--  2. Deadlock: the two stats batch jobs now take turns (advisory lock) and upsert in key order; a viewer's lazy stats refresh ignores lock /
--     deadlock errors (keeps the existing row); get_discover_deck runs with a 150 ms lock_timeout so a user-facing call never waits on a job.
-- Idempotent (create or replace).

create or replace function public.deck_eligible(
  p_viewer uuid, p_ids uuid[] default null,
  p_lat double precision default null, p_lon double precision default null, p_radius_km double precision default null,
  p_archived boolean default false)
returns table (candidate_id uuid, distance_km double precision, last_active timestamptz)
language plpgsql stable security definer set search_path = '' as
$$
declare
  v public.profiles%rowtype;
  v_codes text[];
  v_home text;
  v_genders text[];
  v_gender text;
  v_min int;
  v_max int;
  v_r double precision;
  v_lat double precision;
  v_lon double precision;
  v_ex uuid[];
  v_cut timestamptz;
begin
  select * into v from public.profiles where id = p_viewer;
  if not found then return; end if;

  v_codes := coalesce(public.entitled_country_codes(p_viewer), '{}'::text[]);
  if cardinality(v_codes) = 0 then return; end if;            -- fail closed: no country, nobody
  v_home := v_codes[1];                                        -- entitled_country_codes lists the home country first

  v_genders := case lower(btrim(coalesce(v.preference, 'everyone')))
                 when 'male' then array['male'] when 'female' then array['female'] else array['male', 'female', 'other'] end;
  v_gender := lower(btrim(coalesce(v.gender, '')));
  v_min := coalesce(nullif(v.min_age, 0), 18);
  v_max := coalesce(nullif(v.max_age, 0), 99);
  v_r := coalesce(p_radius_km, v.max_distance::double precision, v.distance_preference::double precision, 50);
  if v_r <= 0 then v_r := 50; end if;
  v_r := least(v_r, 5000);                                     -- same ceiling free and premium have in the app
  v_lat := coalesce(p_lat, v.latitude::double precision);
  v_lon := coalesce(p_lon, v.longitude::double precision);
  v_cut := now() - make_interval(days => coalesce((public.deck_cfg('deck') ->> 'active_days')::int, 14));

  -- people held in Circle's rows are left to Circle, EXCEPT the viewer's open Drip Pick partner (shown on card 1); every other rule still applies
  v_ex := public.queue_hidden_ids(p_viewer)
          || coalesce((select array_agg(x) from public.circle_row_batches b, unnest(b.profile_ids) x
                       where b.user_id = p_viewer
                         and x is distinct from (select case when dp.member_a = p_viewer then dp.member_b else dp.member_a end
                                                 from public.drip_picks dp
                                                 where dp.expires_at > now()
                                                   and ((dp.member_a = p_viewer or dp.member_b = p_viewer) and dp.outcome = 'open'
                                                        or (dp.outcome = 'liked_by_a' and dp.member_b = p_viewer)
                                                        or (dp.outcome = 'liked_by_b' and dp.member_a = p_viewer))
                                                 order by dp.created_at desc limit 1)), '{}'::uuid[]);

  return query
  select o.id, o.dist, o.la
  from (
    select m.id, m.dist,
           case when p_archived then null else
             coalesce(greatest(m.last_login_at, m.last_app_open_at,
                               (select max(l.created_at) from public.likes l where l.liker_id = m.id),
                               (select max(ps.passed_at) from public.passes ps where ps.passer_id = m.id),
                               (select max(ch.created_at) from public.chats ch where ch.sender_id = m.id)),
                      m.created_at) end as la
    from (
      select c.id, c.last_login_at, c.last_app_open_at, c.created_at,
             public.deck_distance_km(v_lat, v_lon, c.latitude::double precision, c.longitude::double precision) as dist,
             upper(btrim(c.country_code)) as cc
      from public.profiles c
      where c.id <> p_viewer
        and (p_ids is null or c.id in (select unnest(p_ids)))
        and c.account_status = 'active' and c.is_admin = false and c.is_archived = p_archived
        and upper(btrim(c.country_code)) = any (v_codes)
        and c.gender = any (v_genders)
        and c.date_of_birth is not null
        and extract(year from age(current_date, c.date_of_birth)) between v_min and v_max
        and ( coalesce(nullif(lower(btrim(c.preference)), ''), 'everyone') in ('everyone', 'both')
              or v_gender = '' or lower(btrim(c.preference)) = v_gender )
        and not exists (select 1 from unnest(v_ex) e where e = c.id)
    ) m
    -- distance applies to the home country only; people without coordinates (either side) pass, as in the app
    where m.cc <> v_home or m.dist is null or m.dist <= v_r
  ) o
  where p_archived or o.la >= v_cut;
end;
$$;

create or replace function public.refresh_member_stats(p_member uuid default null)
returns integer language plpgsql volatile security definer set search_path = '' as
$$
declare
  n int := 0;
begin
  -- the two batch jobs (member stats / group stats) take turns, so their row locks can never cross
  if p_member is null then perform pg_advisory_xact_lock(hashtextextended('matching_stats_batch', 0)); end if;
  insert into public.member_stats as ms (member_id, stat_date, group_id, views_today, views_7d, likes_waiting, replies_waiting, swipes_since_match,
        last_match_at, active_days_7d, effort_score, effort_mult, help_mult, overload_mult, dry_spell, computed_at, last_active_at,
        comeback_until, overload_likes, like_rate, active_days_since_match, effort_parts)
  select c.member_id, c.stat_date, c.group_id, c.views_today, c.views_7d, c.likes_waiting, c.replies_waiting, c.swipes_since_match,
         c.last_match_at, c.active_days_7d, c.effort_score, c.effort_mult, c.help_mult, c.overload_mult, c.dry_spell, now(), c.last_active_at,
         c.comeback_until, c.overload_likes, c.like_rate, c.active_days_since_match,
         jsonb_build_object('activity', c.p_act, 'quality', c.p_qual, 'responsiveness', c.p_resp, 'conduct', c.p_cond)
  from public.deck_member_core(p_member) c
  order by c.member_id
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
  perform pg_advisory_xact_lock(hashtextextended('matching_stats_batch', 0));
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
      -- never wait for a batch job: a lock or deadlock problem just keeps the existing stats row
      begin
        perform public.refresh_member_stats(p_uid);
      exception when lock_not_available or deadlock_detected then null;
      end;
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
  v_lock_to text := current_setting('lock_timeout', true);
begin
  if uid is null then raise exception 'not_authenticated'; end if;
  -- the legacy deck is used (the app catches this) unless the new deck is switched on for this member
  if not public.matching_enabled(uid, 'slots') then raise exception 'deck_v2_off'; end if;
  cfg := public.deck_cfg('deck');
  -- the deck call never waits on a lock held by a job: a short lock_timeout (applies to every lock wait from here on), restored below
  perform set_config('lock_timeout', '150ms', true);
  v_limit := least(greatest(coalesce(p_limit, 50), 1), coalesce((cfg ->> 'deck_size')::int, 50));

  -- step 0: lazy preparation (own stats row, candidate cache). Its work is kept even when it was slow, so the next call is quick.
  begin
    v_ready := public.deck_prepare(uid);
  exception
    when query_canceled then v_fb := true; v_err := 'canceled_prepare';   -- a statement timeout (the role's) fired: serve the fallback deck
    when others then v_fb := true; v_err := 'prepare: ' || sqlerrm;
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
    exception
      when query_canceled then v_fb := true; v_err := 'canceled_build';
      when others then v_fb := true; v_err := 'build: ' || sqlerrm;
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

  perform set_config('lock_timeout', coalesce(v_lock_to, '0'), true);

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

revoke all on function public.deck_eligible(uuid,uuid[],double precision,double precision,double precision,boolean) from public, anon, authenticated;
revoke all on function public.refresh_member_stats(uuid) from public, anon, authenticated;
revoke all on function public.refresh_group_stats() from public, anon, authenticated;
revoke all on function public.deck_prepare(uuid) from public, anon, authenticated;
revoke all on function public.get_discover_deck(uuid[], double precision, double precision, double precision, integer, uuid) from public, anon;
grant execute on function public.get_discover_deck(uuid[], double precision, double precision, double precision, integer, uuid) to authenticated;

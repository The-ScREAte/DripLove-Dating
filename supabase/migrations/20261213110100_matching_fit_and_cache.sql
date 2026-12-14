-- Matching & visibility, WP-A1 part 2: the like-chance (phase-1 rules), the ONE hard-rule filter set, and the candidate cache.
-- Idempotent. Not callable from the app.

-- 1) deck_like_chance(v, c): P(v likes c) in 0..1, phase-1 rules = points / 100 -------------------------------------------------
-- intent match 30, shared interests 25, distance 20, age fit 15, other profile answers 10 (config 'deck'.fit_points).
-- A missing optional answer scores HALF the points of that part, never zero. Looks / photos / popularity / payments are never used;
-- ethnicity and religion are not read at all.
create or replace function public.deck_like_chance(v public.profiles, c public.profiles, p_points jsonb default null)
returns real language plpgsql stable security definer set search_path = '' as
$$
declare
  w_int  numeric := coalesce((p_points ->> 'intent')::numeric, 30);
  w_ints numeric := coalesce((p_points ->> 'interests')::numeric, 25);
  w_dist numeric := coalesce((p_points ->> 'distance')::numeric, 20);
  w_age  numeric := coalesce((p_points ->> 'age')::numeric, 15);
  w_oth  numeric := coalesce((p_points ->> 'other')::numeric, 10);
  iv text; ic text;
  sv text[] := '{}'::text[]; sc text[] := '{}'::text[]; x text; y text; shared int := 0;
  km double precision; va int; ca int; lo int; hi int;
  life_n int := 0; life_m int := 0; a text; b text;
  fv text; fc text;
  stv text[]; stc text[]; st_shared int := 0;
  pts numeric := 0; oth numeric := 0;
  lat1 double precision; lat2 double precision;
begin
  -- intent (30): same = full, either side "open to anything" = half, different = 0, missing = half
  iv := nullif(nullif(lower(btrim(v.relationship_intent)), ''), 'not_specified');
  ic := nullif(nullif(lower(btrim(c.relationship_intent)), ''), 'not_specified');
  pts := pts + w_int * case when iv is null or ic is null then 0.5 when iv = ic then 1.0
                            when iv = 'open_to_anything' or ic = 'open_to_anything' then 0.5 else 0.0 end;

  -- shared interests (25): 3 shared = full; missing = half
  if v.interests is not null then
    foreach x in array v.interests loop
      x := lower(btrim(x)); if x <> '' and not (x = any (sv)) then sv := sv || x; end if;
    end loop;
  end if;
  if c.interests is not null then
    foreach y in array c.interests loop
      y := lower(btrim(y)); if y <> '' and not (y = any (sc)) then sc := sc || y; end if;
    end loop;
  end if;
  if cardinality(sv) = 0 or cardinality(sc) = 0 then
    pts := pts + w_ints * 0.5;
  else
    foreach x in array sv loop
      if x = any (sc) then shared := shared + 1; end if;
    end loop;
    pts := pts + w_ints * least(shared, 3) / 3.0;
  end if;

  -- distance (20): exp(-km / 25) inside the same country; unknown / other country = half
  if v.latitude is null or v.longitude is null or c.latitude is null or c.longitude is null
     or upper(btrim(v.country_code)) is distinct from upper(btrim(c.country_code)) then
    pts := pts + w_dist * 0.5;
  else
    lat1 := v.latitude::double precision; lat2 := c.latitude::double precision;
    km := 12742.0 * asin(least(1.0, sqrt(power(sin(radians(lat2 - lat1) / 2), 2)
              + cos(radians(lat1)) * cos(radians(lat2)) * power(sin(radians(c.longitude::double precision - v.longitude::double precision) / 2), 2))));
    pts := pts + w_dist * exp(-km / 25.0);
  end if;

  -- age fit (15): inside the viewer's range, closer in age = more; outside = 0; missing = half
  if v.date_of_birth is null or c.date_of_birth is null then
    pts := pts + w_age * 0.5;
  else
    va := extract(year from age(current_date, v.date_of_birth))::int;
    ca := extract(year from age(current_date, c.date_of_birth))::int;
    lo := coalesce(nullif(v.min_age, 0), 18); hi := coalesce(nullif(v.max_age, 0), 99);
    if ca < lo or ca > hi then null; else pts := pts + w_age * exp(-abs(va - ca) / 10.0); end if;
  end if;

  -- other profile answers (10): five equal parts, each 0..1, missing = half
  -- lifestyle: smoking, drinking, exercise, sleep (answers both gave)
  a := nullif(nullif(lower(btrim(v.smoking)), ''), 'not_specified'); b := nullif(nullif(lower(btrim(c.smoking)), ''), 'not_specified');
  if a is not null and b is not null then life_n := life_n + 1; if a = b then life_m := life_m + 1; end if; end if;
  a := nullif(nullif(lower(btrim(v.drinking)), ''), 'not_specified'); b := nullif(nullif(lower(btrim(c.drinking)), ''), 'not_specified');
  if a is not null and b is not null then life_n := life_n + 1; if a = b then life_m := life_m + 1; end if; end if;
  a := nullif(nullif(lower(btrim(v.exercise_level)), ''), 'not_specified'); b := nullif(nullif(lower(btrim(c.exercise_level)), ''), 'not_specified');
  if a is not null and b is not null then life_n := life_n + 1; if a = b then life_m := life_m + 1; end if; end if;
  a := nullif(nullif(lower(btrim(v.sleeping_schedule)), ''), 'not_specified'); b := nullif(nullif(lower(btrim(c.sleeping_schedule)), ''), 'not_specified');
  if a is not null and b is not null then life_n := life_n + 1; if a = b then life_m := life_m + 1; end if; end if;
  oth := oth + case when life_n = 0 then 0.5 else life_m::numeric / life_n end;
  -- languages
  oth := oth + case when coalesce(cardinality(v.languages), 0) = 0 or coalesce(cardinality(c.languages), 0) = 0 then 0.5
                    when v.languages && c.languages then 1.0 else 0.0 end;
  -- personality sliders (only when both moved one off the default 50)
  if (coalesce(v.introvert_extrovert, 50) <> 50 or coalesce(v.spontaneous_planner, 50) <> 50 or coalesce(v.messy_organized, 50) <> 50)
     and (coalesce(c.introvert_extrovert, 50) <> 50 or coalesce(c.spontaneous_planner, 50) <> 50 or coalesce(c.messy_organized, 50) <> 50) then
    oth := oth + 1.0 - (abs(coalesce(v.introvert_extrovert, 50) - coalesce(c.introvert_extrovert, 50))
                      + abs(coalesce(v.spontaneous_planner, 50) - coalesce(c.spontaneous_planner, 50))
                      + abs(coalesce(v.messy_organized, 50) - coalesce(c.messy_organized, 50)))::numeric / 300.0;
  else
    oth := oth + 0.5;
  end if;
  -- family plans
  fv := nullif(nullif(lower(btrim(v.family_plans)), ''), 'not_specified'); fc := nullif(nullif(lower(btrim(c.family_plans)), ''), 'not_specified');
  oth := oth + case when fv is null or fc is null then 0.5 when fv = fc then 1.0 else 0.0 end;
  -- love / communication style
  stv := coalesce(v.love_style, '{}'::text[]) || coalesce(v.communication_style, '{}'::text[]);
  stc := coalesce(c.love_style, '{}'::text[]) || coalesce(c.communication_style, '{}'::text[]);
  if cardinality(stv) = 0 or cardinality(stc) = 0 then
    oth := oth + 0.5;
  else
    foreach x in array stv loop
      if x = any (stc) then st_shared := st_shared + 1; end if;
    end loop;
    oth := oth + least(st_shared, 2) / 2.0;
  end if;
  pts := pts + w_oth * oth / 5.0;

  return least(1.0, greatest(0.0, pts / nullif(w_int + w_ints + w_dist + w_age + w_oth, 0)))::real;
end;
$$;

-- 2) deck_eligible: the ONE hard-rule filter set ----------------------------------------------------------------------------------
-- Everything below is a rule that is never broken to fill a slot:
--   * country: the viewer's home country always; unlocked countries only through entitled_country_codes() (Premium: Silver 3, Gold 6);
--     fail closed when the viewer has no country (empty result). Distance applies to the HOME country only (same as the old RPC + client).
--   * blocks, likes (forever), passes (30 days), matches, cooldowns, hellos: public.queue_hidden_ids(viewer); people reserved in Circle's rows
--     (circle_row_batches) are left to Circle.
--   * age range of the viewer (a missing date of birth cannot be age-checked, so it is out), gender wanted + the candidate's reciprocal
--     preference (same meaning as matchesReciprocalPreference in the app), account_status = 'active' (a paused / on-hold / blocked account is out),
--     not admin, not archived, and active within the last 14 days (greatest of last login, last app open, last like / pass / message).
--   * the existing "verification rule": a member without a live approved photo is NOT hidden (the old feed only weighed them 0.35 and put them
--     further down); the deck keeps that: they stay in the deck at weight 0.35 and are never used for a special slot (checked in get_discover_deck).
-- p_ids restricts the check to those people (used for likers, boosters, new members). Returns one row per eligible person.
-- p_archived = true is the last-resort pool for the deck's archived fill: the SAME rules, but for archived members, with no 14-day activity
-- requirement (last_active is then NULL).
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

  v_ex := public.queue_hidden_ids(p_viewer)
          || coalesce((select array_agg(x) from public.circle_row_batches b, unnest(b.profile_ids) x where b.user_id = p_viewer), '{}'::uuid[]);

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

-- 3) Candidate cache: the viewer's top N (500) by MutualFit, hard-rule pre-filtered --------------------------------------------------
-- MutualFit(v,c) = sqrt(P(v likes c) * P(c likes v)) * Active(c). candidate_cache.base_fit keeps it WITHOUT Active (the deck re-applies the
-- live Active factor); candidate_cache.mutual_fit is the full MutualFit (what Drip Pick lists use).
-- Build order for one viewer: (1) deck_eligible = plain-SQL hard filters (country, gender, age, distance, exclusions, active), (2) the
-- survivors are capped (cache_score_cap, nearest / most recently active first, per entitled country) and ONLY THEN scored with
-- deck_like_chance, (3) the top N are stored. A per-viewer transaction-level advisory try-lock keeps two builders of the same viewer apart (it cannot leak: it ends with the transaction, and the batch procedure commits per viewer);
-- a busy lock returns -1 immediately (nobody ever waits).
create or replace function public.deck_cache_viewer(p_viewer uuid, p_cfg jsonb default null, p_size int default null)
returns integer language plpgsql volatile security definer set search_path = '' as
$$
declare
  v public.profiles%rowtype;
  cfg jsonb := coalesce(p_cfg, public.deck_cfg('deck'));
  ex jsonb := coalesce(public.deck_cfg('deck_extra'), '{}'::jsonb);
  pts jsonb;
  size int := coalesce(p_size, (cfg ->> 'candidate_cache_size')::int, 500);
  v_cap int := coalesce((ex ->> 'cache_score_cap')::int, 1000);
  v_sig text;
  v_k int;
  v_key bigint := hashtextextended('deck_cache:' || p_viewer::text, 0);
  n int := 0;
begin
  select * into v from public.profiles where id = p_viewer;
  if not found then return 0; end if;
  if not pg_try_advisory_xact_lock(v_key) then return -1; end if;   -- released at the end of the transaction, even when cancelled
  begin
    pts := cfg -> 'fit_points';
    v_k := cardinality(coalesce(public.entitled_country_codes(p_viewer), '{}'::text[]));
    v_sig := public.deck_settings_sig(v, public.entitled_country_codes(p_viewer));

    delete from public.candidate_cache where viewer_id = p_viewer;
    -- A Premium member with unlocked countries gets each entitled country represented: the top size/k of every country first
    -- (k = number of entitled countries), the rest of the places by overall fit. With one country this is simply the top N.
    insert into public.candidate_cache (viewer_id, candidate_id, mutual_fit, base_fit, computed_at)
    with k as materialized (                         -- the hard-rule survivors (plain SQL), capped per entitled country before any scoring
      select e.candidate_id, e.last_active, upper(btrim(pc.country_code)) as cc,
             row_number() over (partition by upper(btrim(pc.country_code)) order by e.distance_km nulls last, e.last_active desc, e.candidate_id) as pre
      from public.deck_eligible(p_viewer) e join public.profiles pc on pc.id = e.candidate_id
    ),
    s as materialized (
      select c.id, k.cc,
             public.deck_active_factor(k.last_active, cfg) as act,
             sqrt(public.deck_like_chance(v, c, pts)::numeric * public.deck_like_chance(c, v, pts)::numeric) as base
      from k join public.profiles c on c.id = k.candidate_id
      where k.pre <= ceil(v_cap::numeric / greatest(1, v_k))
    ),
    t as (select s.*, row_number() over (partition by s.cc order by s.base * s.act desc, s.id) as cr from s)
    select p_viewer, t.id, (t.base * t.act)::real, t.base::real, now()
    from t
    order by (t.cr <= ceil(size::numeric / greatest(1, v_k))) desc, t.base * t.act desc, t.id
    limit size;
    get diagnostics n = row_count;

    insert into public.candidate_cache_meta (viewer_id, computed_at, sig, n) values (p_viewer, now(), v_sig, n)
    on conflict (viewer_id) do update set computed_at = excluded.computed_at, sig = excluded.sig, n = excluded.n;
  end;
  return n;
end;
$$;

-- refresh_candidate_cache(viewer): one member (the deck, Drip Pick and Circle call this; -1 = another builder holds that viewer, use what is cached).
-- refresh_candidate_cache(): every non-archived member in ONE call (manual / tests only; the job is the procedure below).
create or replace function public.refresh_candidate_cache(p_viewer uuid default null)
returns integer language plpgsql volatile security definer set search_path = '' as
$$
declare
  cfg jsonb := public.deck_cfg('deck');
  size int := coalesce((cfg ->> 'candidate_cache_size')::int, 500);
  r record;
  n int := 0;
  k int;
begin
  if p_viewer is not null then
    return public.deck_cache_viewer(p_viewer, cfg, size);
  end if;
  for r in select p.id from public.profiles p where p.account_status = 'active' and p.is_admin = false and p.is_archived = false loop
    begin
      k := public.deck_cache_viewer(r.id, cfg, size);
      if k > 0 then n := n + k; end if;
    exception when others then
      null;   -- one bad member never stops the run
    end;
  end loop;
  return n;
end;
$$;

-- The cron job: a PROCEDURE, so every viewer is its own transaction (COMMIT after each) and nothing stays locked or open across the run.
-- Each call rebuilds at most deck_extra.cache_batch_size (150) viewers whose cache is missing or older than cache_job_stale_hours (20 h),
-- oldest first. p_commit = false is for tests inside an open transaction.
-- Deliberately NOT security definer and with no SET clause: PostgreSQL only allows COMMIT inside a procedure that has neither. Cron runs it as
-- postgres, every name in it is schema-qualified, and it is not executable by anon / authenticated.
create or replace procedure public.refresh_candidate_cache_batch(p_max int default null, p_commit boolean default true)
language plpgsql as
$$
declare
  cfg jsonb := public.deck_cfg('deck');
  ex jsonb := coalesce(public.deck_cfg('deck_extra'), '{}'::jsonb);
  size int := coalesce((cfg ->> 'candidate_cache_size')::int, 500);
  v_max int := coalesce(p_max, (ex ->> 'cache_batch_size')::int, 150);
  v_stale interval := make_interval(hours => coalesce((ex ->> 'cache_job_stale_hours')::int, 20));
  r record;
  k int;
begin
  for r in
    select p.id from public.profiles p
    left join public.candidate_cache_meta m on m.viewer_id = p.id
    where p.account_status = 'active' and p.is_admin = false and p.is_archived = false
      and (m.viewer_id is null or m.computed_at < now() - v_stale)
    order by m.computed_at nulls first, p.id
    limit v_max
  loop
    begin
      k := public.deck_cache_viewer(r.id, cfg, size);
    exception when others then
      null;   -- one bad member never stops the batch
    end;
    if p_commit then commit; end if;
  end loop;
  -- caches of members who are long gone
  delete from public.candidate_cache_meta where computed_at < now() - interval '14 days';
  delete from public.candidate_cache cc where not exists (select 1 from public.candidate_cache_meta m where m.viewer_id = cc.viewer_id);
  if p_commit then commit; end if;
end;
$$;

do $$
declare f text;
begin
  foreach f in array array[
    'public.deck_like_chance(public.profiles,public.profiles,jsonb)',
    'public.deck_eligible(uuid,uuid[],double precision,double precision,double precision,boolean)',
    'public.deck_cache_viewer(uuid,jsonb,integer)', 'public.refresh_candidate_cache(uuid)']
  loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
  end loop;
  revoke all on procedure public.refresh_candidate_cache_batch(integer, boolean) from public, anon, authenticated;
end $$;

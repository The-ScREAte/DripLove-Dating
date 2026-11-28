-- DripCheck / Circle deck order: random per viewer, closer people first more often, far people still in the mix,
-- less-seen people lifted, recently active people favoured - one weighted random order instead of a shared one.
--
-- Before: everyone was ordered by profiles.feed_random_weight, ONE random number per person reshuffled nightly, so
-- on a given day every viewer in an area drew the same top people; distance played no part in the order; and the
-- weekly "unseen" feed boost had tagged ~80% of all profiles, so its half-of-every-batch tier meant nothing.
--
-- Now each candidate gets   key = ln(u) / w   (weighted random order, Efraimidis-Spirakis), highest first, where
--   u  = a random number in (0,1) that is fixed per (viewer, person, day): stable while you swipe today (refills
--        continue the same order), different for every viewer (spreads who gets seen), new every day.
--   w  = distance x exposure x activity x admin boost:
--        distance  max(0.2, 1 / (1 + km / 25))   0 km 1.0 | 10 km 0.71 | 25 km 0.5 | 50 km 0.33 | 100 km+ 0.2 (floor),
--                  unknown 0.5. Someone at the edge of your range still comes before someone next door ~1 time in 6.
--        exposure  swipes received in the last 30 days: 0 -> 1.5, <10 -> 1.25, <40 -> 1.0, else 0.85
--        activity  last login <3 days 1.0, <14 days 0.8, <60 days 0.6, older 0.45
--        admin     feed_boosts reason 'admin' still live -> x2.5 (the automatic 'unseen_weekly' rows are ignored;
--                  the exposure factor does that job for everyone, continuously)
-- Live paid Boosts (profile_boosts) still come first, capped at half the batch, exactly as before.
-- All eligibility rules (country, gender, active/archived, admin, excluded ids, allowed ids, distance box) are
-- unchanged; the client still applies age, exact distance, reciprocal preference and its other checks.

-- ---------------------------------------------------------------- exposure (how often someone was swiped on)
create table if not exists public.profile_exposure (
  profile_id uuid primary key,
  swipes_30d integer not null default 0,
  refreshed_at timestamptz not null default now()
);
alter table public.profile_exposure enable row level security;
revoke all on public.profile_exposure from anon, authenticated;

create or replace function public.refresh_profile_exposure()
returns integer
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_n integer;
begin
  insert into public.profile_exposure (profile_id, swipes_30d, refreshed_at)
  select s.id, sum(s.c)::int, now()
  from (
    select l.liked_id as id, count(*) as c from public.likes l where l.created_at > now() - interval '30 days' group by 1
    union all
    select ps.passed_id, count(*) from public.passes ps where ps.passed_at > now() - interval '30 days' group by 1
  ) s
  group by s.id
  on conflict (profile_id) do update set swipes_30d = excluded.swipes_30d, refreshed_at = excluded.refreshed_at;
  get diagnostics v_n = row_count;
  -- nobody swiped on them in 30 days any more -> back to 0
  update public.profile_exposure set swipes_30d = 0, refreshed_at = now()
   where refreshed_at < now() and swipes_30d <> 0;
  return v_n;
end;
$$;
revoke all on function public.refresh_profile_exposure() from public, anon, authenticated;

select public.refresh_profile_exposure();

do $$
begin
  perform cron.unschedule(jobid) from cron.job where jobname in ('refresh-profile-exposure', 'boost-unseen-profiles-weekly');
  perform cron.schedule('refresh-profile-exposure', '7 * * * *', 'select public.refresh_profile_exposure();');
end $$;

-- ---------------------------------------------------------------- the deck
create or replace function public.get_random_discover_profiles(
  p_country_codes text[],
  p_allowed_genders text[],
  p_archived boolean,
  p_excluded_ids uuid[] default '{}'::uuid[],
  p_limit integer default 100,
  p_lat double precision default null,
  p_lon double precision default null,
  p_radius_degrees double precision default null,
  p_allowed_ids uuid[] default null
)
returns setof public.profiles
language sql
stable
security definer
set search_path to ''
as $function$
  with viewer as materialized (
    select v.id,
           upper(trim(v.country_code)) as home,
           coalesce(p_lat, v.latitude::double precision) as lat,
           coalesce(p_lon, v.longitude::double precision) as lon
    from public.profiles v
    where v.id = auth.uid()
  ),
  ex as materialized (
    select distinct x as id from unnest(coalesce(p_excluded_ids, '{}'::uuid[])) x
  ),
  live_boosted as materialized (
    select p as prof, p.id, p.feed_random_weight as weight
    from (select distinct on (pb.user_id) pb.user_id, pb.kind
          from public.profile_boosts pb
          where pb.ends_at > now() and pb.started_at <= now()
          order by pb.user_id, pb.ends_at desc) lb
    join public.profiles p on p.id = lb.user_id
    cross join viewer vw
    where p.country_code = any(p_country_codes)
      and p.gender = any(p_allowed_genders)
      and p.account_status = 'active'
      and p.is_admin = false
      and p.is_archived = p_archived
      and not exists (select 1 from ex where ex.id = p.id)
      and (p_allowed_ids is null or p.id = any(p_allowed_ids))
      and (
        p_lat is null or p_lon is null or p_radius_degrees is null
        or (
          p.latitude between p_lat - p_radius_degrees and p_lat + p_radius_degrees
          and p.longitude between p_lon - p_radius_degrees and p_lon + p_radius_degrees
        )
      )
      -- free booster: viewers in their own country; premium: also their selected countries
      and (upper(p.country_code) = vw.home
           or (lb.kind = 'premium'
               and exists (select 1 from unnest(p.unlocked_countries) uc where upper(trim(uc)) = vw.home)))
    order by p.feed_random_weight
    limit greatest(1, p_limit / 2)
  ),
  pool as materialized (
    select p as prof, p.id,
           p.latitude::double precision as lat,
           p.longitude::double precision as lon,
           coalesce(p.last_login_at, p.created_at) as last_seen
    from public.profiles p
    where p.country_code = any(p_country_codes)
      and p.gender = any(p_allowed_genders)
      and p.account_status = 'active'
      and p.is_admin = false
      and p.is_archived = p_archived
      and not exists (select 1 from ex where ex.id = p.id)
      and not exists (select 1 from live_boosted lb where lb.id = p.id)
      and (p_allowed_ids is null or p.id = any(p_allowed_ids))
      and (
        p_lat is null or p_lon is null or p_radius_degrees is null
        or (
          p.latitude between p_lat - p_radius_degrees and p_lat + p_radius_degrees
          and p.longitude between p_lon - p_radius_degrees and p_lon + p_radius_degrees
        )
      )
  ),
  scored as (
    select pl.prof,
           -- fixed per (viewer, person, day), in (0,1)
           (( ('x' || substr(md5(coalesce((select vw.id::text from viewer vw), 'anon') || ':' || pl.id::text || ':' || current_date::text), 1, 12))::bit(48)::bigint
              + 0.5) / 281474976710656.0) as u,
           (
             -- distance
             (select case
                       when vw.lat is null or vw.lon is null or pl.lat is null or pl.lon is null then 0.5
                       else greatest(0.2, 1.0 / (1.0 + (6371.0 * acos(least(1.0, greatest(-1.0,
                              cos(radians(vw.lat)) * cos(radians(pl.lat)) * cos(radians(pl.lon) - radians(vw.lon))
                              + sin(radians(vw.lat)) * sin(radians(pl.lat)))))) / 25.0))
                     end
              from (select 1) one left join viewer vw on true)
             -- exposure: the less someone has been seen, the higher they come
             * coalesce((select case when pe.swipes_30d = 0 then 1.5
                                     when pe.swipes_30d < 10 then 1.25
                                     when pe.swipes_30d < 40 then 1.0
                                     else 0.85 end
                         from public.profile_exposure pe where pe.profile_id = pl.id), 1.5)
             -- activity
             * case when pl.last_seen > now() - interval '3 days' then 1.0
                    when pl.last_seen > now() - interval '14 days' then 0.8
                    when pl.last_seen > now() - interval '60 days' then 0.6
                    else 0.45 end
             -- admin feed boost
             * case when exists (select 1 from public.feed_boosts fb
                                 where fb.user_id = pl.id and fb.boost_until > now() and fb.reason = 'admin')
                    then 2.5 else 1.0 end
           ) as w
    from pool pl
  )
  select (picked.prof).*
  from (
    select lb.prof, 0 as tier, -lb.weight as k
    from live_boosted lb
    union all
    select s.prof, 1, ln(s.u) / s.w
    from scored s
  ) picked
  order by picked.tier, picked.k desc
  limit p_limit;
$function$;

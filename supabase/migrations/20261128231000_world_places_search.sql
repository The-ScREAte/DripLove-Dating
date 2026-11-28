-- Search over public.world_places (20261128230000_world_places.sql). Apply AFTER the data load
-- (scripts/load-world-places.py) - building the indexes on a full table is much faster than loading into them.
--
--   search_world_places(country, query, limit)  - the city picker: places in ONE country only
--       1. names that start with the query ('kum' -> Kumasi)
--       2. a later word that starts with it ('legon' -> East Legon)
--       3. spelling mistakes ('kumasy' -> Kumasi), 4+ letters
--     bigger / more important places first; the same name in the same region is shown once.
--   nearest_world_place(lat, lon, country)       - names the town for GPS coordinates, inside that country

create extension if not exists btree_gin with schema extensions;
create extension if not exists unaccent with schema extensions;

create index if not exists world_places_country_prefix_idx
  on public.world_places (country_code, search_key text_pattern_ops);
create index if not exists world_places_country_trgm_idx
  on public.world_places using gin (country_code, search_key extensions.gin_trgm_ops);
create index if not exists world_places_country_lat_idx
  on public.world_places (country_code, latitude);

analyze public.world_places;

create or replace function public.search_world_places(p_country_code text, p_query text, p_limit integer default 15)
returns table (
  id integer,
  name text,
  admin1 text,
  country_code text,
  latitude double precision,
  longitude double precision,
  population integer
)
language plpgsql
stable
security definer
set search_path to ''
as $$
declare
  v_cc text := upper(trim(coalesce(p_country_code, '')));
  -- same type as the column (char(2)): comparing to text would cast the column and skip every index
  v_cc2 char(2) := left(v_cc, 2);
  v_q text := lower(trim(regexp_replace(extensions.unaccent(coalesce(p_query, '')), '\s+', ' ', 'g')));
  v_lim integer := least(greatest(coalesce(p_limit, 15), 1), 30);
  v_like text;
begin
  if length(v_cc) <> 2 or length(v_q) < 1 or length(v_q) > 80 then
    return;
  end if;
  v_like := replace(replace(replace(v_q, '\', '\\'), '%', '\%'), '_', '\_');

  return query
  with hits as (
    (select w.id, 0 as m from public.world_places w
      where w.country_code = v_cc2 and w.search_key like v_like || '%'
      order by (w.search_key = v_q) desc, w.population desc, w.rank, w.id
      limit 80)
    union all
    (select w.id, 1 from public.world_places w
      where length(v_q) >= 2 and w.country_code = v_cc2 and w.search_key like '% ' || v_like || '%'
      order by w.population desc, w.rank, w.id
      limit 40)
    union all
    (select w.id, 2 from public.world_places w
      where length(v_q) >= 4 and w.country_code = v_cc2 and w.search_key operator(extensions.%) v_q
      order by extensions.similarity(w.search_key, v_q) desc, w.population desc, w.id
      limit 40)
  ),
  best as (
    select h.id, min(h.m) as m from hits h group by h.id
  ),
  ranked as (
    select w.*, b.m,
           (w.search_key = v_q) as exact,
           extensions.similarity(w.search_key, v_q) as sim,
           row_number() over (partition by lower(w.name), coalesce(w.admin1, '')
                              order by b.m, w.population desc, w.rank, w.id) as dup
    from best b
    join public.world_places w on w.id = b.id
  )
  select r.id, r.name, r.admin1, r.country_code::text, r.latitude::double precision, r.longitude::double precision, r.population
  from ranked r
  where r.dup = 1
  -- bigger places first (Accra before a village called Accra, New York City before New York, Iowa);
  -- an exact name only breaks ties; spelling-mistake matches by closeness of spelling
  order by r.m,
           case when r.m = 2 then -r.sim else 0 end,
           r.population desc,
           r.exact desc,
           r.rank,
           r.name
  limit v_lim;
end;
$$;

create or replace function public.nearest_world_place(p_lat double precision, p_lon double precision, p_country_code text)
returns table (
  id integer,
  name text,
  admin1 text,
  country_code text,
  latitude double precision,
  longitude double precision,
  population integer
)
language plpgsql
stable
security definer
set search_path to ''
as $$
declare
  v_cc text := upper(trim(coalesce(p_country_code, '')));
  -- same type as the column (char(2)): comparing to text would cast the column and skip every index
  v_cc2 char(2) := left(v_cc, 2);
  v_box double precision;
begin
  if p_lat is null or p_lon is null or abs(p_lat) > 90 or abs(p_lon) > 180 or length(v_cc) <> 2 then
    return;
  end if;
  -- widen the search box until something is found (about 11 km, 33 km, 110 km, 330 km).
  -- Towns and cities, not neighbourhoods (people say 'Accra', not 'Airport Residential Area'); bigger places win
  -- unless a smaller one is clearly closer. Neighbourhoods only if nothing else is near.
  foreach v_box in array array[0.1, 0.3, 1.0, 3.0] loop
    return query
    select w.id, w.name, w.admin1, w.country_code::text, w.latitude::double precision, w.longitude::double precision, w.population
    from public.world_places w
    where w.country_code = v_cc2
      and w.latitude between p_lat - v_box and p_lat + v_box
      and w.longitude between p_lon - v_box / greatest(0.1, cos(radians(p_lat))) and p_lon + v_box / greatest(0.1, cos(radians(p_lat)))
    order by (w.rank = 5),
             sqrt(power(w.latitude - p_lat, 2) + power((w.longitude - p_lon) * cos(radians(p_lat)), 2))
             / power(1.0 + log(10, greatest(w.population, 0) + 1) / 2.0, 2)
    limit 1;
    if found then
      return;
    end if;
  end loop;
end;
$$;

revoke all on function public.search_world_places(text, text, integer) from public;
revoke all on function public.nearest_world_place(double precision, double precision, text) from public;
-- sign-up happens before the account is fully set up, so the picker must work signed out too
grant execute on function public.search_world_places(text, text, integer) to anon, authenticated;
grant execute on function public.nearest_world_place(double precision, double precision, text) to anon, authenticated;

-- Every populated place in the world (cities, towns, villages, neighbourhoods) for the location pickers, so people
-- choose their city from a list limited to their country instead of typing it (typos, a city from another country).
--
-- Data: GeoNames (https://www.geonames.org), licensed CC BY 4.0 - attribution required (shown in the app's
-- About / licences). Loaded separately from allCountries.txt, feature class P (populated places), minus historical,
-- abandoned and destroyed places (PPLH, PPLQ, PPLW, PPLCH). ~5.2 million rows. Re-load script:
-- scripts/load-world-places.py.
--
-- Read only through search_world_places() / nearest_world_place() (security definer). No direct table access.

create extension if not exists pg_trgm with schema extensions;

create table if not exists public.world_places (
  id integer primary key,            -- GeoNames id
  country_code char(2) not null,     -- ISO 3166-1 alpha-2, upper case
  name text not null,                -- local name, e.g. 'São Paulo'
  admin1 text,                       -- state / region / province name, e.g. 'Greater Accra'
  latitude real not null,
  longitude real not null,
  population integer not null default 0,
  rank smallint not null default 6,  -- 0 capital, 1 region seat, 2..3 lower seats, 4 town/village, 5 neighbourhood
  search_key text not null           -- lower-case ASCII name used for matching
);

alter table public.world_places enable row level security;
-- (no policies: only the security-definer functions below read it)
revoke all on public.world_places from anon, authenticated;

comment on table public.world_places is
  'Populated places of the world from GeoNames (CC BY 4.0). Read via search_world_places / nearest_world_place.';

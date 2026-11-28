import { supabase } from '@/integrations/supabase/client';
import type { CityData } from '@/constants/locationData';

/**
 * Town / city search for the location pickers, over every populated place in the world (GeoNames, ~5 million
 * places - see supabase/migrations/20261128230000_world_places.sql), always limited to ONE country so nobody can
 * pick a town from somewhere else.
 *
 *   searchWorldPlaces('GH', 'kum')  -> Kumasi, Kumawu, ...      (null when the service can't be reached)
 *   nearestWorldPlace(5.6, -0.19, 'GH') -> the town at those GPS coordinates
 */

type PlaceRow = {
  id: number;
  name: string;
  admin1: string | null;
  country_code: string;
  latitude: number;
  longitude: number;
  population: number | null;
};

export type WorldPlace = CityData & { placeId: number; countryCode: string };

const CACHE_LIMIT = 200;
const cache = new Map<string, WorldPlace[]>();

const toPlace = (r: PlaceRow): WorldPlace => ({
  placeId: r.id,
  name: r.name,
  state: r.admin1 || undefined,
  latitude: Number(r.latitude),
  longitude: Number(r.longitude),
  population: r.population || undefined,
  countryCode: r.country_code,
});

/** Lower-case, accents removed, single spaces - matches the server's search key. */
export const normalizePlaceQuery = (q: string): string =>
  q
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();

/** The text shown for a picked place: "East Legon, Greater Accra". */
export const placeLabel = (p: Pick<CityData, 'name' | 'state'>): string =>
  p.state && p.state.toLowerCase() !== p.name.toLowerCase() ? `${p.name}, ${p.state}` : p.name;

export async function searchWorldPlaces(
  countryCode: string,
  query: string,
  options: { limit?: number; signal?: AbortSignal } = {}
): Promise<WorldPlace[] | null> {
  const cc = (countryCode || '').trim().toUpperCase();
  const q = normalizePlaceQuery(query);
  if (cc.length !== 2 || !q) return [];
  const limit = options.limit ?? 15;
  const key = `${cc}|${q}|${limit}`;
  const hit = cache.get(key);
  if (hit) return hit;
  try {
    let req = supabase.rpc('search_world_places' as never, { p_country_code: cc, p_query: q, p_limit: limit } as never);
    if (options.signal) req = (req as unknown as { abortSignal: (s: AbortSignal) => typeof req }).abortSignal(options.signal);
    const { data, error } = (await req) as unknown as { data: PlaceRow[] | null; error: unknown };
    if (error || !Array.isArray(data)) return null;
    const places = data.map(toPlace);
    if (cache.size >= CACHE_LIMIT) cache.delete(cache.keys().next().value as string);
    cache.set(key, places);
    return places;
  } catch {
    return null;
  }
}

export async function nearestWorldPlace(lat: number, lon: number, countryCode: string): Promise<WorldPlace | null> {
  const cc = (countryCode || '').trim().toUpperCase();
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || cc.length !== 2) return null;
  try {
    const { data, error } = (await supabase.rpc('nearest_world_place' as never, { p_lat: lat, p_lon: lon, p_country_code: cc } as never)) as unknown as {
      data: PlaceRow[] | null;
      error: unknown;
    };
    if (error || !Array.isArray(data) || !data[0]) return null;
    return toPlace(data[0]);
  } catch {
    return null;
  }
}

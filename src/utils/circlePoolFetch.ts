// Circle's "light pool of eligible people" fetch, extracted out of
// CirclePage.tsx so it can be called from two places without drifting out of
// sync: CirclePage's own effect (a live fetch on mount/param change) and
// MainApp's proactive background preloader (see preloadCircleData there),
// which is what actually makes Circle feel instant - Chat and Liked Me both
// already warm a window-level cache in the background right after login,
// before the user has ever opened either tab, so by the time they tap in
// it's already there. Circle never had an equivalent, so it was the one tab
// that always started from a blank loading spinner.
import { fetchBlockRows } from '@/utils/blockCounterparts';
import { supabase } from '@/integrations/supabase/client';
import { CurrentUser } from '@/types';
import { calculateAge } from '@/utils/dateUtils';
import { normalizeCountryCode } from '@/utils/countryCode';
import { matchesReciprocalPreference, normalizeCountryCodeList } from '@/components/discover/discoverFeedUtils';
import { parseFavorites } from '@/constants/favorites';
import { calculateDistance } from '@/constants/locationData';
import { boundingBoxDegrees } from '@/utils/geoBox';

// Mirrors DiscoverPage.tsx's own distance-cap constants exactly, so Circle's
// notion of "how far is too far" never drifts from Discover's - free users
// get the same generous-but-capped radius, premium the same uncapped one.
const DEFAULT_MAX_DISTANCE_KM = 50;
// Same as premium: 5000 km spans a whole country, and the radius never leaves the home country anyway.
const FREE_USER_MAX_DISTANCE_KM = 5000;
const PREMIUM_USER_MAX_DISTANCE_KM = 5000;
// Approximate km-per-degree of latitude - same conversion DiscoverPage uses
// to turn a straight-line distance cap into the RPC's lat/lon bounding box,
// which is then narrowed to a true circle by the client-side calculateDistance
// check below (a bounding box is a rough pre-filter, not the real answer).

// How long a cached window.circleCache snapshot is trusted before a fresh
// fetch replaces it - shared by CirclePage's own read and MainApp's
// preloadCircleData, so both agree on what counts as "still fresh." Living
// here (not duplicated in each file) is what MainApp's freshness check
// actually depends on: without it, preloadCircleData used to re-fetch and
// overwrite the cache unconditionally every time the Circle tab became
// active, even seconds after CirclePage's own effect had just populated it -
// which is what made Circle look like it "refreshed" on every single visit.
export const CIRCLE_CACHE_TTL_MS = 2 * 60 * 1000;

// Persists the pool and the resolved Recommended/Similar rows to localStorage
// (same TTL, same shape as the window.circleCache/window.circleRowsCache
// in-memory Maps these mirror), so a genuine app restart - not just
// switching tabs within the same session - can also hydrate Circle
// instantly instead of starting from a blank loading state. The in-memory
// Maps alone only ever solved "reopen the tab this session"; they're wiped
// the moment the JS process restarts, which is exactly when the user
// actually closes and reopens the app. Mirrors DiscoverPage's own
// writeDeckCache/readDeckCache (localStorage, same TTL pattern) - Discover
// already survives a restart this way, Circle never did.
// How long the copies saved on the device (below) are still shown when the
// app opens. They're shown straight away and refreshed in the background -
// CIRCLE_CACHE_TTL_MS only decides how soon that refresh happens - so a
// copy older than the TTL used to be thrown away instead, and both
// Recommended and Similar rebuilt from scratch on every reopen after two
// minutes. A week keeps them useful without showing something ancient.
const CIRCLE_STORED_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const CIRCLE_POOL_STORAGE_PREFIX = 'driplove_circle_pool_';
const CIRCLE_ROWS_STORAGE_PREFIX = 'driplove_circle_rows_';

export const readCirclePoolCache = (userId: string): unknown[] | null => {
  if (!userId) return null;
  try {
    const raw = localStorage.getItem(CIRCLE_POOL_STORAGE_PREFIX + userId);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { ts: number; pool: unknown[] };
    if (!parsed?.ts || !Array.isArray(parsed?.pool)) return null;
    if (Date.now() - parsed.ts > CIRCLE_STORED_MAX_AGE_MS) return null;
    return parsed.pool;
  } catch {
    return null;
  }
};

export const writeCirclePoolCache = (userId: string, pool: unknown[]): void => {
  if (!userId || !Array.isArray(pool) || pool.length === 0) return;
  try {
    localStorage.setItem(CIRCLE_POOL_STORAGE_PREFIX + userId, JSON.stringify({ ts: Date.now(), pool }));
  } catch {
    // Storage full/unavailable - the in-memory cache still covers this session.
  }
};

export const readCircleRowsCache = (userId: string): { recommended: unknown[]; similar: unknown[] } | null => {
  if (!userId) return null;
  try {
    const raw = localStorage.getItem(CIRCLE_ROWS_STORAGE_PREFIX + userId);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { ts: number; recommended: unknown[]; similar: unknown[] };
    if (!parsed?.ts || !Array.isArray(parsed?.recommended) || !Array.isArray(parsed?.similar)) return null;
    if (Date.now() - parsed.ts > CIRCLE_STORED_MAX_AGE_MS) return null;
    return { recommended: parsed.recommended, similar: parsed.similar };
  } catch {
    return null;
  }
};

export const writeCircleRowsCache = (userId: string, recommended: unknown[], similar: unknown[]): void => {
  if (!userId) return;
  try {
    localStorage.setItem(CIRCLE_ROWS_STORAGE_PREFIX + userId, JSON.stringify({ ts: Date.now(), recommended, similar }));
  } catch {
    // ignore
  }
};

// Same distance-cap formula fetchCirclePool uses below, pulled out so any
// other Circle query (category-tile counts, category browse) can filter by
// the viewer's real distance/archived rules instead of silently ignoring
// them - which was the actual bug behind "Discover shows nobody but Circle
// still shows people": category browsing had no distance check at all.
export const getCircleDistanceParams = (currentUser: CurrentUser, isPremium?: boolean) => {
  const userLat = currentUser.latitude;
  const userLon = currentUser.longitude;
  const rawMaxDistance = Number(currentUser.max_distance ?? currentUser.distance_preference ?? DEFAULT_MAX_DISTANCE_KM);
  const safeMaxDistanceUncapped = Number.isFinite(rawMaxDistance) && rawMaxDistance > 0 ? rawMaxDistance : DEFAULT_MAX_DISTANCE_KM;
  const maxDistanceKm = Math.min(
    safeMaxDistanceUncapped,
    isPremium ? PREMIUM_USER_MAX_DISTANCE_KM : FREE_USER_MAX_DISTANCE_KM
  );
  const hasCoords = typeof userLat === 'number' && typeof userLon === 'number';
  const radiusDegrees = hasCoords ? boundingBoxDegrees(maxDistanceKm, userLat as number, userLon as number) : null;
  return { userLat, userLon, hasCoords, maxDistanceKm, radiusDegrees };
};

// Home country (distance-bound) vs. unlocked premium countries (NOT
// distance-bound) - the same split Discover uses, shared so Circle's pool,
// its category counts and its category browse decks all agree.
export const getCircleCountrySplit = (currentUser: CurrentUser | null | undefined, isPremium?: boolean) => {
  // currentUser is null for a moment after a page refresh (the saved tab renders before the profile loads)
  const baseCountryCode = normalizeCountryCode(currentUser?.country_code || '');
  const unlockedCountryCodes = (isPremium && baseCountryCode)
    ? Array.from(new Set(
        normalizeCountryCodeList(currentUser?.unlocked_countries, baseCountryCode).filter((c) => c && c !== baseCountryCode)
      ))
    : [];
  return { baseCountryCode, homeCountryCodes: baseCountryCode ? [baseCountryCode] : [], unlockedCountryCodes };
};

export interface CircleProfile {
  /** Set client-side on the deck's archived top-up (members inactive 30+ days), like Discover's __isArchivedMixin. */
  __isArchivedMixin?: boolean;
  id: string;
  first_name: string;
  last_name: string;
  bio: string;
  city: string;
  country: string;
  country_code: string;
  occupation: string;
  education_level: string;
  date_of_birth: string;
  interests: string[];
  gender: string;
  preference?: string;
  relationship_intent?: string;
  love_style?: string[];
  pets?: string[];
  communication_style?: string[];
  family_plans?: string | null;
  social_media?: string | null;
  favorites?: { category: string; detail?: string; topArtists?: string[]; link?: string }[] | null;
  adinkra_symbols?: string[] | null;
  languages?: string[] | null;
  introvert_extrovert?: number | null;
  spontaneous_planner?: number | null;
  messy_organized?: number | null;
  smoking?: string | null;
  drinking?: string | null;
  exercise_level?: string | null;
  sleeping_schedule?: string | null;
  last_login_at?: string | null;
  is_verified?: boolean;
  max_distance?: number | null;
  distance_preference?: number | null;
  latitude?: number | null;
  longitude?: number | null;
  fun_fact?: string | null;
  perfect_first_date?: string | null;
  last_googled?: string | null;
  firstImage: string | null;
}

const getCircleGenderFilter = (userPreference: string) => {
  if (userPreference === 'male') return ['male'];
  if (userPreference === 'female') return ['female'];
  return ['male', 'female', 'other'];
};

// Matches Discover's own exclusion set exactly (see DiscoverPage.tsx's
// excludedIds) - people who've liked YOU are deliberately not excluded
// there (they still surface in the deck; Liked Me is what shows the
// "someone likes you" side of it), so Circle doesn't exclude them either.
// Only your own actions - a like/pass you gave, a match, a block either
// way, or an active cooldown - take someone out of the pool. Exported on
// its own (not just inlined in fetchCirclePool) so a stored Recommended/
// Similar batch can be reconciled against the REAL current exclusion set,
// not against whether someone happened to land in this call's random
// 80-row pool sample - a still-undecided person can miss that sample by
// chance and must never be treated as "decided" because of it.
// Circle asks for this several times within a second or two at launch (pool, rows, refills): one request
// answers them all for 3 seconds. A copy is returned each time so a caller can't change the shared set.
let sharedExclusions: { userId: string; at: number; promise: Promise<Set<string>> } | null = null;
export const fetchCircleExclusionIds = (userId: string): Promise<Set<string>> => {
  if (sharedExclusions && sharedExclusions.userId === userId && Date.now() - sharedExclusions.at < 3000) {
    return sharedExclusions.promise.then((s) => new Set(s));
  }
  const promise = fetchCircleExclusionIdsFresh(userId);
  sharedExclusions = { userId, at: Date.now(), promise };
  void promise.catch(() => { if (sharedExclusions?.promise === promise) sharedExclusions = null; });
  return promise.then((s) => new Set(s));
};
const fetchCircleExclusionIdsFresh = async (userId: string): Promise<Set<string>> => {
  const [likesRes, matchesRes, blocksRes, passesRes, cooldownsRes] = await Promise.all([
    supabase.from('likes').select('liked_id').eq('liker_id', userId),
    supabase.from('matches').select('user1_id,user2_id').or(`user1_id.eq.${userId},user2_id.eq.${userId}`),
    fetchBlockRows(userId),
    supabase.from('passes').select('passed_id').eq('passer_id', userId).gte('passed_at', new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString()),
    supabase.from('match_cooldowns').select('user1_id,user2_id').or(`user1_id.eq.${userId},user2_id.eq.${userId}`).gt('expires_at', new Date().toISOString()),
  ]);

  const excluded = new Set<string>([userId]);
  (likesRes.data || []).forEach((l) => l.liked_id && excluded.add(l.liked_id));
  (matchesRes.data || []).forEach((m) => excluded.add(m.user1_id === userId ? m.user2_id : m.user1_id));
  (blocksRes.data || []).forEach((b) => { if (b.blocked_id) excluded.add(b.blocked_id); if (b.blocker_id) excluded.add(b.blocker_id); });
  (passesRes.data || []).forEach((p) => p.passed_id && excluded.add(p.passed_id));
  (cooldownsRes.data || []).forEach((c) => excluded.add(c.user1_id === userId ? c.user2_id : c.user1_id));
  return excluded;
};

// Same exclusion rules Discover uses (not liked/passed/matched/blocked/on
// cooldown, reciprocal preference, home country, age range, and now max
// distance too) - just enough to draw a few rows from, not the full
// swipeable deck.
export const fetchCirclePool = async (
  currentUser: CurrentUser,
  isPremium?: boolean
): Promise<CircleProfile[]> => {
  if (!currentUser?.id) return [];
  const userId = currentUser.id;
  const baseCountryCode = normalizeCountryCode(currentUser.country_code || '');
  const allowedGenders = getCircleGenderFilter(currentUser.preference || 'everyone');
  const minAge = currentUser.min_age || 18;
  const maxAge = currentUser.max_age || 99;

  const excluded = await fetchCircleExclusionIds(userId);

  // Same distance-cap formula as DiscoverPage.tsx: your own set distance
  // (max_distance, falling back to the older distance_preference field,
  // falling back to a sane 50km default), capped at 600km for free users -
  // premium can use their full setting. Only meaningful when we actually
  // have the viewer's coordinates; otherwise Circle stays country-only, the
  // same way Discover itself falls back when location is unavailable.
  const { userLat, userLon, hasCoords, maxDistanceKm, radiusDegrees } = getCircleDistanceParams(currentUser, isPremium);

  // Home country is distance-bound; unlocked (premium) countries are not -
  // exactly how Discover mixes them (see DiscoverPage's locationProfileIds
  // for the home country vs. fetchUnlockedCountryProfiles for the rest).
  let homeCountryCodes: string[];
  let unlockedCountryCodes: string[] = [];
  if (baseCountryCode) {
    homeCountryCodes = [baseCountryCode];
    unlockedCountryCodes = isPremium
      ? normalizeCountryCodeList(currentUser.unlocked_countries, baseCountryCode).filter((c) => c && c !== baseCountryCode)
      : [];
  } else {
    const { data: countryRows } = await supabase
      .from('profiles')
      .select('country_code')
      .eq('account_status', 'active')
      .not('country_code', 'is', null);
    homeCountryCodes = Array.from(new Set((countryRows || []).map((r) => normalizeCountryCode(r.country_code || '')).filter(Boolean)));
    if (homeCountryCodes.length === 0) return [];
  }
  unlockedCountryCodes = Array.from(new Set(unlockedCountryCodes));
  const homeSet = new Set(homeCountryCodes);

  const POOL_LIMIT = 80;
  type ProfileRow = Omit<CircleProfile, 'firstImage'>;

  const fetchRows = async (
    codes: string[],
    archived: boolean,
    excludedIds: string[],
    limit: number,
    applyRadius: boolean
  ): Promise<ProfileRow[]> => {
    if (codes.length === 0 || limit <= 0) return [];
    const { data, error } = await supabase.rpc('get_random_discover_profiles', {
      p_country_codes: codes,
      p_allowed_genders: allowedGenders,
      p_archived: archived,
      p_excluded_ids: excludedIds,
      p_limit: limit,
      p_lat: applyRadius && hasCoords ? userLat : null,
      p_lon: applyRadius && hasCoords ? userLon : null,
      p_radius_degrees: applyRadius ? radiusDegrees : null,
    });
    return (!error && Array.isArray(data)) ? (data as unknown as ProfileRow[]) : [];
  };

  // Same active-then-archived top-up Discover uses for its own feed - without
  // this, Circle silently starved any time the active-only pool was thin.
  const excludedIds = Array.from(excluded);
  const homeLimit = unlockedCountryCodes.length > 0 ? Math.ceil(POOL_LIMIT / 2) : POOL_LIMIT;
  const unlockedLimit = unlockedCountryCodes.length > 0 ? POOL_LIMIT - homeLimit : 0;

  const [homeActive, unlockedActive] = await Promise.all([
    fetchRows(homeCountryCodes, false, excludedIds, homeLimit, true),
    fetchRows(unlockedCountryCodes, false, excludedIds, unlockedLimit, false),
  ]);

  const rows: ProfileRow[] = [...homeActive, ...unlockedActive];
  if (rows.length < POOL_LIMIT) {
    const archivedExcludedIds = Array.from(new Set([...excludedIds, ...rows.map((p) => p.id)]));
    const missing = POOL_LIMIT - rows.length;
    const [homeArchived, unlockedArchived] = await Promise.all([
      fetchRows(homeCountryCodes, true, archivedExcludedIds, missing, true),
      fetchRows(unlockedCountryCodes, true, archivedExcludedIds, unlockedCountryCodes.length > 0 ? Math.ceil(missing / 2) : 0, false),
    ]);
    const seen = new Set(rows.map((p) => p.id));
    [...homeArchived, ...unlockedArchived].forEach((p) => {
      if (!seen.has(p.id) && rows.length < POOL_LIMIT) { seen.add(p.id); rows.push(p); }
    });
  }

  const eligible = rows
    .filter((p) => matchesReciprocalPreference(currentUser.gender, p.preference))
    .filter((p) => {
      if (!p.date_of_birth) return false;
      const age = calculateAge(p.date_of_birth);
      return age >= minAge && age <= maxAge;
    })
    // The RPC's radius is a rough lat/lon bounding box (cheap to index, not
    // a true circle) - this narrows it to the real distance, same
    // "client-side enforcement" step Discover does. Only applies to the
    // viewer's own country: unlocked countries are deliberately unbounded.
    .filter((p) => {
      if (!hasCoords || !p.latitude || !p.longitude) return true;
      if (!homeSet.has(normalizeCountryCode(p.country_code || ''))) return true;
      return calculateDistance(userLat as number, userLon as number, p.latitude, p.longitude) <= maxDistanceKm;
    });

  const ids = eligible.map((p) => p.id);
  const { data: imageRows } = ids.length
    ? await supabase.from('user_images').select('user_id, image_url, image_order').in('user_id', ids).eq('is_approved', true).neq('image_order', -1).order('image_order', { ascending: true })
    : { data: [] as { user_id: string; image_url: string }[] };

  const firstImageByUser: Record<string, string> = {};
  (imageRows || []).forEach((row) => { if (!firstImageByUser[row.user_id]) firstImageByUser[row.user_id] = row.image_url; });

  return eligible
    .filter((p) => firstImageByUser[p.id])
    .map((p) => ({ ...p, favorites: parseFavorites(p.favorites), firstImage: firstImageByUser[p.id] }));
};

export type CircleRowKey = 'recommended' | 'similar';

// Persisted snapshot of exactly who's shown in a Recommended/Similar row -
// see supabase/migrations/20260918000000_circle_row_batches.sql. The whole
// point is stability: once a batch is stored, it stays until every person in
// it has been decided (liked/passed/matched/blocked, from anywhere in the
// app), not just until the next re-ranking happens to prefer someone else.
export const fetchStoredCircleBatch = async (userId: string, rowKey: CircleRowKey): Promise<string[] | null> => {
  const { data } = await supabase
    .from('circle_row_batches')
    .select('profile_ids')
    .eq('user_id', userId)
    .eq('row_key', rowKey)
    .maybeSingle();
  return (data?.profile_ids as string[] | undefined) ?? null;
};

// Empty array clears the stored row entirely (nothing left to reconcile
// against next time) rather than leaving a stale empty-array row behind.
export const saveCircleBatch = async (userId: string, rowKey: CircleRowKey, profileIds: string[]): Promise<void> => {
  if (profileIds.length === 0) {
    await supabase.from('circle_row_batches').delete().eq('user_id', userId).eq('row_key', rowKey);
    return;
  }
  await supabase
    .from('circle_row_batches')
    .upsert(
      { user_id: userId, row_key: rowKey, profile_ids: profileIds, updated_at: new Date().toISOString() },
      { onConflict: 'user_id,row_key' }
    );
};

// Reconstructs full CircleProfile records (with photo) for specific ids -
// used when reconciling a stored batch: a member who's still genuinely
// undecided (not in fetchCircleExclusionIds) but simply wasn't drawn into
// this call's random pool sample still needs their profile/photo fetched
// directly, rather than being dropped for a reason that has nothing to do
// with whether they've been decided.
export const fetchCircleProfilesByIds = async (ids: string[]): Promise<CircleProfile[]> => {
  if (ids.length === 0) return [];
  const { data: rows, error } = await supabase
    .from('profiles')
    .select('id, first_name, last_name, bio, city, country, country_code, occupation, education_level, date_of_birth, interests, gender, preference, relationship_intent, love_style, pets, communication_style, family_plans, social_media, favorites, adinkra_symbols, languages, introvert_extrovert, spontaneous_planner, messy_organized, smoking, drinking, exercise_level, sleeping_schedule, last_login_at, is_verified, max_distance, distance_preference, latitude, longitude, fun_fact, perfect_first_date, last_googled')
    .in('id', ids)
    .eq('account_status', 'active')
    .eq('is_admin', false)
    .eq('is_archived', false);
  if (error || !Array.isArray(rows)) return [];

  const { data: imageRows } = await supabase
    .from('user_images')
    .select('user_id, image_url, image_order')
    .in('user_id', ids)
    .eq('is_approved', true)
    .neq('image_order', -1)
    .order('image_order', { ascending: true });

  const firstImageByUser: Record<string, string> = {};
  (imageRows || []).forEach((row) => { if (!firstImageByUser[row.user_id]) firstImageByUser[row.user_id] = row.image_url; });

  type ProfileRow = Omit<CircleProfile, 'firstImage'>;
  return (rows as unknown as ProfileRow[])
    .filter((p) => firstImageByUser[p.id])
    .map((p) => ({ ...p, favorites: parseFavorites(p.favorites), firstImage: firstImageByUser[p.id] }));
};

/**
 * Validates a directly linked profile against the same eligibility rules as Circle.
 *
 * `fromNotification`: the link came from a push that named this person ("Ama,
 * you might like Kofi"). Those are picked server-side within the viewer's
 * countries and preferences, but not always inside their age range or
 * distance (when nobody inside them was left to recommend), and rejecting
 * them there turned the tap into "Profile unavailable". For these the
 * browsing filters (age, distance) are skipped; everything that makes someone
 * genuinely unavailable still applies - already liked/passed/matched, a block
 * either way, gender/preference and country.
 */
export const isCircleProfileEligible = async (
  currentUser: CurrentUser,
  profile: CircleProfile,
  isPremium?: boolean,
  options: { fromNotification?: boolean } = {}
): Promise<boolean> => {
  if (!currentUser.id || profile.id === currentUser.id) return false;
  const excluded = await fetchCircleExclusionIds(currentUser.id);
  if (excluded.has(profile.id)) return false;
  if (!getCircleGenderFilter(currentUser.preference || 'everyone').includes(profile.gender)) return false;
  if (!matchesReciprocalPreference(currentUser.gender, profile.preference)) return false;

  const split = getCircleCountrySplit(currentUser, isPremium);
  const profileCountry = normalizeCountryCode(profile.country_code || '');
  if (profileCountry !== split.baseCountryCode && !split.unlockedCountryCodes.includes(profileCountry)) return false;
  if (options.fromNotification) return true;

  if (!profile.date_of_birth) return false;
  const age = calculateAge(profile.date_of_birth);
  if (age < (currentUser.min_age || 18) || age > (currentUser.max_age || 99)) return false;

  if (profileCountry === split.baseCountryCode) {
    const { userLat, userLon, hasCoords, maxDistanceKm } = getCircleDistanceParams(currentUser, isPremium);
    if (hasCoords && typeof profile.latitude === 'number' && typeof profile.longitude === 'number') {
      if (calculateDistance(userLat as number, userLon as number, profile.latitude, profile.longitude) > maxDistanceKm) return false;
    }
  }
  return true;
};

// ---------------------------------------------------------------------------------------------------------------
// Circle on the server deck ("v2"): get_circle_ranked
// ---------------------------------------------------------------------------------------------------------------
// One call gives the viewer's ranked people (same scores as the Discover deck, home / unlocked-country rules and every
// hard rule applied on the server) plus today's Drip Pick. Only the people a row can actually show get a photo lookup
// (ONE batched query), and people without an approved photo are left out, exactly like the pool above. Anything that
// goes wrong - function missing, error, slow (> 3 s) - answers null and Circle builds its rows the old way.

export interface CircleRankedPerson extends CircleProfile {
  slot: string;
  rank: number;
  reason: string | null;
}
export interface CircleRankedData {
  /** Today's mutual pick while it is open (shown above both rows), else null. */
  dripPick: CircleProfile | null;
  dripPickExpiresAt: string | null;
  /** Rank order, best first; everyone has a photo. */
  candidates: CircleRankedPerson[];
}

const CIRCLE_RANKED_TTL_MS = 60_000;
const CIRCLE_RANKED_TIMEOUT_MS = 3000;
/** Only the best-ranked people are looked up for photos: two rows of 4 never need more. */
const CIRCLE_RANKED_PHOTO_LOOKUP = 24;
const CIRCLE_RANKED_NO_PICK_TTL_MS = 5_000;
let circleRankedCache: { userId: string; at: number; ttl: number; promise: Promise<CircleRankedData | null> } | null = null;
export const resetCircleRankedCache = (): void => { circleRankedCache = null; };

type RawRanked = {
  profile_id?: string;
  slot?: string;
  rank?: number;
  reason?: string | null;
  profile?: (Record<string, unknown> & { id?: string }) | null;
};

const toCircleProfile = (raw: Record<string, unknown>, firstImage: string): CircleProfile =>
  ({ ...(raw as unknown as Omit<CircleProfile, 'firstImage'>), favorites: parseFavorites(raw.favorites), firstImage });

const loadCircleRanked = async (userId: string): Promise<CircleRankedData | null> => {
  try {
    const call = (supabase as unknown as { rpc: (fn: string, args?: Record<string, unknown>) => PromiseLike<{ data: unknown; error: unknown }> })
      .rpc('get_circle_ranked', { p_limit: 40 });
    const { data, error } = await Promise.race([
      Promise.resolve(call),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('circle ranked timeout')), CIRCLE_RANKED_TIMEOUT_MS)),
    ]);
    if (error || !data || typeof data !== 'object') return null;
    const body = data as { drip_pick?: { expires_at?: string; profile?: Record<string, unknown> & { id?: string } } | null; candidates?: RawRanked[] };
    const raw = (Array.isArray(body.candidates) ? body.candidates : [])
      .filter((c): c is RawRanked & { profile: Record<string, unknown> & { id: string } } => !!c?.profile && typeof c.profile.id === 'string' && c.profile.id !== userId)
      .slice(0, CIRCLE_RANKED_PHOTO_LOOKUP);
    const dripRaw = body.drip_pick?.profile && typeof body.drip_pick.profile.id === 'string' ? body.drip_pick.profile : null;

    const ids = Array.from(new Set([...raw.map((c) => c.profile.id), ...(dripRaw?.id ? [dripRaw.id] : [])]));
    const firstImageByUser: Record<string, string> = {};
    if (ids.length > 0) {
      const { data: imageRows } = await supabase
        .from('user_images')
        .select('user_id, image_url, image_order')
        .in('user_id', ids)
        .eq('is_approved', true)
        .neq('image_order', -1)
        .order('image_order', { ascending: true });
      (imageRows || []).forEach((row) => { if (!firstImageByUser[row.user_id]) firstImageByUser[row.user_id] = row.image_url; });
    }

    const seen = new Set<string>();
    const candidates: CircleRankedPerson[] = [];
    for (const c of raw) {
      const id = c.profile.id;
      if (seen.has(id) || !firstImageByUser[id]) continue;
      seen.add(id);
      candidates.push({
        ...toCircleProfile(c.profile, firstImageByUser[id]),
        slot: typeof c.slot === 'string' ? c.slot : 'best_fit',
        rank: typeof c.rank === 'number' ? c.rank : 0,
        reason: typeof c.reason === 'string' && c.reason.trim() ? c.reason.trim() : null,
      });
    }
    const dripPick = dripRaw && firstImageByUser[dripRaw.id as string] ? toCircleProfile(dripRaw, firstImageByUser[dripRaw.id as string]) : null;
    return { dripPick, dripPickExpiresAt: body.drip_pick?.expires_at ?? null, candidates };
  } catch {
    return null;
  }
};

/** Cached for a minute, so Recommended, Similar and the Drip Pick card share ONE call (and one photo lookup). */
export const fetchCircleRankedV2 = (userId: string, opts: { fresh?: boolean } = {}): Promise<CircleRankedData | null> => {
  if (!userId) return Promise.resolve(null);
  if (!opts.fresh && circleRankedCache && circleRankedCache.userId === userId && Date.now() - circleRankedCache.at < circleRankedCache.ttl) {
    return circleRankedCache.promise;
  }
  const promise = loadCircleRanked(userId);
  // Long enough for Recommended + Similar (built together) to share one call; an answer WITHOUT a Drip Pick is kept only
  // a few seconds, so a pick made since is never hidden for a minute.
  circleRankedCache = { userId, at: Date.now(), ttl: CIRCLE_RANKED_NO_PICK_TTL_MS, promise };
  void promise.then((r) => {
    if (!circleRankedCache || circleRankedCache.promise !== promise) return;
    if (r === null) circleRankedCache = null; // a failed attempt is not kept: the next ask tries again
    else if (r.dripPick) circleRankedCache.ttl = CIRCLE_RANKED_TTL_MS;
  });
  return promise;
};

/**
 * Today's Drip Pick, asked on its own (get_my_drip_pick: tiny, never cached) so the card shows when Circle opens and on
 * every return to the tab - not only when a ranked answer happened to carry it. null = no open pick, or the call failed
 * (callers then fall back to the ranked answer's pick, if any).
 */
export const fetchMyDripPick = async (): Promise<{ pick: CircleProfile; expiresAt: string | null } | null> => {
  try {
    const call = (supabase as unknown as { rpc: (fn: string) => PromiseLike<{ data: unknown; error: unknown }> }).rpc('get_my_drip_pick');
    const { data, error } = await Promise.race([
      Promise.resolve(call),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('drip pick timeout')), CIRCLE_RANKED_TIMEOUT_MS)),
    ]);
    if (error || !data || typeof data !== 'object') return null;
    const d = data as { expires_at?: string | null; state?: string; profile?: Record<string, unknown> & { id?: string } };
    if ((d.state && d.state !== 'open') || !d.profile || typeof d.profile.id !== 'string') return null;
    const id = d.profile.id;
    const { data: imageRows } = await supabase
      .from('user_images')
      .select('image_url, image_order')
      .eq('user_id', id)
      .eq('is_approved', true)
      .neq('image_order', -1)
      .order('image_order', { ascending: true })
      .limit(1);
    const first = imageRows?.[0]?.image_url;
    if (!first) return null;
    return { pick: toCircleProfile(d.profile, first), expiresAt: d.expires_at ?? null };
  } catch {
    return null;
  }
};

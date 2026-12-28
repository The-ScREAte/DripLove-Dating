/**
 * DiscoverPage - Main profile discovery and swiping interface
 * 
 * PERFORMANCE OPTIMIZATIONS (Dec 2025):
 * - Fast Android loading: Deferred heavy operations, instant cache display
 * - Swipe persistence: localStorage-based tracking survives app restarts
 * - Profile position persistence: Resumes from exact profile after refresh
 * - Session hardening: Only SIGNED_OUT events log out (see main.tsx)
 * 
 * KEY FEATURES:
 * - Persistent swipe tracking: Liked/passed profiles stored in localStorage
 * - Smart position resume: Returns to next profile in queue after refresh
 * - Background refills: Profiles load silently without blocking UI
 * - Cache-first strategy: Instant display from cache, then background refresh
 */

import { mixArchived } from './discover/mixArchived';
import { useMemberTier } from '@/hooks/useGoldMember';
import { FREE_SWIPES, FREE_UNDOS, SILVER_SWIPES, SILVER_UNDOS } from '@/constants/premiumPlans';
import OutOfSwipesCard from '@/components/discover/OutOfSwipesCard';
import { undoLimitToast } from '@/components/discover/undoLimitToast';
import { fetchBlockRows } from '@/utils/blockCounterparts';
import { hideLaunchSplash } from '@/utils/launchSplash';
import { boundingBoxDegrees } from '@/utils/geoBox';
import { useTranslation } from 'react-i18next';
import React, { useState, useEffect, useLayoutEffect, useCallback, useMemo, useRef, startTransition } from 'react';
import { useNavigate } from 'react-router-dom';
import { isAndroidPlatform } from '@/utils/platformUtils';
import { dropBlobUrl } from '@/utils/imageCache';
import { calculateAge } from '@/utils/dateUtils';
import { normalizeCountryCode } from '@/utils/countryCode';
import { getSwipeFatigueRescueCandidates, injectRescueProfiles } from '@/utils/activityWeighting';
import { useDiscoverAds } from './discover/useDiscoverAds';
import { AdData, MatchOrAd } from './discover/discoverTypes';
import { useDiscoverLikeBack } from './discover/useDiscoverLikeBack';
import {
  uniqUuids,
  todayStr,
  getUserFeedSeed,
  readCachedSwipeCount,
  writeCachedSwipeCount,
  getTrustedBaseCountryCode,
  isLocalCountryForFreeUser,
  mixByCountryRoundRobin,
  buildFeedSignature,
  buildSavedOrderKey,
  readPersistentItem,
  writePersistentItem,
  normalizeCountryCodeList,
  matchesReciprocalPreference,
} from './discover/discoverFeedUtils';
import { applyCompatibilityWeighting } from '@/utils/matchScoring';
import { trackLikedYouShown, trackLikedYouSwiped } from '@/utils/discoverTelemetry';

import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Heart, X, Crown, Gamepad2, Loader2 } from 'lucide-react';
import { supabase } from '@/integrations/supabase/client';
import { useToast } from '@/hooks/use-toast';
import { usePushNotifications } from '@/hooks/usePushNotifications';
import { useSubscription } from '@/hooks/useSubscription';
import { useExpandLayoutAnimation } from '@/hooks/useExpandLayoutAnimation';
import { useImagePreloader } from '@/hooks/useImagePreloader';
import { calculateDistance } from '@/constants/locationData';
import { checkAndTriggerRefill } from '@/utils/performanceOptimizer';
import { locationService } from '@/services/locationService';
import { calculateProfileCompletion, getTodaySwipeCount, getTodaySwipeCountStrict } from '@/utils/profileCompletion';
import { parseFavorites } from '@/constants/favorites';
import { readCachedPremiumStatus } from '@/utils/premiumStatusCache';
import { getLanguageName } from '@/utils/languageNames';
import MatchCard from './discover/MatchCard';
import SwipeButtons from './discover/SwipeButtons';
import { NextCardPreview } from './discover/NextCardPreview';
import SwipeGuide from './discover/SwipeGuide';
import { DiscoverSkeleton, DiscoverEmptyState } from './discover/DiscoverStates';
import { useBackClose } from '@/utils/backStack';
import { buildSlides } from './discover/MatchCardHelpers';
import { getPendingTargetIds, loadPendingTargets } from '@/services/icebreaker';
import { fetchBoostedProfilesForMe, BOOSTED_FOR_ME_MAX } from '@/services/boost';
import { layoutBoostedDeck, emptyBoostDeckState, type BoostDeckState, type BoostedEntry } from '@/utils/boost';
import { noteBoostSwipe } from '@/components/boost/boostAttention';
import { noteCheckinSwipe } from '@/rating/checkinSwipe';
import { useCardSwipe, CARD_EXIT_MS, CARD_EXIT_EASE, CARD_REST_TRANSFORM, exitTransform, type SwipeDir } from './discover/useCardSwipe';
import { haptic } from '@/lib/feel';
import AdCard from './discover/AdCard';
import DiscoverTopBar, { type DiscoverCategory } from './discover/DiscoverTopBar';
// The filters sheet pulls in the profile editors (location search, chips) - ~40 KB that the first card does not need.
// It is loaded when the phone is idle after the first cards (or on the first tap of the filter button) instead.
const loadFiltersModal = () => import('./discover/DiscoverFiltersModal');
const DiscoverFiltersModal = React.lazy(loadFiltersModal);
import { compatibleSigns, oneSign, primarySign } from '@/utils/signCompatibility';
import { poolTiers, rankByCategoryPool } from '@/utils/categoryPoolRank';
import type { Database } from '@/integrations/supabase/types';
import { useFreeTrialOffer } from '@/hooks/useFreeTrialOffer';
import { recordRatingNegative } from '@/rating/ratingMoments';
import { requestPopup, openPremiumUpgrade, closePopup, popupTimesShown, useIsPopupActive, usePopupBusy } from '@/popups';
import { CurrentUser, PotentialMatch } from '@/types';
import { publishSwipeDecision } from '@/utils/swipeSync';
import { getGenderFilter } from '@/utils/genderPreference';
import { markAppContentReady } from '@/utils/appContentReady';
import { discoverSwipeRpc, undoPassRpc } from '@/utils/discoverSwipe';
import {
  cardViews,
  deckPreloadBatch,
  deckRefillThreshold,
  deckSkips,
  fetchDiscoverDeck,
  applyPendingDeckMode,
  getDeckModeNow,
  imageMetaRows,
  buildDeckExclusions,
  rememberServedCards,
  isDripPick,
  LOG_OLD_DECK_VIEWS,
  mapDeck,
  refreshDeckMode,
  reasonFor,
  serverDeckActive,
  swipeMetaOf,
  type DeckMode,
} from '@/services/deckV2';
import { recordProfileView } from '@/utils/profileViews';
import { deckEndKnown, END_RECHECK_GAP_MS, nextRecoveryDelayMs, refillCooldownMs, shouldResyncSwipeCount, urgentRefillGapMs, RECOVERY_BASE_DELAY_MS } from './discover/swipePipeline';

// How many lifetime swipes before an unverified user sees the "verify your
// identity" prompt (shown once, ever - see verifyPromptStorage.ts). Set to 1
// for now to validate the flow end to end; raise to ~15 once that's done.
const SWIPES_BEFORE_VERIFY_PROMPT = 1;

// Single source of truth for the daily swipe caps - must match the
// `update_user_usage` DB function's own `usage_limit` for 'swipe' (see
// supabase/migrations). Previously "29"/"200" were hardcoded separately in
// five different places in this file, which is exactly how they drift out
// of sync with each other and with the server.
// Profiles with no photos open on a designed "Meet {name}" card. The card waiting behind the front one shows that same
// card (not a dark placeholder), so the hand-over after a swipe has no colour jump. Cached so the preview keeps a stable
// prop and does not re-render on every state change of this large page.
const heroPreviewCache = new Map<string, ReturnType<typeof buildSlides>[number]>();
const heroPreviewFor = (match: { id: string }): ReturnType<typeof buildSlides>[number] | undefined => {
  const hit = heroPreviewCache.get(match.id);
  if (hit) return hit;
  try {
    const slide = buildSlides(match as never, [])[0];
    if (slide?.type !== 'card') return undefined;
    if (heroPreviewCache.size > 60) heroPreviewCache.clear();
    heroPreviewCache.set(match.id, slide);
    return slide;
  } catch {
    return undefined;
  }
};

const FREE_DAILY_SWIPE_LIMIT = FREE_SWIPES;
// Gold and grandfathered Premium are unlimited (server: update_user_usage limit -1; llms.txt FAQ). Silver is capped
// separately (SILVER_SWIPES, see dailySwipeLimit in the component).
const PREMIUM_DAILY_SWIPE_LIMIT = Number.POSITIVE_INFINITY;
// Free undos per day: must match undo_pass / update_user_usage's 'reverse_dislike' limit (FREE_UNDOS on the live database).
const FREE_DAILY_UNDO_LIMIT = FREE_UNDOS;
// With this many real cards left, a refill runs on every swipe (see moveToNext).
const URGENT_REFILL_AT = 5;

// Free users are capped at this distance (km) regardless of their own
// max_distance/distance_preference setting. 5000 km covers a whole country (the radius is always
// additionally bounded by the home country), so free members see everyone in their own country;
// what premium adds is OTHER countries (see unlocked_countries), not a longer radius. This was independently
// redeclared as a local const under two different names
// (FREE_USER_MAX_DISTANCE, FREE_USER_MAX_DISTANCE_CACHE) plus two more raw
// "500" literals, in four separate places in this file - the same drift
// risk that caused the swipe-limit bug. One constant now.
const FREE_USER_MAX_DISTANCE_KM = 5000;
// Premium users can search further than free users, but still up to a
// concrete ceiling rather than being fully unbounded - matches the max on
// the distance slider in the profile's Location section. The radius is
// ALWAYS additionally bounded by the home country: a bigger radius never
// pulls in a neighbouring country's profiles.
const PREMIUM_USER_MAX_DISTANCE_KM = 5000;

// Below this profile-completion percentage, swiping is blocked once the user
// has already had a few free look-arounds. Was hardcoded as "70" and "5"
// independently in both handleLike and handlePass.
const PROFILE_COMPLETION_REQUIRED_PERCENT = 70;
const PROFILE_COMPLETION_GRACE_SWIPES = 8;

// Fallback age range used whenever a user hasn't set min_age/max_age -
// was independently re-typed as "18"/"99" in three separate places.
const DEFAULT_MIN_AGE = 18;
const DEFAULT_MAX_AGE = 99;

// How long a PASS keeps a profile excluded from the deck before it's
// eligible to reappear - a like is excluded permanently (no time window at
// all) and is intentionally not part of this constant. Was independently
// re-computed as `30 * 24 * 60 * 60 * 1000` in eight separate places in this
// file (matching the server's own `passes` query window in
// fetchPotentialMatchesData) - the same drift risk as the constants above.
const PASS_EXPIRY_MS = 30 * 24 * 60 * 60 * 1000;

// Fallback distance (km) used whenever a user hasn't set max_distance or
// distance_preference - was independently re-typed as a raw "50" in eight
// separate places across this file.
const DEFAULT_MAX_DISTANCE_KM = 50;


// Resumes the deck at whatever card the user was actually looking at, not
// index 0 - `driplove_last_profile_<userId>` is written by moveToNext() as
// the id of the card that becomes current right after a swipe, so resuming
// ON it (not past it) shows the same card the user hadn't swiped yet.
// BUG this fixes: this used to only run inside the cold-fetch path
// (fetchPotentialMatchesData) - the far more common "restore from the local
// deck cache" path on every subsequent refresh that same day unconditionally
// reset to index 0 instead, so a refresh/relaunch would jump back to
// whatever card happened to be first in the cached array - looking like a
// random different person every time, defeating the point of resuming at
// all. Both paths now share this one calculation.
const resolveResumeIndex = (profiles: { id: string }[], userId: string): number => {
  const savedId = readPersistentItem(`driplove_last_profile_${userId}`);
  const savedTime = parseInt(readPersistentItem(`driplove_last_profile_time_${userId}`) || '0');
  const twentyFourHours = 24 * 60 * 60 * 1000;
  const isSavedValid = Boolean(savedId) && Date.now() - savedTime < twentyFourHours;
  if (!isSavedValid || !savedId) return 0;

  const foundIndex = profiles.findIndex((p) => p.id === savedId);
  if (foundIndex === -1) return 0;
  return Math.min(foundIndex, profiles.length - 1);
};

// Paginated fetch for tables that can exceed Supabase's 1000-row default limit.
// Returns all matching rows by fetching in pages of `pageSize`.
const fetchAllRows = async <T,>(
  queryBuilder: () => ReturnType<ReturnType<typeof supabase.from>['select']>,
  pageSize = 1000
): Promise<T[]> => {
  const allRows: T[] = [];
  let offset = 0;
  while (true) {
    const { data, error } = await queryBuilder().range(offset, offset + pageSize - 1);
    if (error) throw error;
    const rows = (data ?? []) as T[];
    allRows.push(...rows);
    if (rows.length < pageSize) break; // last page
    offset += pageSize;
  }
  return allRows;
};

interface DiscoverPageProps {
  currentUser: CurrentUser;
  onNavigateToChat?: (userId: string) => void;
  onNavigateToProfile?: () => void;
  onNavigateToProfileSection?: (section: string) => void;
  onNavigateToAdvertise?: () => void;
  onNavigateToVerify?: () => void;
  isPremium?: boolean;
  profileCompletion?: number; // Pass from parent (Profile page calculates it)
  isActiveTab?: boolean; // Whether this tab is currently the visible one (parent keeps it mounted via display:none)
}

interface PassedUser {
  user_id: string;
  passed_at: Date;
}

interface UserImageRow {
  image_url: string;
  is_approved: boolean | null;
  moderation_status: string | null;
}

type ProfileRow = Pick<
  CurrentUser,
  | 'id'
  | 'first_name'
  | 'last_name'
  | 'bio'
  | 'city'
  | 'country'
  | 'country_code'
  | 'occupation'
  | 'education_level'
  | 'date_of_birth'
  | 'interests'
  | 'favorites'
  | 'gender'
  | 'preference'
  | 'max_distance'
  | 'distance_preference'
  | 'is_verified'
  | 'latitude'
  | 'longitude'
  | 'fun_fact'
  | 'perfect_first_date'
  | 'last_googled'
  | 'relationship_intent'
  | 'smoking'
  | 'drinking'
  | 'exercise_level'
  | 'sleeping_schedule'
  | 'introvert_extrovert'
  | 'spontaneous_planner'
  | 'messy_organized'
  | 'adinkra_symbols'
  | 'created_at'
  | 'last_login_at'
  | 'current_streak'
  | 'height_cm'
  | 'languages'
  | 'family_plans'
  | 'communication_style'
  | 'love_style'
  | 'pets'
  | 'social_media'
> & {
  // Set client-side only when a row was fetched via the archived-users
  // mix-in, before it's converted to a PotentialMatch - never a real column
  // read from the query itself (is_archived IS a real column, but this
  // marks "was deliberately mixed in as archived," which is narrower).
  __isArchivedMixin?: boolean;
};

const toPotentialMatch = (
  profile: ProfileRow,
  extras?: { images?: string[]; distance?: number }
): PotentialMatch => {
  const interestsRaw = profile.interests;
  const interests = Array.isArray(interestsRaw)
    ? interestsRaw.filter((i): i is string => typeof i === 'string')
    : [];

  const favorites = parseFavorites(profile.favorites);

  // One sign per member: an older multi-sign profile shows (and matches on) its first.
  const adinkraRaw = profile.adinkra_symbols;
  const adinkra_symbols = Array.isArray(adinkraRaw) ? oneSign(adinkraRaw as (string | null)[]) : undefined;

  const asStringArray = (raw: unknown): string[] | undefined =>
    Array.isArray(raw) ? raw.filter((i): i is string => typeof i === 'string') : undefined;

  return {
    id: profile.id,
    first_name: profile.first_name ?? '',
    last_name: profile.last_name ?? '',
    bio: profile.bio ?? '',
    city: profile.city ?? '',
    country: profile.country ?? '',
    country_code: profile.country_code ?? '',
    occupation: profile.occupation ?? '',
    education_level: profile.education_level ?? '',
    date_of_birth: profile.date_of_birth ?? '',
    interests,
    favorites,
    images: extras?.images ?? [],
    is_verified: profile.is_verified ?? undefined,
    gender: profile.gender ?? '',
    preference: profile.preference ?? undefined,
    max_distance: profile.max_distance ?? undefined,
    distance_preference: profile.distance_preference ?? undefined,
    latitude: profile.latitude ?? undefined,
    longitude: profile.longitude ?? undefined,
    fun_fact: profile.fun_fact ?? undefined,
    perfect_first_date: profile.perfect_first_date ?? undefined,
    last_googled: profile.last_googled ?? undefined,
    relationship_intent: profile.relationship_intent ?? undefined,
    smoking: profile.smoking ?? undefined,
    drinking: profile.drinking ?? undefined,
    exercise_level: profile.exercise_level ?? undefined,
    sleeping_schedule: profile.sleeping_schedule ?? undefined,
    introvert_extrovert: profile.introvert_extrovert ?? undefined,
    spontaneous_planner: profile.spontaneous_planner ?? undefined,
    messy_organized: profile.messy_organized ?? undefined,
    adinkra_symbols,
    height_cm: profile.height_cm ?? undefined,
    languages: asStringArray(profile.languages),
    family_plans: profile.family_plans ?? undefined,
    communication_style: asStringArray(profile.communication_style),
    love_style: asStringArray(profile.love_style),
    pets: asStringArray(profile.pets),
    social_media: profile.social_media ?? undefined,
    distance: extras?.distance,
    is_archived: profile.__isArchivedMixin || undefined,
    last_login_at: profile.last_login_at ?? undefined,
  };
};

// Helper function to check if a match is an ad (stable module-scope type guard)
const isAd = (match: PotentialMatch | AdData): match is AdData => {
  return (match as AdData).isAd === true;
};

// Results that came from the server deck (see the "SERVER DECK" block in fetchPotentialMatchesData). The callers read
// this to leave the server's order alone and to refill with whole decks; an old-path result is never in the set.
const serverDeckResults = new WeakSet<object>();
const isServerDeckResult = (r: unknown): boolean => !!r && typeof r === 'object' && serverDeckResults.has(r as object);

// Dedupe helper (prevent profile duplicates without blocking ad repeats)
// Also filters out locally swiped profiles to prevent them from reappearing
const mergeDecksWithoutProfileDupes = (prev: MatchOrAd[], incoming: MatchOrAd[], localSwipedIds?: Map<string, { action: 'like' | 'pass', timestamp: number }>) => {
  const seenProfileIds = new Set<string>();
  for (const item of prev) {
    if (!isAd(item)) seenProfileIds.add(item.id);
  }

  // Also track locally swiped profiles to exclude them
  const swipedIds = new Set<string>();
  if (localSwipedIds) {
    const now = Date.now();
    const thirtyDaysMs = PASS_EXPIRY_MS;
    for (const [id, data] of localSwipedIds.entries()) {
      // Always exclude liked profiles, only exclude passed profiles if less than 30 days old
      if (data.action === 'like' || (now - data.timestamp) < thirtyDaysMs) {
        swipedIds.add(id);
      }
    }
  }

  const result: MatchOrAd[] = [...prev];
  for (const item of incoming) {
    if (isAd(item)) {
      result.push(item);
      continue;
    }
    // Skip if already in deck or if locally swiped
    if (seenProfileIds.has(item.id) || swipedIds.has(item.id)) continue;
    seenProfileIds.add(item.id);
    result.push(item);
  }

  return result;
};

type WindowWithIntervals = Window & {
  continuousLoadingInterval?: number | null;
  chatMatchesCache?: Map<string, unknown>;
};

// My Energy works from the viewer's own answers (goal + personality sliders); with neither it asks for them.
const hasOwnEnergy = (u: unknown): boolean => {
  const p = (u ?? {}) as { introvert_extrovert?: number | null; spontaneous_planner?: number | null; messy_organized?: number | null };
  const v = [p.introvert_extrovert, p.spontaneous_planner, p.messy_organized];
  if (v.some((x) => typeof x !== 'number')) return false;
  return !v.every((x) => x === 50);
};
const hasOwnGoal = (u: unknown): boolean => {
  const g = String(((u ?? {}) as { relationship_intent?: string | null }).relationship_intent ?? '').trim().toLowerCase();
  return ['serious', 'casual', 'open_to_anything', 'long-term', 'not-sure'].includes(g);
};

const DiscoverPage = ({ currentUser, onNavigateToChat, onNavigateToProfile, onNavigateToProfileSection, onNavigateToAdvertise, onNavigateToVerify, isPremium, profileCompletion: parentProfileCompletion, isActiveTab = true }: DiscoverPageProps) => {
  const { t } = useTranslation();
  const navigate = useNavigate();

  
  // Top filter bar: "Mine" is the existing deck below, unchanged. "Double
  // Date" is a placeholder for now (a "coming soon" overlay instead of doing
  // nothing on tap). "Sign Match" is the same deck, same fetch/cache/image
  // pipeline, narrowed to people who share at least one of the viewer's own
  // signs (see narrowForCategory) - read via a ref (not the
  // state var directly) from inside fetchPotentialMatches/loadMoreMatches so
  // those don't need discoverCategory added to their own already-long
  // useCallback dependency arrays just to avoid a stale closure.
  const [discoverCategory, setDiscoverCategory] = useState<DiscoverCategory>('mine');
  const discoverCategoryRef = useRef(discoverCategory);
  useEffect(() => {
    discoverCategoryRef.current = discoverCategory;
  }, [discoverCategory]);

  // Match tabs (Sign Match, My Energy). Each has a pool from the server - the people who fit the viewer,
  // with a closeness score - and while that tab is open every deck query is narrowed to its pool
  // (discoverRpc) and the deck shows the closest first (narrowForCategory). The normal deck rules (countries,
  // gender, age, distance, blocks, already swiped) still apply on top.
  //   signMatch: get_sign_match_pool   - how close their cultural sign is to mine (signMatchScore, 0-100)
  //   energy:    get_energy_match_pool - same relationship goal + closest personality (out of 100)
  // Both rank EVERYONE the deck could show (archived included), closest first - nobody is filtered out, so
  // as long as For You has people, so do these. Without a pool (unavailable) Sign Match falls back to the
  // normal deck; My Energy shows nobody rather than the wrong order.
  // tier: 0 active, 1-2 archived with a photo (recent, old), 3-4 archived without one - see rankByCategoryPool.
  type CategoryPool = { key: string; ids: string[]; score: Map<string, number>; tier: Map<string, number>; at: number };
  const categoryPoolsRef = useRef<Partial<Record<DiscoverCategory, CategoryPool | null>>>({});
  const poolCategory = (c: DiscoverCategory): boolean => c === 'signMatch' || c === 'energy';
  const currentUserRef = useRef(currentUser);
  currentUserRef.current = currentUser;
  const ensureCategoryPool = useCallback(async (category: DiscoverCategory, genders: string[]): Promise<void> => {
    if (!poolCategory(category)) return;
    const me = currentUserRef.current as (typeof currentUser & { introvert_extrovert?: number | null; spontaneous_planner?: number | null; messy_organized?: number | null; relationship_intent?: string | null }) | null | undefined;
    const g = [...genders].sort().join(',');
    let fn = '';
    let args: Record<string, unknown> = {};
    let key = '';
    if (category === 'signMatch') {
      const mine = primarySign(me?.adinkra_symbols);
      if (!mine) { categoryPoolsRef.current.signMatch = null; return; }
      const list = compatibleSigns(mine);
      fn = 'get_sign_match_pool';
      args = { p_signs: list.map((x) => x.sign), p_scores: list.map((x) => x.score), p_allowed_genders: genders, p_limit: 2000 };
      key = `${mine}|${g}`;
    } else {
      fn = 'get_energy_match_pool';
      args = { p_allowed_genders: genders, p_limit: 2000 };
      key = `${me?.relationship_intent}|${me?.introvert_extrovert}/${me?.spontaneous_planner}/${me?.messy_organized}|${g}`;
    }
    const cur = categoryPoolsRef.current[category];
    if (cur && cur.key === key && Date.now() - cur.at < 10 * 60 * 1000) return;
    try {
      const { data, error } = await (supabase.rpc as unknown as (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: unknown }>)(fn, args);
      if (error || !Array.isArray(data)) {
        categoryPoolsRef.current[category] = category === 'signMatch' ? null : { key, ids: [], score: new Map(), tier: new Map(), at: Date.now() };
        return;
      }
      const rows = data as { id: string; score: number; tier?: number | null }[];
      categoryPoolsRef.current[category] = { key, ids: rows.map((r) => r.id), score: new Map(rows.map((r) => [r.id, Number(r.score) || 1])), tier: poolTiers(rows), at: Date.now() };
    } catch {
      categoryPoolsRef.current[category] = category === 'signMatch' ? null : { key, ids: [], score: new Map(), tier: new Map(), at: 0 };
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const activePool = (): CategoryPool | null => {
    const c = discoverCategoryRef.current;
    return poolCategory(c) ? categoryPoolsRef.current[c] ?? null : null;
  };
  // Every deck query goes through here: unchanged on For You; on a match tab, limited to that tab's pool.
  const discoverRpc = useCallback((params: Database['public']['Functions']['get_random_discover_profiles']['Args']) => {
    const pool = activePool();
    if (!pool) return supabase.rpc('get_random_discover_profiles', params);
    // The next best-ranked people not shown yet (closest first), a few hundred per query - each refill moves
    // further down the ranking until everyone has been seen.
    const excluded = new Set(params.p_excluded_ids ?? []);
    const within = Array.isArray(params.p_allowed_ids) ? new Set(params.p_allowed_ids) : null;
    const allowed: string[] = [];
    for (const id of pool.ids) {
      if (excluded.has(id) || (within && !within.has(id))) continue;
      allowed.push(id);
      if (allowed.length >= 300) break;
    }
    return supabase.rpc('get_random_discover_profiles', { ...params, p_allowed_ids: allowed });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // A match tab shows ONLY people who fit it - including the ones added on top of the deck (liked-you
  // inserts, Boost, rescue, recovery), which don't come through the deck queries above.
  const mySignsRef = useRef<string[]>([]);
  mySignsRef.current = oneSign(currentUser?.adinkra_symbols);
  const fitsCategory = useCallback((item: MatchOrAd | null | undefined): boolean => {
    const c = discoverCategoryRef.current;
    if (!item || !poolCategory(c) || isAd(item)) return true;
    const pool = categoryPoolsRef.current[c];
    if (!pool) return c === 'signMatch'; // Sign Match without its pool falls back to the normal deck
    return pool.score.has((item as PotentialMatch).id);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [showFiltersModal, setShowFiltersModal] = useState(false);
  // Mount the (lazy) filters sheet once it has been asked for or once the phone is idle after the first cards.
  const [filtersModalMounted, setFiltersModalMounted] = useState(false);
  const [potentialMatches, setPotentialMatches] = useState<MatchOrAd[]>([]);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [imageIndex, setImageIndex] = useState(0);
  const [isLoading, setIsLoading] = useState(true);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  // Single-flight guard for background refills. `isLoadingMore` is React state, so two triggers in the same
  // tick (auto-refill effect + the per-swipe urgent refill) can both read a stale `false`; this ref cannot.
  const loadMoreInFlightRef = useRef(false);
  // Consecutive refills that brought nobody new (or failed). Drives the exponential back-off below so a drained
  // pool is not re-queried every few seconds forever.
  const refillEmptyStreakRef = useRef(0);
  // When a background refill last found nobody new (0 = it found people). Lets the empty state show with no delay.
  const deckEndConfirmedAtRef = useRef(0);
  const [hasCompletedInitialFetch, setHasCompletedInitialFetch] = useState(false);
  const hasCompletedInitialFetchRef = useRef(false);
  // Tells the sign-up hand-off screen (Index.tsx) the first tab has real content.
  useEffect(() => {
    if (hasCompletedInitialFetch) markAppContentReady();
  }, [hasCompletedInitialFetch]);
  useEffect(() => {
    if (showFiltersModal) setFiltersModalMounted(true);
  }, [showFiltersModal]);
  useEffect(() => {
    if (!hasCompletedInitialFetch || filtersModalMounted) return undefined;
    let idleId: number | null = null;
    const w = window as Window & { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number; cancelIdleCallback?: (id: number) => void };
    const timer = window.setTimeout(() => {
      const warm = () => { void loadFiltersModal().then(() => setFiltersModalMounted(true), () => {}); };
      if (typeof w.requestIdleCallback === 'function') idleId = w.requestIdleCallback(warm, { timeout: 4000 });
      else warm();
    }, 4000);
    return () => {
      window.clearTimeout(timer);
      if (idleId !== null) w.cancelIdleCallback?.(idleId);
    };
  }, [hasCompletedInitialFetch, filtersModalMounted]);
  // First real card after the loading skeleton: one soft fade/rise. The class is on from the very first
  // content render (sawSkeletonRef) so there is no full-opacity frame before it, and removed again after
  // it has played so tab switches - which restart CSS animations - never replay it.
  const hasDeckContent = potentialMatches.length > 0;
  const sawSkeletonRef = useRef(false);
  const [freshReveal, setFreshReveal] = useState(false);
  useEffect(() => {
    if (!hasDeckContent) {
      sawSkeletonRef.current = true;
      return undefined;
    }
    if (!sawSkeletonRef.current) return undefined;
    sawSkeletonRef.current = false;
    setFreshReveal(true);
    const id = window.setTimeout(() => setFreshReveal(false), 600);
    return () => window.clearTimeout(id);
  }, [hasDeckContent]);
  useEffect(() => {
    hasCompletedInitialFetchRef.current = hasCompletedInitialFetch;
  }, [hasCompletedInitialFetch]);
  const potentialMatchesRef = useRef<MatchOrAd[]>([]);
  useEffect(() => {
    potentialMatchesRef.current = potentialMatches;
    // Developer check only (driplove_debug_swipe=1 on this device): the next cards of each tab, by id.
    if (isSwipeDebugEnabled()) {
      const w = window as unknown as { __driplove_decks?: Record<string, string[]> };
      w.__driplove_decks = { ...(w.__driplove_decks ?? {}), [discoverCategoryRef.current]: potentialMatches.filter((m) => !isAd(m)).slice(0, 12).map((m) => m.id) };
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [potentialMatches]);
  // Mirrors currentIndex - read by the category-switch effect below to
  // snapshot exactly where the viewer was in the deck being left, without
  // needing currentIndex itself in that effect's dependency array (which
  // would re-run it on every swipe, not just an actual tab change).
  const currentIndexRef = useRef(0);
  useEffect(() => {
    currentIndexRef.current = currentIndex;
  }, [currentIndex]);
  const [noMoreProfiles, setNoMoreProfiles] = useState(false); // Track when truly no more profiles available
  const noMoreProfilesRef = useRef(false);
  useEffect(() => {
    noMoreProfilesRef.current = noMoreProfiles;
  }, [noMoreProfiles]);
  const [emptyStateMode, setEmptyStateMode] = useState<'exhausted' | 'transient-error'>('exhausted');
  const emptyStateModeRef = useRef<'exhausted' | 'transient-error'>('exhausted');
  useEffect(() => {
    emptyStateModeRef.current = emptyStateMode;
  }, [emptyStateMode]);

  // Premium-only: avoid showing the empty card when the local pool ends.
  // We auto-retry once; only show the empty card if that retry also yields nothing.
  const premiumEmptyAutoRetryRef = useRef(false);
  const [premiumTrulyEmptyAfterRetry, setPremiumTrulyEmptyAfterRetry] = useState(false);

  const [passedUsers, setPassedUsers] = useState<PassedUser[]>([]);
  const [showMoreInfo, setShowMoreInfo] = useState(false);
  // The upgrade page, match celebration, verify nudge and swipe tutorial are all popups owned by
  // the popup coordinator (src/popups): this page only ASKS for them, it never opens its own.
  const [isOutOfSwipes, setIsOutOfSwipes] = useState(false);
  // Mirror for callbacks that must not wait for a render (the per-swipe refill runs inside a state updater).
  const isOutOfSwipesRef = useRef(false);
  useEffect(() => {
    isOutOfSwipesRef.current = isOutOfSwipes;
  }, [isOutOfSwipes]);
  // The out-of-swipes screen is itself the upsell: keep every other calm popup off it.
  usePopupBusy('blocking-screen', isOutOfSwipes);

  // Hitting the swipe limit is a frustration moment: the rating engine stays
  // quiet for a while afterwards.
  useEffect(() => {
    if (isOutOfSwipes) recordRatingNegative('out_of_swipes');
  }, [isOutOfSwipes]);

  // Store users who liked the current user (for "they liked you" notification)
  const [usersWhoLikedMeIds, setUsersWhoLikedMeIds] = useState<string[]>([]);
  // Which deck this member gets: 'v2' = the server builds it (order, "liked you" cards, Boost cards, rescue are all
  // decided there), 'legacy' = everything below works exactly as it always did. null = still being asked; that is
  // treated as legacy for everything except the scheduled "liked you" reveals, which wait for the answer.
  const [deckMode, setDeckMode] = useState<DeckMode | null>(() => (currentUser?.id ? getDeckModeNow(currentUser.id) : null));
  const deckModeRef = useRef<DeckMode | null>(deckMode);
  deckModeRef.current = deckMode;
  // The server-deck rules (no scheduled reveals, no rescue, no client Boost layout, next-3 preload, refill at 10) apply
  // ONLY while the cards on screen really came from the server deck and this is the For You tab. If a v2 member's deck
  // call failed and old-path cards loaded, or on any other tab, everything runs exactly as it always did.
  const firstRealCard = potentialMatches.find((m): m is PotentialMatch => !isAd(m));
  const serverDeckInUse = serverDeckActive(deckMode, discoverCategory, firstRealCard);
  const serverDeckRef = useRef(serverDeckInUse);
  serverDeckRef.current = serverDeckInUse;
  const effectiveDeckMode: DeckMode | null = deckMode === null ? null : serverDeckInUse ? 'v2' : 'legacy';
  const skip = deckSkips(effectiveDeckMode);
  // Nobody waits for the deck type: the answer saved on this device is used at once, and the server is asked in the
  // background (the answer is saved for next time; a change applies at the next refill - see fetchPotentialMatchesData).
  useEffect(() => {
    if (!currentUser?.id) return undefined;
    const id = currentUser.id;
    let cancelled = false;
    void Promise.resolve().then(() => { if (!cancelled) setDeckMode(getDeckModeNow(id)); });
    void refreshDeckMode(id);
    return () => { cancelled = true; };
  }, [currentUser?.id]);
  // New: Store images by userId for instant access
  const [userImages, setUserImages] = useState<{ [key: string]: string[] }>({});
  // `preloadProfileImages` is memoized and runs off the UI thread; keep a ref so we don't
  // accidentally re-fetch images due to a stale `userImages` closure.
  const userImagesRef = useRef<{ [key: string]: string[] }>({});
  useEffect(() => {
    userImagesRef.current = userImages;
  }, [userImages]);

  // Persist just the current + next card's own photo URLs (not the whole
  // `userImages` map - this only needs to survive long enough to paint the
  // very first frame after a relaunch). The deck itself is cached, but a
  // deck entry always has `images: []` by construction (see toPotentialMatch
  // callers) - actual URLs only ever live in `userImages`, which starts empty
  // on every fresh mount, so restoring the deck from cache still needed one
  // live query before any photo could render. Caching these two profiles'
  // URLs lets that first paint happen with zero network wait instead.
  useEffect(() => {
    if (!currentUser?.id) return;
    const current = potentialMatches[currentIndex];
    const next = potentialMatches[currentIndex + 1];
    const toCache: { [key: string]: string[] } = {};
    if (current && !isAd(current) && userImages[current.id]?.length) {
      toCache[current.id] = userImages[current.id];
    }
    if (next && !isAd(next) && userImages[next.id]?.length) {
      toCache[next.id] = userImages[next.id];
    }
    if (Object.keys(toCache).length === 0) return;
    try {
      localStorage.setItem(
        `driplove_last_card_images_${currentUser.id}`,
        JSON.stringify({ ts: Date.now(), images: toCache })
      );
    } catch {
      // ignore (private mode / storage full)
    }
  }, [userImages, potentialMatches, currentIndex, currentUser?.id]);
  // Optional per-photo label/caption (set in ImageManagement.tsx), keyed by the
  // photo's own image_url - global across every profile fetched rather than
  // per-profile, since image_url is already unique and this is simpler to
  // merge as new profiles/images stream in from the several fetch paths below.
  const [imageCaptions, setImageCaptions] = useState<Record<string, { label?: string | null; caption?: string | null }>>({});
  const mergeImageCaptions = useCallback((rows: Array<{ image_url: string; label?: string | null; caption?: string | null }>) => {
    const withContent = rows.filter((r) => r.label || r.caption);
    if (withContent.length === 0) return;
    setImageCaptions((prev) => {
      const next = { ...prev };
      for (const row of withContent) {
        next[row.image_url] = { label: row.label ?? null, caption: row.caption ?? null };
      }
      return next;
    });
  }, []);
  // Merges in the global (image_url-keyed) captions map so MatchCard can look
  // up the currently-shown photo's caption off match.imageCaptions without
  // every profile-construction site elsewhere needing to know about captions.
  // Declared here (unconditionally, alongside the other top-level hooks) -
  // not further down near where it's used - because several early returns
  // between here and there (out of swipes, premium upsell, match animation)
  // would otherwise make this hook run conditionally, which React's rules of
  // hooks forbid and can crash the component when those states toggle.
  const currentMatchWithCaptions = useMemo(() => {
    const current = potentialMatches[currentIndex];
    // Every call site falls back to `currentMatch` (already non-ad-checked)
    // via `currentMatchWithCaptions || currentMatch`, so returning undefined
    // here for the ad case is equivalent to returning the ad itself - but
    // typed correctly as PotentialMatch | undefined instead of including
    // AdData, which is what MatchCard's `match` prop actually accepts.
    if (!current || isAd(current)) return undefined;
    return { ...current, imageCaptions } as PotentialMatch;
  }, [potentialMatches, currentIndex, imageCaptions]);
  // Store distances from location service
  const [userDistances, setUserDistances] = useState<{ [key: string]: number }>({});
  // Store preloaded blob URLs for instant image rendering
  const [preloadedBlobImages, setPreloadedBlobImages] = useState<{ [key: string]: { [url: string]: string } }>({});
  // Store fetched language names to avoid DB calls in MatchCard
  const [userLanguages, setUserLanguages] = useState<{ [key: string]: string }>({});
  const [reverseUsageToday, setReverseUsageToday] = useState(0);
  // Local computed completion (fallback when parent/DB completion is unavailable)
  const [computedProfileCompletion, setComputedProfileCompletion] = useState(0);
  const [, setUserProfileImages] = useState<UserImageRow[]>([]);
  // DB is the source of truth; keep a local cache for refresh/app restarts.
  // Do NOT default to 0; unknown count must block swiping until DB fetch completes.
  const [todaySwipeCount, setTodaySwipeCount] = useState<number | null>(null);
  const [hasLoadedSwipeCountFromDb, setHasLoadedSwipeCountFromDb] = useState(false);
  const [isArchivedFallback, setIsArchivedFallback] = useState(false); // Two-phase: true when showing archived profiles
  
  // Track consecutive non-match swipes (used for fatigue rescue)
  const [noMatchStreak, setNoMatchStreak] = useState(0);
  const FATIGUE_RESCUE_THRESHOLD = 8; // Trigger rescue after 8 non-match swipes

  // Cooldown to avoid repeated rescues
  const lastRescueRef = useRef<number>(0);
  const RESCUE_COOLDOWN_MS = 3 * 60 * 1000; // 3 minutes
  
  // Dynamic content height management
  const contentRef = useRef<HTMLDivElement>(null);
  const [, setContentHeight] = useState(0);
  // PHASE 0: Required refs (must exist before any fetching logic)
  const initializedUserRef = useRef<string | null>(null);
  const lastPremiumActiveRef = useRef<boolean | null>(null);
  const fetchSequenceRef = useRef(0);
  // Suppress immediate full fetch when we have fresh cached data and the component remounts
  const suppressFetchRef = useRef(false);
  // Track optimistic/pending swipes to avoid local overshoot while background RPCs complete
  const pendingSwipesRef = useRef(0);
  // Track locally swiped profile IDs with action type and timestamp
  // Stored as: { [userId]: { action: 'like' | 'pass', timestamp } }
  // CRITICAL: Use a stable ref that gets initialized from storage on mount
  const getStoredSwipedIds = useCallback((): Map<string, { action: 'like' | 'pass', timestamp: number }> => {
    if (!currentUser?.id) return new Map();
    // Merge both localStorage and sessionStorage to avoid one stale store hiding valid profiles.
    const key = `swiped_profiles_${currentUser.id}`;
    const parseStore = (raw: string | null) => {
      const parsed = new Map<string, { action: 'like' | 'pass'; timestamp: number }>();
      if (!raw) return parsed;
      try {
        const data = JSON.parse(raw);
        for (const [id, value] of Object.entries(data)) {
          if (value && typeof value === 'object' && 'action' in value && 'timestamp' in value) {
            const v = value as { action: string; timestamp: number };
            if ((v.action === 'like' || v.action === 'pass') && typeof v.timestamp === 'number' && Number.isFinite(v.timestamp)) {
              parsed.set(id, { action: v.action, timestamp: v.timestamp });
            }
          }
        }
      } catch {
        // ignore malformed store payload
      }
      return parsed;
    };

    let localRaw: string | null = null;
    let sessionRaw: string | null = null;
    try {
      localRaw = localStorage.getItem(key);
    } catch {
      // ignore
    }
    try {
      sessionRaw = sessionStorage.getItem(key);
    } catch {
      // ignore
    }

    const localMap = parseStore(localRaw);
    const sessionMap = parseStore(sessionRaw);
    const merged = new Map<string, { action: 'like' | 'pass'; timestamp: number }>();

    const upsert = (id: string, incoming: { action: 'like' | 'pass'; timestamp: number }) => {
      const existing = merged.get(id);
      if (!existing) {
        merged.set(id, incoming);
        return;
      }
      // Never downgrade a like to pass. Otherwise keep the newest timestamp.
      if (existing.action === 'like' && incoming.action === 'pass') return;
      if (existing.action === 'pass' && incoming.action === 'like') {
        merged.set(id, incoming);
        return;
      }
      if (incoming.timestamp > existing.timestamp) {
        merged.set(id, incoming);
      }
    };

    for (const [id, value] of localMap.entries()) upsert(id, value);
    for (const [id, value] of sessionMap.entries()) upsert(id, value);
    return merged;
  }, [currentUser?.id]);
  
  const locallySwipedProfileIds = useRef<Map<string, { action: 'like' | 'pass', timestamp: number }>>(new Map());
  
  // Initialize swiped IDs from storage on mount or when user changes
  useEffect(() => {
    if (!currentUser?.id) return;
    const stored = getStoredSwipedIds();
    locallySwipedProfileIds.current = stored;
  }, [currentUser?.id, getStoredSwipedIds]);
  
  // Hard cap on how many swiped-profile entries this ever holds. `pass`
  // entries already get pruned after 30 days (pruneExpiredPassedSwipes), but
  // `like` entries never did - a long-time power user's likes accumulated
  // here forever, so every single swipe re-serialized an ever-growing
  // object to localStorage. The server-side query is the real source of
  // truth for "already liked" (this is only a client-side fast-path to
  // avoid a flash of already-swiped profiles), so trimming the oldest
  // entries once past this cap is safe.
  const MAX_LOCAL_SWIPED_ENTRIES = 5000;

  // Persist swiped IDs to BOTH localStorage and sessionStorage whenever they change
  // This ensures swipes survive page refresh, app restart, and navigation
  const persistSwipedIds = useCallback(() => {
    if (!currentUser?.id) return;
    if (locallySwipedProfileIds.current.size > MAX_LOCAL_SWIPED_ENTRIES) {
      const entries = Array.from(locallySwipedProfileIds.current.entries())
        .sort((a, b) => b[1].timestamp - a[1].timestamp)
        .slice(0, MAX_LOCAL_SWIPED_ENTRIES);
      locallySwipedProfileIds.current = new Map(entries);
    }
    const obj = Object.fromEntries(locallySwipedProfileIds.current);
    const key = `swiped_profiles_${currentUser.id}`;
    const payload = JSON.stringify(obj);
    try {
      localStorage.setItem(key, payload);
    } catch {
      // ignore
    }
    try {
      sessionStorage.setItem(key, payload);
    } catch {
      // ignore
    }
  }, [currentUser?.id]);

  // Debug logging (enable with: localStorage.setItem('driplove_debug_swipe','1'))
  const isSwipeDebugEnabled = () => {
    try {
      if (typeof window === 'undefined') return false;
      return window.localStorage.getItem('driplove_debug_swipe') === '1';
    } catch {
      return false;
    }
  };

  const swipeDebug = (...args: unknown[]) => {
    if (!isSwipeDebugEnabled()) return;
    try {
      if (typeof window !== 'undefined') {
        const w = window as unknown as { __driplove_swipe_debug?: unknown[] };
        if (!Array.isArray(w.__driplove_swipe_debug)) w.__driplove_swipe_debug = [];
        w.__driplove_swipe_debug.push({ ts: Date.now(), args });
        if (w.__driplove_swipe_debug.length > 500) {
          w.__driplove_swipe_debug = w.__driplove_swipe_debug.slice(-500);
        }
      }
    } catch {
      // ignore
    }

    // Use warn level so it shows up even when console hides logs.
    console.warn('[DiscoverSwipe]', ...args);
  };

  useEffect(() => {
    if (!isSwipeDebugEnabled()) return;
    swipeDebug('DiscoverPage: mounted', {
      userId: currentUser?.id,
      premiumActive,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Helper to revoke blob URLs for a profile to free memory
  const revokeBlobUrlsForProfile = useCallback((profileId: string) => {
    setPreloadedBlobImages(prev => {
      const profileBlobs = prev[profileId];
      if (profileBlobs) {
        // Revoke all blob URLs for this profile
        for (const [imageUrl, blobUrl] of Object.entries(profileBlobs)) {
          try {
            if (blobUrl.startsWith('blob:')) {
              URL.revokeObjectURL(blobUrl);
            }
          } catch {
            // ignore revoke errors
          }
          // Revoking alone left the now-dead blob URL sitting in the shared
          // module-level cache keyed by its source image url, so the next
          // caller (Discover's own re-warm, Liked Me, chat avatars) was handed
          // a URL that had just been explicitly revoked. Drop the entry too.
          dropBlobUrl(imageUrl);
        }
      }
      const updated = { ...prev };
      delete updated[profileId];
      return updated;
    });
  }, []);

  // Full-cache version of the above - used wherever the whole deck resets
  // (preference changes, "no more profiles" retry) rather than just one
  // profile advancing. Without this, every reset left the outstanding blob
  // URLs from before it un-revoked, leaking memory for the rest of the
  // session (iOS/Web only - Android skips blob preloading entirely).
  const revokeAllBlobUrls = useCallback(() => {
    setPreloadedBlobImages(prev => {
      for (const profileBlobs of Object.values(prev)) {
        for (const blobUrl of Object.values(profileBlobs)) {
          try {
            if (blobUrl.startsWith('blob:')) {
              URL.revokeObjectURL(blobUrl);
            }
          } catch {
            // ignore revoke errors
          }
        }
      }
      return {};
    });
  }, []);

  const { toast } = useToast();
  const { sendMatchNotification, sendMultipleLikesNotification } = usePushNotifications(currentUser?.id);
  const {
    loading: subscriptionLoading,
    isPremium: isPremiumFromSubscription,
    checkUsageLimit,
    refetchSubscription
  } = useSubscription(currentUser?.id);

  // Premium status comes from two independent signals - the parent's `isPremium`
  // prop and this page's own useSubscription() hook - and both must have had a
  // chance to answer before we trust "not premium" enough to enforce the free
  // swipe cap. Previously this was an OR, so the page could enforce the cap the
  // instant *either* signal settled (often the DB swipe count, which loads
  // fast) even though the other was still mid-flight and would have said
  // "premium" a moment later - a paying user could get capped at the free
  // limit during that window. Requiring BOTH closes that race.
  const premiumResolved = isPremium !== undefined && !subscriptionLoading;

  // Last confirmed premium status for this device (see premiumStatusCache).
  // Used only while the live signals above haven't both resolved yet, so a
  // slow/flaky lookup can't transiently demote a paying user to the free cap.
  const cachedPremium = readCachedPremiumStatus(currentUser?.id);

  const premiumActive = Boolean(isPremium) || isPremiumFromSubscription() || (!premiumResolved && cachedPremium === true);
  // Silver is capped (SILVER_SWIPES swipes, SILVER_UNDOS undos a day), Gold and grandfathered Premium members are unlimited, Free has FREE_SWIPES / FREE_UNDOS.
  // The server enforces all of it; this only keeps the screen honest. Until the tier is read nothing is limited here.
  const memberTier = useMemberTier(currentUser?.id, premiumActive);
  const silverCapped = premiumActive && memberTier.loaded && memberTier.silver;
  const dailySwipeLimit = premiumActive ? (silverCapped ? SILVER_SWIPES : PREMIUM_DAILY_SWIPE_LIMIT) : FREE_DAILY_SWIPE_LIMIT;
  const dailyUndoLimit = premiumActive ? (silverCapped ? SILVER_UNDOS : Number.POSITIVE_INFINITY) : FREE_DAILY_UNDO_LIMIT;

  // Drives the "Try now for free" vs "Unlock More Countries" copy on the
  // no-more-profiles empty state below - real trial length/eligibility read
  // from the store, same hook the free trial banner uses, never hardcoded.
  const { eligibleForTrial: emptyStateTrialEligible } = useFreeTrialOffer(currentUser?.id);

  const { preloadImages: queueImagePreload, cancelImages, getOptimizedUrl, clearCache } = useImagePreloader({
    maxConcurrent: 6, // Slightly higher concurrency for faster swipe experience
    // Cards are full-bleed on modern 2x/3x phones - 500px @ q60 was visibly soft.
    quality: 82,
    width: 1080
  });

  // Launch: the photo of the card on screen downloads ALONE first. The moment the deck arrived, up to six photos
  // (this card's others, the next cards') used to start with it and share the connection, so on a slow network the
  // one photo the person is waiting for took several times longer (measured ~5s instead of ~1s on a 1.6 Mbps link).
  // Until that first photo has arrived (or 2.5s have passed, or the person swipes), other preloads are held in
  // order and then released together. After that this is a plain pass-through for the rest of the session.
  type PreloadPriority = 'high' | 'medium' | 'low';
  const firstPhotoGateRef = useRef<{ open: boolean; firstUrl: string | null; held: Array<[string[], PreloadPriority]> }>({
    open: false,
    firstUrl: null,
    held: [],
  });
  const preloadImages = useCallback((urls: string[], priority: PreloadPriority = 'medium') => {
    const gate = firstPhotoGateRef.current;
    if (gate.open) {
      queueImagePreload(urls, priority);
      return;
    }
    gate.held.push([urls, priority]);
  }, [queueImagePreload]);
  const openFirstPhotoGate = useCallback(() => {
    const gate = firstPhotoGateRef.current;
    if (gate.open) return;
    gate.open = true;
    const held = gate.held;
    gate.held = [];
    held.forEach(([urls, priority]) => queueImagePreload(urls, priority));
  }, [queueImagePreload]);
  // Tells the app shell the first card's photo is on screen (or the person already swiped / there is no photo), so
  // MainApp can start fetching the other tabs' code and data - before this they shared the connection with the one
  // photo the person was waiting for. Fired once; MainApp has its own fallback timer in case it never comes.
  const firstPhotoSignalledRef = useRef(false);
  const signalFirstPhoto = useCallback(() => {
    if (firstPhotoSignalledRef.current) return;
    firstPhotoSignalledRef.current = true;
    try { window.dispatchEvent(new Event('dl:first-photo')); } catch { /* older WebView without the Event constructor */ }
  }, []);
  const gateTopCard = potentialMatches[0];
  const gateTopPhoto = gateTopCard && !isAd(gateTopCard) ? userImages[gateTopCard.id]?.[0] : undefined;
  // Launch splash (index.html): it fades once the first card's photo is in and painted ('dl:first-photo'), so the
  // app opens on a finished card. While the app is still loading it keeps waiting - up to 10s for that photo once
  // the cards are there, as a safety net only.
  useEffect(() => {
    if (!hasCompletedInitialFetch) return undefined;
    // The splash watches for the card's photo itself (index.html); this is its 10s safety cap.
    try { window.dispatchEvent(new Event('dl:deck-ready')); } catch { /* older WebView */ }
    const id = window.setTimeout(hideLaunchSplash, 10000);
    return () => window.clearTimeout(id);
  }, [hasCompletedInitialFetch]);
  useEffect(() => {
    const gate = firstPhotoGateRef.current;
    if (!hasCompletedInitialFetch) return undefined;
    const swiped = !!gate.firstUrl && gate.firstUrl !== gateTopPhoto;
    if (gate.open) {
      // The 2.5s cap below opened the queue while the photo was still on its way; a swipe also counts as "settled".
      if (swiped) signalFirstPhoto();
      return undefined;
    }
    // Swiped already (a different card is on top): nothing to wait for any more.
    if (swiped) {
      openFirstPhotoGate();
      signalFirstPhoto();
      return undefined;
    }
    if (!gateTopPhoto) {
      // Empty deck, an ad, or a card whose photos are still being looked up: don't hold the queue for long.
      const timer = window.setTimeout(() => { openFirstPhotoGate(); signalFirstPhoto(); }, 1200);
      return () => window.clearTimeout(timer);
    }
    gate.firstUrl = gateTopPhoto;
    queueImagePreload([gateTopPhoto], 'high');
    const probe = new Image();
    // This probe is the request that actually fetches the first card's photo (the card's <img> reuses it), and a
    // script-made Image() starts at low priority - ask for it first instead.
    try { (probe as HTMLImageElement & { fetchPriority?: string }).fetchPriority = 'high'; } catch { /* older WebView */ }
    // Both are idempotent, so the handlers stay attached even if this effect re-runs: the app shell still hears
    // when the photo finally arrives after the cap.
    probe.onload = () => { openFirstPhotoGate(); signalFirstPhoto(); };
    probe.onerror = probe.onload;
    probe.src = getOptimizedUrl(gateTopPhoto); // same URL the card renders: one download, shared by the browser
    const cap = window.setTimeout(openFirstPhotoGate, 2500);
    return () => window.clearTimeout(cap);
  }, [hasCompletedInitialFetch, gateTopPhoto, openFirstPhotoGate, signalFirstPhoto, queueImagePreload, getOptimizedUrl]);


  // Track in-flight image load requests to avoid duplicate DB calls
  const requestedImageProfileIds = useRef<Set<string>>(new Set());

  // ⭐ LIKE-BACK INJECTION: 25% injection of users who liked the current user
  // ⭐ FIX: Store blocked IDs in state (populated from fetchPotentialMatchesData)
  const [blockedUserIds] = useState<string[]>([]);
  const {
    onLikeBackSwipe,
  } = useDiscoverLikeBack({
    currentUser,
    premiumActive,
    potentialMatches,
    blockedUserIds,
    locallySwipedProfileIds,
    isAd,
    disabled: deckMode === null || serverDeckInUse,
  });

  const { injectAds } = useDiscoverAds({
    currentUser,
    premiumActive,
    potentialMatches,
    currentIndex,
    setPotentialMatches,
    setCurrentIndex,
  });

  // Ensure currentIndex stays valid when potentialMatches array changes
  useEffect(() => {
    if (potentialMatches.length > 0 && currentIndex >= potentialMatches.length) {
      setCurrentIndex(Math.max(0, potentialMatches.length - 1));
    }
  }, [potentialMatches.length, currentIndex]);

  // --- BEGIN: Swipe Guide (a coordinator popup; this page just draws the overlay while it's active) ---
  const showSwipeGuide = useIsPopupActive('swipe-guide');
  const dismissSwipeGuide = useCallback(() => closePopup('swipe-guide'), []);
  // Ask for it the moment the first card is on screen (not before: it would sit over the loading skeleton).
  const hasFirstCard = potentialMatches.length > 0;
  useEffect(() => {
    // Once per account (the coordinator remembers); it shows right away when the first card is up (no launch quiet
    // time or gap behind other popups) and closes itself after 25 s.
    if (currentUser?.id && hasFirstCard) requestPopup('swipe-guide');
  }, [currentUser?.id, hasFirstCard]);

  // The guide itself (its drag, demo and throw) lives in ./discover/SwipeGuide; this page only decides WHEN it shows.
  // --- END: Swipe Guide ---

  // Check for premium activation from payment success (run once on mount)
  const handledPremiumActivatedRef = useRef(false);
  useEffect(() => {
    if (handledPremiumActivatedRef.current) return;

    const urlParams = new URLSearchParams(window.location.search);
    if (urlParams.get('premium') === 'activated') {
      handledPremiumActivatedRef.current = true;
      refetchSubscription();
      // Clean up URL
      const newUrl = window.location.pathname;
      window.history.replaceState({}, '', newUrl);
    }
  }, [refetchSubscription]);

  // Swipe count bootstrap: cache-first for instant state, then DB in parallel.
  // Swiping is blocked until the DB count has been fetched (prevents refresh from “resetting” swipes).
  useEffect(() => {
    if (!currentUser?.id) return;

    let cancelled = false;
    setHasLoadedSwipeCountFromDb(false);

    const cached = readCachedSwipeCount(currentUser.id);
    setTodaySwipeCount(typeof cached === 'number' ? cached : null);

    (async () => {
      let loadedFromDb = false;
      try {
        const swipeCount = await getTodaySwipeCount(currentUser.id);
        if (cancelled) return;
        // Trust the DB value once it loads - it's the authoritative count.
        // This used to be Math.max(cached, dbValue), which meant a stale-high
        // cache (e.g. from an earlier session that swiped a lot today) could
        // never be corrected back down by a fresh DB read, permanently
        // overstating usage - including making a server-side admin reset of
        // this user's daily count invisible on that device for the rest of
        // the day. In-flight optimistic swipes from *this* session are
        // already accounted for separately via pendingSwipesRef (see
        // effectiveSwipeCount in handleLike/executePassLogic), so nothing is
        // lost by letting the DB value win here.
        setTodaySwipeCount(swipeCount);
        writeCachedSwipeCount(currentUser.id, swipeCount);
        loadedFromDb = true;
      } catch {
        // If DB fetch fails, keep cached value (if any). If none, user stays blocked.
      } finally {
        if (!cancelled) setHasLoadedSwipeCountFromDb(loadedFromDb);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [currentUser?.id]);

  // Daily-limit RESET while the app stays open. The count above is read once per login, so without this a user
  // who hit the limit stayed "out of swipes" past the UTC day change (or after an admin reset / a plan change on
  // another device) until they reloaded. Re-reads the count when (a) the UTC day changed, or (b) they are
  // out of swipes and it has been a minute - on focus/visibility and every 30s while visible. Cheap: one tiny
  // query, only in those two situations. A failed read is ignored (it must never look like a reset).
  const swipeDayRef = useRef(todayStr());
  const swipeCountSyncedAtRef = useRef(Date.now());
  useEffect(() => {
    const userId = currentUser?.id;
    if (!userId) return undefined;
    swipeDayRef.current = todayStr();
    swipeCountSyncedAtRef.current = Date.now();
    let cancelled = false;
    const check = () => {
      if (document.hidden) return;
      const day = todayStr();
      const dayChanged = day !== swipeDayRef.current;
      if (!shouldResyncSwipeCount({ hidden: false, dayChanged, outOfSwipes: isOutOfSwipesRef.current, msSinceSync: Date.now() - swipeCountSyncedAtRef.current })) return;
      swipeCountSyncedAtRef.current = Date.now();
      void getTodaySwipeCountStrict(userId).then((count) => {
        if (cancelled || count === null) return;
        if (dayChanged) swipeDayRef.current = day;
        pendingSwipesRef.current = 0; // optimistic swipes belong to the old day / are already in the server count
        setTodaySwipeCount(count);
        writeCachedSwipeCount(userId, count);
        setHasLoadedSwipeCountFromDb(true);
      });
    };
    const timer = window.setInterval(check, 30_000);
    document.addEventListener('visibilitychange', check);
    window.addEventListener('focus', check);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', check);
      window.removeEventListener('focus', check);
    };
  }, [currentUser?.id]);

  // Fetch current reverse usage for today
  // Fetch user profile and calculate completion on mount
  const parentProvidesCompletion = parentProfileCompletion !== undefined && parentProfileCompletion !== null;
  useEffect(() => {
    // The app shell (MainApp) already works out profile completion and passes it in; effectiveProfileCompletion
    // below always prefers that value, so asking for the profile and photos again here (twice when the plan
    // resolved) was two to four wasted requests on every launch. Only fetch when there is no parent value.
    if (parentProvidesCompletion) return undefined;
    // ⭐ ANDROID OPTIMIZATION: Defer profile completion to prioritize profile display
    const delay = isAndroidPlatform() ? 300 : 100;
    const timer = setTimeout(async () => {
      const fetchUserProfileCompletion = async () => {
        if (!currentUser?.id) return;

        try {
          // Fetch user profile - only select fields needed for profile completion calculation
          const { data: profile, error: profileError } = await supabase
            .from('profiles')
            .select('id, first_name, last_name, bio, city, country, date_of_birth, gender, preference, occupation, education_level, relationship_intent, interests, adinkra_symbols, fun_fact, perfect_first_date, profile_completion')
            .eq('id', currentUser.id)
            .single();

        if (profileError) {
          return;
        }

        // Fetch user images
        const { data: images, error: imagesError } = await supabase
          .from('user_images')
          .select('image_url, is_approved, moderation_status')
          .eq('user_id', currentUser.id);

        if (imagesError) {
          // ignore image fetch error; we can still render profile
        }

        const userImages = images || [];
        setUserProfileImages(userImages);


        // Prefer DB-stored completion if present; otherwise fall back to local calculation.
        const dbCompletion = (profile as unknown as { profile_completion?: unknown })?.profile_completion;
        if (typeof dbCompletion === 'number' && Number.isFinite(dbCompletion)) {
          setComputedProfileCompletion(dbCompletion);
        } else {
          const completionResult = calculateProfileCompletion(profile, userImages);
          setComputedProfileCompletion(completionResult.completion);
        }

        // Swipe count is fetched in a dedicated effect (cache-first + DB in parallel).
      } catch (error) {
        // ignore profile completion fetch error
      }
    };

      await fetchUserProfileCompletion();
    }, delay);

    return () => clearTimeout(timer);
    // Profile completion doesn't depend on premium status, so it is not a dependency.
  }, [currentUser?.id, parentProvidesCompletion]);

  // Check swipe limit when premium status is resolved (may load after initial swipe count)
  useEffect(() => {
    if (!premiumResolved) return;
    if (todaySwipeCount === null) return;
    
    // Determine the correct swipe limit based on premium status
    const swipeLimit = dailySwipeLimit;
    
    // Always check and update the out of swipes state based on current premium status
    if (todaySwipeCount >= swipeLimit) {
      setIsOutOfSwipes(true);
    } else {
      setIsOutOfSwipes(false);
    }
  }, [premiumResolved, premiumActive, todaySwipeCount, dailySwipeLimit]);

  const bumpLocalSwipeCount = useCallback((delta: number) => {
    if (!currentUser?.id) return;
    // Track optimistic swipes via ref so ultra-fast swipes are enforced immediately,
    // then transfer the count into state+cache (and remove from ref) when React flushes.
    pendingSwipesRef.current += delta;
    setTodaySwipeCount(prev => {
      const next = (prev ?? 0) + delta;
      writeCachedSwipeCount(currentUser.id, next);
      pendingSwipesRef.current = Math.max(0, pendingSwipesRef.current - delta);
      return next;
    });
  }, [currentUser?.id]);

  // Snaps the local swipe counter (and its cache) to the server's
  // authoritative value whenever persistSwipeCount actually gets one back -
  // corrects any drift from a failed/lagged persist or a no-op duplicate
  // swipe, instead of letting bumpLocalSwipeCount's optimistic +1 stand
  // uncorrected all session. A no-op when there's nothing to reconcile
  // (serverUsage is null, e.g. a total network failure with no answer at
  // all - deliberately left alone rather than guessed at).
  const reconcileSwipeCountFromServer = useCallback((serverUsage: number | null) => {
    if (serverUsage === null || !currentUser?.id) return;
    setTodaySwipeCount(serverUsage);
    writeCachedSwipeCount(currentUser.id, serverUsage);
  }, [currentUser?.id]);

  // Single source of truth for completion checks in Discover:
  // 1) Parent-provided completion (Profile page) if present
  // 2) DB/profile computed value (from effect above)
  const effectiveProfileCompletion = useMemo(() => {
    const raw: unknown = parentProfileCompletion ?? computedProfileCompletion ?? 0;
    const n = typeof raw === 'string' ? Number(raw.replace('%', '').trim()) : Number(raw);
    return Number.isFinite(n) ? n : 0;
  }, [parentProfileCompletion, computedProfileCompletion]);

  // Debug: log the completion value Discover uses (and where it came from)
  useEffect(() => {
    if (!isSwipeDebugEnabled()) return;
    swipeDebug('profileCompletion: snapshot', {
      parentProfileCompletion,
      computedProfileCompletion,
      effectiveProfileCompletion,
      source:
        typeof parentProfileCompletion === 'number' && Number.isFinite(parentProfileCompletion)
          ? 'parent'
          : 'computed',
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [parentProfileCompletion, computedProfileCompletion, effectiveProfileCompletion]);

  // ⭐ BACKGROUND LOADING: Fetch reverse usage (defer to not block profile display)
  const fetchReverseUsage = useCallback(() => {
    if (!currentUser?.id) return;
    
    // Defer to background
    setTimeout(async () => {
      try {
        const { data, error } = await supabase
          .from('user_usage')
          .select('reverse_dislikes_used')
          .eq('user_id', currentUser.id)
          .eq('date', new Date().toISOString().split('T')[0])
          .maybeSingle();

        if (error && error.code !== 'PGRST116') return;
        setReverseUsageToday(data?.reverse_dislikes_used || 0);
      } catch (error) {
        // ignore reverse usage fetch error
      }
    }, 200); // Defer to let profiles load first
  }, [currentUser?.id]);

  // Swipe tracking (refs avoid stale state)
  // Coarse swipe UI state only (drag started / direction / distance in coarse steps).
  // The per-frame card transform and heart/X stamps are written straight to the DOM
  // by useCardSwipe, so the page does not re-render on every pointer move.
  const [swipeUI, setSwipeUI] = useState<{
    isDragging: boolean;
    swipeDirection: SwipeDir | null;
    swipeDistance: number;
  }>({ isDragging: false, swipeDirection: null, swipeDistance: 0 });

  // Blocks the swipe/drag gesture start handlers while the report modal (opened from inside
  // MatchCard) is up — otherwise a touch/drag on the card behind the modal both moves the card
  // and drags the modal along with it, since the modal previously inherited the card's transform.
  const isReportModalOpenRef = useRef(false);
  const [exitingCard, setExitingCard] = useState(false);
  const [exitDirection, setExitDirection] = useState<SwipeDir | null>(null);
  // Ref to whichever card element is currently mounted (the regular swipe card or the
  // ad-card variant - only one is ever rendered at a time, both attach the same ref),
  // plus the heart / X stamps shown over it while dragging.
  const cardElRef = useRef<HTMLDivElement>(null);
  useExpandLayoutAnimation(cardElRef, showMoreInfo);
  const likeStampRef = useRef<HTMLDivElement>(null);
  const passStampRef = useRef<HTMLDivElement>(null);

  const allowedGenders = useMemo(() => 
    getGenderFilter(currentUser?.preference || 'everyone'), 
    [currentUser?.preference]
  );

  const inFlightProfileImageFetchesRef = useRef<Map<string, Promise<string[]>>>(new Map());

  // Load all approved image URLs for one profile
  const loadAllImagesForProfile = useCallback(async (profileId: string) => {
    if (!profileId) return [];

    const cached = userImagesRef.current[profileId];
    if (Array.isArray(cached) && cached.length > 0) return cached;

    const inFlight = inFlightProfileImageFetchesRef.current.get(profileId);
    if (inFlight) return inFlight;

    const fetchPromise = (async () => {
      try {
        const { data: images } = await supabase
          .from('user_images')
          .select('image_url, image_order, label, caption')
          .eq('user_id', profileId)
          .eq('is_approved', true)
          .neq('image_order', -1)
          .order('image_order', { ascending: true });

        if (images) mergeImageCaptions(images);

        return images?.map(img => img.image_url) || [];
      } catch {
        return [];
      } finally {
        inFlightProfileImageFetchesRef.current.delete(profileId);
      }
    })();

    inFlightProfileImageFetchesRef.current.set(profileId, fetchPromise);

    return fetchPromise;
  }, [mergeImageCaptions]);

  // Fetch profiles from unlocked countries (premium)
  const fetchUnlockedCountryProfiles = useCallback(async ({
    unlockedCountries,
    excludedIds,
    allowedGenders,
    distanceMap,
    limit = 100
  }: {
    unlockedCountries: string[],
    excludedIds: string[],
    allowedGenders: string[],
    distanceMap: { [key: string]: number },
    limit?: number
  }) => {
    const countryCodes = Array.from(new Set(unlockedCountries.map(normalizeCountryCode).filter(Boolean)));
    if (countryCodes.length === 0) return [];

    // Unlocked countries are what premium is paying for - each one should feel
    // like a real, healthy pool, not a token handful. Some unlocked countries
    // simply have far fewer active users than the viewer's home country, so an
    // active-only fetch alone starves them. Per country: fetch active first,
    // then top up with archived from that SAME country when active supply is
    // short, up to perCountryLimit.
    const perCountryLimit = Math.max(60, Math.ceil(limit / Math.max(1, countryCodes.length)));

    const results = await Promise.all(
      countryCodes.map(async (countryCode) => {
        // ⭐ FAIRNESS: get_random_discover_profiles orders by random() server-side,
        // so this isn't the same fixed slice of profiles every time - see the
        // migration for why a plain .limit() without ORDER BY was letting whole
        // segments of real users go permanently unseen.
        const { data: activeData, error: activeError } = await discoverRpc({
          p_country_codes: [countryCode],
          p_allowed_genders: allowedGenders,
          p_archived: false,
          p_excluded_ids: excludedIds,
          p_limit: perCountryLimit,
        });
        const activeRows: ProfileRow[] = (!activeError && Array.isArray(activeData))
          ? (activeData as unknown as ProfileRow[])
          : [];

        if (activeRows.length >= perCountryLimit) {
          return activeRows;
        }

        const archivedTopUpLimit = perCountryLimit - activeRows.length;
        const archivedExcludedIds = uniqUuids([...excludedIds, ...activeRows.map((p) => p.id)]);
        const { data: archivedData, error: archivedError } = await discoverRpc({
          p_country_codes: [countryCode],
          p_allowed_genders: allowedGenders,
          p_archived: true,
          p_excluded_ids: archivedExcludedIds,
          p_limit: archivedTopUpLimit,
        });
        const archivedRows: ProfileRow[] = (!archivedError && Array.isArray(archivedData))
          ? (archivedData as unknown as ProfileRow[])
          : [];

        return [...activeRows, ...archivedRows];
      })
    );

    const flat: ProfileRow[] = results.flat();
    const unique: ProfileRow[] = Array.from(new Map(flat.map((p) => [p.id, p])).values());

    unique.forEach((p) => {
      p.country_code = normalizeCountryCode(String(p.country_code || ''));
    });

    unique.forEach((p) => (distanceMap[p.id] ??= 999));

    return unique.slice(0, Math.max(limit, perCountryLimit * countryCodes.length));
  }, []);

  // Shared data fetching logic - optimized for speed
  const fetchPotentialMatchesData = useCallback(async (
    userId: string,
    allowedGenders: string[],
    opts?: { isRefill?: boolean; excludeIds?: string[]; wide?: boolean }
  ) => {
    // A background top-up (loadMoreMatches) must see the FULL eligible pool
    // this call found - the "fast first paint" caps below exist only for the
    // very first screen, but were being applied here too, silently discarding
    // every candidate past the cap on every single refill. Combined with the
    // "retry once" duplicate check re-asking with the exact same exclusions
    // (so it got the exact same capped slice back), a real pool of 100+
    // eligible people could show "no more profiles" the moment the visible
    // top 30-60 (by feed weight) had all been swiped - even though the rest
    // of that same pool was sitting right there, one rank below the cutoff.
    const isRefill = opts?.isRefill === true;

    // =====================================================
    // SERVER DECK (deck v2) - For You only
    // =====================================================
    // When the server builds this member's deck, ONE call returns 50 cards in their final order, each with the slot
    // that filled it ("liked you", Boost, fair share, ...), and the server has already applied every hard rule
    // (blocks, past swipes, age, distance, gender, countries). So none of the steps below run: no per-table lookups,
    // no archived mix-in, no compatibility weighting, no saved-order reshuffle. What goes out is only what this phone
    // alone knows (its swipe memory and the cards still waiting). On 'deck_v2_off', an error or a slow answer the
    // old path below runs exactly as before.
    // (The mode is read from memory - never awaited. A refill is the safe moment to switch to a newly learned mode.)
    const deckModeNow = isRefill ? applyPendingDeckMode(userId) : getDeckModeNow(userId);
    if (deckModeNow !== deckModeRef.current) setDeckMode(deckModeNow);
    if (discoverCategoryRef.current === 'mine' && !opts?.wide && deckModeNow === 'v2') {
      // Only what the server cannot know yet (served cards, the last 15 minutes of swipes, pending hellos) - the server
      // already excludes everything else, and sending the whole swipe memory made its build slow.
      const v2Excluded = buildDeckExclusions({
        deck: [...(opts?.excludeIds || []), ...potentialMatchesRef.current.filter((m): m is PotentialMatch => !isAd(m)).map((m) => m.id)],
        pending: getPendingTargetIds(),
        swipes: Array.from(locallySwipedProfileIds.current.entries()).map(([id, data]) => ({ id, at: data.timestamp })),
      });
      const fetched = await fetchDiscoverDeck(userId, { excludedIds: v2Excluded });
      if (fetched.kind === 'off') {
        setDeckMode('legacy');
      } else if (fetched.kind === 'ok') {
        const cards = mapDeck(fetched.deck, { selfId: userId });
        rememberServedCards(cards.map((c) => c.id));
        // the first cards' photo labels / captions come with the deck
        mergeImageCaptions(imageMetaRows(cards));
        setIsArchivedFallback(false);
        const v2Distances: { [key: string]: number } = {};
        if (cards.length === 0) {
          setNoMoreProfiles(true);
          setEmptyStateMode('exhausted');
          const empty = { matches: [], images: {} as { [key: string]: string[] }, distances: v2Distances, index: 0, asyncActivityDeck: null };
          serverDeckResults.add(empty);
          return empty;
        }
        const v2Images: { [key: string]: string[] } = {};
        const v2Matches: PotentialMatch[] = cards.map((c) => {
          v2Distances[c.id] = c.distanceKm ?? 999;
          if (c.images.length > 0) v2Images[c.id] = c.images.slice(0, 3);
          return { ...toPotentialMatch(c.profile as unknown as ProfileRow, { images: [], distance: c.distanceKm ?? undefined }), deckMeta: c.meta };
        });
        const v2Result = { matches: v2Matches, images: v2Images, distances: v2Distances, index: 0, asyncActivityDeck: null };
        serverDeckResults.add(v2Result);
        return v2Result;
      }
    }

    // Create timeout wrapper for all database queries (15 second timeout)
    // Accepts any thenable so Supabase query builders (which are PromiseLike,
    // not real Promises) can be passed directly.
    const queryTimeout = <T,>(promise: PromiseLike<T>, timeoutMs = 15000): Promise<T> => {
      return Promise.race([
        Promise.resolve(promise),
        new Promise<T>((_, reject) => 
          setTimeout(() => reject(new Error('Database query timeout')), timeoutMs)
        )
      ]);
    };


    // The distance the nearby lookup will use, capped per plan - same rule for the early guess below and the real value.
    const capMaxDistance = (raw: unknown): number => {
      const n = Number(raw ?? DEFAULT_MAX_DISTANCE_KM);
      const uncapped = Number.isFinite(n) && n > 0 ? n : DEFAULT_MAX_DISTANCE_KM;
      // CRITICAL: Free users capped at 500km max, premium users can use their full setting
      return premiumActive
        ? Math.min(uncapped, PREMIUM_USER_MAX_DISTANCE_KM)
        : Math.min(uncapped, FREE_USER_MAX_DISTANCE_KM);
    };
    // Everything below used to be asked for one after the other (exclusions, then Circle's reserved people, then
    // the Break the ice waiting list, then the nearby lookup) - four round trips before the deck itself could be
    // requested. None of them depends on another, so they now travel together. The nearby lookup needs the
    // viewer's distance setting: it starts with the value already loaded with the profile, and is simply asked
    // again further down in the rare case the fresh row says something different.
    const earlyMaxDistance = capMaxDistance(currentUser?.max_distance ?? currentUser?.distance_preference);
    const earlyLocationMatches = locationService.getLocationBasedMatches(userId, earlyMaxDistance);
    earlyLocationMatches.catch(() => undefined);

    const [
      { data: currentUserData },
      likedUsers,
      { data: matches },
      { data: blockedUsers },
      { data: recentPasses },
      { data: usersWhoLikedMe },
      { data: activeCooldowns },
      { data: circleReservedRows },
      icebreakerWaitingRaw,
    ] = await queryTimeout(Promise.all([
      supabase
        .from('profiles')
        .select('max_distance, distance_preference, country, country_code, min_age, max_age, preference, gender, interests, favorites, introvert_extrovert, spontaneous_planner, messy_organized, unlocked_countries, profile_completion, latitude, longitude')
        .eq('id', userId)
        .single(),
      fetchAllRows<{ liked_id: string }>(() =>
        supabase.from('likes').select('liked_id').eq('liker_id', userId)
      ),
      supabase
        .from('matches')
        .select(`
          *,
          user1:profiles!matches_user1_id_fkey(id),
          user2:profiles!matches_user2_id_fkey(id)
        `)
        .or(`user1_id.eq.${userId},user2_id.eq.${userId}`),
      fetchBlockRows(userId),
      supabase
        .from('passes')
        .select('passed_id, passed_at')
        .match({ passer_id: userId })
        .gte('passed_at', new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString()), // 30 days
      supabase
        .from('likes')
        .select('liker_id, created_at')
        .eq('liked_id', userId)
        .order('created_at', { ascending: false })
        .limit(50), // Get up to 50 recent likers
      // A dissolved match places both people on a 14-day cooldown (separate
      // from the 30-day pass window) - see dissolve_matches/match_cooldowns.
      supabase
        .from('match_cooldowns')
        .select('user1_id, user2_id')
        .or(`user1_id.eq.${userId},user2_id.eq.${userId}`)
        .gt('expires_at', new Date().toISOString()),
      // People currently reserved for Circle's "Recommended for you" /
      // "Similar interests" rows (circle_row_batches) - see circleReservedIds below.
      supabase
        .from('circle_row_batches')
        .select('profile_ids')
        .eq('user_id', userId),
      // People I just broke the ice with (see icebreakerWaitingIds below).
      loadPendingTargets().catch(() => getPendingTargetIds()),
    ]));

    const likedUserIds = uniqUuids((likedUsers || []).map(like => like.liked_id));
    const matchedUserIds = uniqUuids((matches || [])
      .map((m) => (m.user1_id === userId ? m.user2_id : m.user1_id))
      .filter(Boolean));
    const blockedUserIds = uniqUuids(blockedUsers?.flatMap(block => [block.blocked_id, block.blocker_id]) || []);
    const passedUserIds = uniqUuids(recentPasses?.map(p => p.passed_id) || []);
    const cooldownUserIds = uniqUuids((activeCooldowns || [])
      .map((c) => (c.user1_id === userId ? c.user2_id : c.user1_id))
      .filter(Boolean));
    
    const usersWhoLikedMeIds = uniqUuids((usersWhoLikedMe || [])
      .map(like => like.liker_id)
      .filter(id => !likedUserIds.includes(id) && !blockedUserIds.includes(id) && !passedUserIds.includes(id) && !matchedUserIds.includes(id)));

    setUsersWhoLikedMeIds(prev => {
      if (prev.length === usersWhoLikedMeIds.length) {
        const nextSet = new Set(usersWhoLikedMeIds);
        let same = true;
        for (const id of prev) {
          if (!nextSet.has(id)) {
            same = false;
            break;
          }
        }
        if (same) return prev;
      }
      return usersWhoLikedMeIds;
    });
    
    const now = Date.now();
    const thirtyDaysMs = PASS_EXPIRY_MS;
    const locallySwipedIds = uniqUuids(Array.from(locallySwipedProfileIds.current.entries())
      .filter(([_, data]) => {
        // Always exclude liked profiles
        if (data.action === 'like') return true;
        // Only exclude passed profiles if less than 30 days old
        return (now - data.timestamp) < thirtyDaysMs;
      })
      .map(([id, _]) => id));
    // People currently reserved for Circle's "Recommended for you" /
    // "Similar interests" rows (circle_row_batches). Those two rows are a
    // curated, stable snapshot - if the same person also showed up in the
    // Discover deck they could be swiped from two places and the Circle row
    // would contradict itself, so Discover leaves them to Circle until that
    // batch is fully decided (at which point the row is cleared).
    const circleReservedIds = uniqUuids(
      (circleReservedRows || []).flatMap((r) => ((r.profile_ids as string[] | null) || []))
    );

    // A refill also leaves out the cards already waiting in the deck: the feed
    // order is a stable nightly shuffle, so otherwise every refill spent most
    // of its limit re-returning those same cards and added few or none.
    // People I just broke the ice with stay out of my queue while their hello waits (24h) - and for good if they said
    // no. When the 24 hours pass without an answer they are simply no longer listed, so they come back.
    const icebreakerWaitingIds = uniqUuids(icebreakerWaitingRaw);
    const excludedIds = uniqUuids([...likedUserIds, ...matchedUserIds, ...blockedUserIds, ...passedUserIds, ...cooldownUserIds, ...locallySwipedIds, ...circleReservedIds, ...icebreakerWaitingIds, ...(opts?.excludeIds || []), userId]);
    

    // CRITICAL: Use BOTH country_code AND country name as fallback for free user country filtering
    // If they disagree, trust the country name (what the user sees/sets) and fail-closed on missing.
    const baseCountryCode = getTrustedBaseCountryCode(currentUserData?.country_code, currentUserData?.country);

    const premiumForFeed = premiumActive;

    // Enforce the shared max distance cap - free users get the lower cap,
    // premium users get the much higher (but still concrete) one.
    const safeUserMaxDistance = capMaxDistance(currentUserData?.max_distance ?? currentUserData?.distance_preference);

    const unlockedCountriesRaw = currentUserData?.unlocked_countries ?? currentUser.unlocked_countries;
    const unlockedCountries: string[] = premiumForFeed
      ? normalizeCountryCodeList(unlockedCountriesRaw, baseCountryCode)
      : [];


    const locationMatches = safeUserMaxDistance === earlyMaxDistance
      ? await earlyLocationMatches
      : await locationService.getLocationBasedMatches(userId, safeUserMaxDistance);

    const distanceMap: { [key: string]: number } = {};
    // CRITICAL: For free users, ALWAYS filter by country (fail closed if no country)
    // Premium users can see all countries in their unlocked list
    const excludedIdsSet = new Set(excludedIds);
    const locationProfileIds = uniqUuids(locationMatches
      .filter((m) => {
        // CRITICAL: Pre-filter excluded IDs (liked/matched/blocked/passed) from location results
        if (excludedIdsSet.has(m.profile_id)) return false;
        if (!baseCountryCode) {
          // Free user with no country set - return empty (fail closed)
          return premiumForFeed;
        }
        return normalizeCountryCode((m.country_code || '') as string) === baseCountryCode;
      })
      .map((match) => {
        distanceMap[match.profile_id] = match.distance_km;
        return match.profile_id;
      }));

    // Keep PostgREST URLs safe: large `in.(...)` lists can trigger 400s.
    // We only ever fetch a small page (`limit(100)`), so we don't need thousands of IDs here.
    const MAX_LOCATION_IDS_FOR_QUERY = 500;
    const locationProfileIdsForQuery = locationProfileIds.slice(0, MAX_LOCATION_IDS_FOR_QUERY);

    const hasUnlockedCountries = premiumForFeed && unlockedCountries.length > 0;


    let filteredProfiles: ProfileRow[] = [];
    let usingArchivedFallback = false; // Track if we're showing archived profiles

    let localProfiles: ProfileRow[] = [];
    let intlProfiles: ProfileRow[] = [];

    // The archived mix-in (see "ARCHIVED MIX-IN" below) asks for the same countries / genders / exclusions as the
    // active pool, so its request leaves together with the active one instead of after it (one round trip less
    // before the first card). It uses the small "healthy pool" limit; if the active pool turns out to be empty the
    // larger last-resort fetch is made afterwards exactly as before and this result is not used.
    const archivedAllowedCountryCodes = Array.from(
      new Set([
        ...(baseCountryCode ? [baseCountryCode] : []),
        ...(premiumForFeed ? unlockedCountries : []),
      ])
    ).map((c) => normalizeCountryCode(String(c || ''))).filter(Boolean);
    const archivedCountryCodes = premiumForFeed && archivedAllowedCountryCodes.length > 0
      ? archivedAllowedCountryCodes
      : (baseCountryCode ? [baseCountryCode] : []);
    const archivedViewerLat = currentUserData?.latitude;
    const archivedViewerLon = currentUserData?.longitude;
    // (Premium WITH unlocked countries can't use a server-side box - see the note in the mix-in block.)
    const archivedRadiusInDegrees = (baseCountryCode && archivedViewerLat && archivedViewerLon && !hasUnlockedCountries)
      ? boundingBoxDegrees(safeUserMaxDistance, Number(archivedViewerLat), Number(archivedViewerLon))
      : null;
    const ARCHIVED_HEALTHY_POOL_LIMIT = isAndroidPlatform() ? 15 : 30;
    const fetchArchivedMixin = (limit: number): Promise<{ data: unknown[] | null; error: unknown }> =>
      // A short, dedicated timeout: a slow/flaky connection just skips the mix-in for this cycle.
      queryTimeout(
        discoverRpc({
          p_country_codes: archivedCountryCodes,
          p_allowed_genders: allowedGenders,
          p_archived: true,
          p_excluded_ids: excludedIds,
          p_limit: limit,
          p_lat: archivedRadiusInDegrees != null ? archivedViewerLat : null,
          p_lon: archivedRadiusInDegrees != null ? archivedViewerLon : null,
          p_radius_degrees: archivedRadiusInDegrees,
        }),
        4000
      ).then(
        (result) => ({ data: (result.data as unknown[] | null) ?? null, error: result.error as unknown }),
        // Timed out or otherwise failed - fine, the mix-in is a bonus on top of an already-valid active deck.
        () => ({ data: null, error: null })
      );
    const earlyArchivedMixin = archivedCountryCodes.length > 0 ? fetchArchivedMixin(ARCHIVED_HEALTHY_POOL_LIMIT) : null;

    // Phase 1: active users only
    
    if (premiumForFeed) {
      // STEP 1: Home country, bounded by the user's OWN distance setting.
      // Premium is no longer "whole country regardless of distance" - the
      // distance slider is the single truth for everyone, in Discover and
      // Circle alike. What premium still buys is a much larger maximum
      // radius (PREMIUM_USER_MAX_DISTANCE_KM) plus unlocked countries.
      // The radius never crosses a border: the country filter still applies.
      localProfiles = baseCountryCode
        ? await (async () => {
            const viewerLat = currentUserData?.latitude;
            const viewerLon = currentUserData?.longitude;
            const hasCoords = Number.isFinite(Number(viewerLat)) && Number.isFinite(Number(viewerLon)) && !!viewerLat && !!viewerLon;
            const radiusInDegrees = hasCoords ? boundingBoxDegrees(safeUserMaxDistance, Number(viewerLat), Number(viewerLon)) : null;

            // ⭐ FAIRNESS: server-side ORDER BY feed_random_weight (a stable,
            // indexed column reshuffled once nightly via pg_cron, not a
            // fresh random() per call) - see get_random_discover_profiles.
            // RPC params travel in the POST body, not the URL, so the excluded-ids
            // list no longer needs the ~90-UUID URL-length workaround either.
            const { data: profiles, error } = await discoverRpc({
              p_country_codes: [baseCountryCode],
              p_allowed_genders: allowedGenders,
              p_archived: false,
              p_excluded_ids: excludedIds,
              p_limit: 100,
              p_lat: radiusInDegrees != null ? viewerLat : null,
              p_lon: radiusInDegrees != null ? viewerLon : null,
              p_radius_degrees: radiusInDegrees,
            });

            if (error) throw error;
            let rows = Array.isArray(profiles) ? (profiles as unknown as ProfileRow[]) : [];

            // Precise haversine enforcement on top of the coarse box.
            if (hasCoords) {
              rows = rows.filter((p) => {
                if (!p.latitude || !p.longitude) return true;
                const dist = calculateDistance(Number(viewerLat), Number(viewerLon), p.latitude, p.longitude);
                distanceMap[p.id] = dist;
                return dist <= safeUserMaxDistance;
              });
            }

            rows.forEach((p) => (distanceMap[p.id] ??= 999));
            return rows;
          })()
        : [];

      // STEP 2: fetch unlocked country profiles (premium only, no distance filter)

      intlProfiles = hasUnlockedCountries
        ? await fetchUnlockedCountryProfiles({
            unlockedCountries,
            excludedIds: uniqUuids([...excludedIds, ...localProfiles.map(p => p.id)]),
            allowedGenders,
            distanceMap,
            limit: 100
          })
        : [];


      // STEP 3: Apply age filtering to EACH group separately
      const userMinAge = currentUserData?.min_age || DEFAULT_MIN_AGE;
      const userMaxAge = currentUserData?.max_age || DEFAULT_MAX_AGE;
      
      const filterAge = (profiles: ProfileRow[]) => profiles.filter((profile) => {
        // Premium: keep profiles even if DOB is missing; only enforce range when DOB is present.
        if (!profile.date_of_birth) return true;
        const age = calculateAge(profile.date_of_birth);
        if (!Number.isFinite(age)) return true;
        return age >= userMinAge && age <= userMaxAge;
      });
      
      const localFiltered = filterAge(localProfiles).filter(p => p.id !== userId);
      const intlFiltered = filterAge(intlProfiles).filter(p => p.id !== userId);
      
      
      // STEP 4: Define allowed countries for Premium mixing
      // ⭐ PER-USER RANDOMIZATION: Use user-specific seed so different users see different profiles
      // This ensures fair visibility: everyone gets seen, not just the same few profiles
      const userSeed = getUserFeedSeed(userId);
      // Ensure base country is ALWAYS first for proper rotation
      const allowedCountryCodes = [
        ...(baseCountryCode ? [normalizeCountryCode(baseCountryCode)] : []),
        ...unlockedCountries
          .map(normalizeCountryCode)
          .filter((c) => c && c !== normalizeCountryCode(baseCountryCode || '')),
      ].filter(Boolean);


      // STEP 5: Merge local + intl, then do ONE clean round-robin mix across ALL countries
      // This ensures profiles truly alternate: 1 from country A, 1 from country B, etc.
      const allActive = [...localFiltered, ...intlFiltered]
        .filter((p) => p?.id && p.id !== userId)
        .filter((p) => {
          const cc = normalizeCountryCode(p.country_code || '');
          return !cc ? false : allowedCountryCodes.includes(cc);
        });

      // Alternate the home country and unlocked countries (A, B, C, A...), keeping each country's SERVER order:
      // get_random_discover_profiles already orders people fairly per viewer (own random order per day, closer
      // people first more often, less-seen people lifted, recent activity favoured). Re-shuffling or re-sorting by
      // last login here used to throw that away.
      const activityWeightedMixed: ProfileRow[] = mixByCountryRoundRobin(
        allActive,
        allowedCountryCodes,
        `${userSeed}_countries`,
        true
      );

      // STEP 6: For Premium multi-country, preserve the country rotation
      // Stratified sampling would re-group by account age and destroy the alternation
      // Premium users pay for the best experience → keep pure round-robin mixing
      // Only cap the very first paint - a refill needs the whole pool this
      // call actually found, not a re-truncated slice of it.
      filteredProfiles = isRefill
        ? activityWeightedMixed
        : activityWeightedMixed.slice(0, isAndroidPlatform() ? 30 : 60);


      // (dev-only logging removed)
      
      // Reset archived fallback flag if we found active profiles
      if (filteredProfiles.length > 0) {
        usingArchivedFallback = false;
      }
    } else {
      // Free users: local country only - MUST have a country set
      if (!baseCountryCode) {
        // Free user with no country set - return empty feed (fail closed)
        filteredProfiles = [];
      } else if (locationProfileIdsForQuery.length > 0 && !opts?.wide) {
        // (A wide refill skips this branch: the candidate set below is only
        // the nearest 500 people, including ones already swiped, so a heavy
        // swiper can use it up while many more are inside their distance -
        // the radius search in the next branch covers all of them.)
        // ⭐ FAIRNESS: server-side ORDER BY feed_random_weight (a stable,
        // indexed column reshuffled nightly, not a fresh random() per call)
        // within the location service's candidate set - see
        // get_random_discover_profiles. RPC
        // params travel in the POST body, so the full excluded-ids list is
        // always usable (no more ~90-UUID URL-length workaround).
        const { data: profiles, error } = await discoverRpc({
          p_country_codes: [baseCountryCode],
          p_allowed_genders: allowedGenders,
          p_archived: false,
          p_excluded_ids: excludedIds,
          p_limit: 100,
          p_allowed_ids: locationProfileIdsForQuery,
        });

        if (error) throw error;
        filteredProfiles = Array.isArray(profiles) ? (profiles as unknown as ProfileRow[]) : [];
      } else {
        // Free users fallback: no location IDs from locationService
        // Apply bounding box distance filter if user has coordinates
        const userLat = currentUserData?.latitude;
        const userLon = currentUserData?.longitude;
        const radiusInDegrees = (userLat && userLon) ? boundingBoxDegrees(safeUserMaxDistance, Number(userLat), Number(userLon)) : null;

        // ⭐ FAIRNESS: server-side ORDER BY feed_random_weight (a stable,
        // indexed column reshuffled once nightly via pg_cron, not a fresh
        // random() per call) - see get_random_discover_profiles.
        const { data: profiles, error } = await discoverRpc({
          p_country_codes: [baseCountryCode],
          p_allowed_genders: allowedGenders,
          p_archived: false,
          p_excluded_ids: excludedIds,
          p_limit: 100,
          p_lat: userLat && userLon ? userLat : null,
          p_lon: userLat && userLon ? userLon : null,
          p_radius_degrees: radiusInDegrees,
        });

        if (error) throw error;
        filteredProfiles = Array.isArray(profiles) ? (profiles as unknown as ProfileRow[]) : [];

        // Reset archived fallback flag if we found active profiles
        if (filteredProfiles.length > 0) {
          usingArchivedFallback = false;
        }
      }

      // Final enforcement for free users: filter by normalized country using both fields.
      if (baseCountryCode) {
        filteredProfiles = filteredProfiles.filter((p) => isLocalCountryForFreeUser(p, baseCountryCode));
      }

      // CRITICAL: Client-side distance enforcement for free users
      // Even if profiles passed DB filters, re-check distance using precise calculation
      const userLat = currentUserData?.latitude;
      const userLon = currentUserData?.longitude;
      if (userLat && userLon) {
        filteredProfiles = filteredProfiles.filter((p) => {
          if (!p.latitude || !p.longitude) return true; // Allow profiles without coords (they passed country filter)
          const dist = calculateDistance(userLat, userLon, p.latitude, p.longitude);
          // Store distance for later use
          distanceMap[p.id] = dist;
          return dist <= safeUserMaxDistance;
        });
      }
    }

    // =====================================================
    // ARCHIVED MIX-IN — always attempted, capped at ~10% of the deck
    // =====================================================
    // Previously this only ran when the active pool was completely empty,
    // and then replaced it wholesale with archived (inactive 30+ days)
    // profiles - all-or-nothing, no cap. Now it always makes a small,
    // bounded attempt: when there's a healthy active pool, archived
    // profiles are mixed in lightly (~10% of the final deck) so they get
    // *some* visibility without dominating it; when the active pool is
    // genuinely empty, this is the last-resort fill and goes uncapped -
    // "show when there is no other choice," same as before. Tier 1 (gender/
    // orientation/age/distance, including the reciprocal-preference check)
    // still fully applies to archived candidates either way.
    {
      const activePoolSizeBeforeArchived = filteredProfiles.length;

      const allowedCountryCodes = archivedAllowedCountryCodes;

      // Age filtering is done client-side using date_of_birth (profiles.age column doesn't exist)
      const userLat = archivedViewerLat;
      const userLon = archivedViewerLon;
      // Premium-only bug: the radius box used to be centered on the viewer's own
      // lat/lon while the query also pulled unlocked countries, silently
      // excluding every archived candidate from those countries - their
      // coordinates are obviously outside a radius drawn around the viewer's
      // home country, even though country_code already correctly matched
      // them. Free users aren't affected (they only ever query
      // baseCountryCode), and this mirrors how fetchUnlockedCountryProfiles
      // (the active-pool equivalent) already has no distance filter at all
      // for premium.
      // Premium WITH unlocked countries still can't use a server-side box
      // (it would wrongly exclude the unlocked countries' candidates); those
      // are distance-filtered client-side for home-country rows only, below.
      // (archivedRadiusInDegrees, computed above with the request, applies exactly that rule.)

      // A small, bounded fetch is enough for a <=10% mix-in; only the
      // last-resort (empty active pool) case needs a larger pull. Smaller
      // still on Android - this mix-in is a nice-to-have on top of an
      // already-healthy active deck, not worth extra payload on weaker
      // connections/hardware for that case specifically.
      const archivedFetchLimit = activePoolSizeBeforeArchived === 0 ? 300 : ARCHIVED_HEALTHY_POOL_LIMIT;

      // The mix-in must never be able to stall the whole deck waiting on it: its request has a short, dedicated
      // timeout (much tighter than the 15s used for the critical-path queries earlier in this function) and it was
      // started together with the active-pool fetch above, so by now it has usually already answered.
      // FAIRNESS: server-side order (see get_random_discover_profiles) - kept as returned.
      let archivedProfiles: unknown[] | null = null;
      let archivedError: unknown = null;
      if (archivedCountryCodes.length > 0) {
        const result = archivedFetchLimit === ARCHIVED_HEALTHY_POOL_LIMIT && earlyArchivedMixin
          ? await earlyArchivedMixin
          : await fetchArchivedMixin(archivedFetchLimit);
        archivedProfiles = result.data;
        archivedError = result.error;
      }

      if (!archivedError && archivedProfiles && archivedProfiles.length > 0) {
        let archivedCandidates: ProfileRow[] = Array.isArray(archivedProfiles) ? (archivedProfiles as unknown as ProfileRow[]) : [];

        // Same Tier 1 checks the active pool gets: exclusions, reciprocal
        // orientation, and (for free users) country/distance enforcement.
        archivedCandidates = archivedCandidates.filter((p) => !excludedIdsSet.has(p.id));
        archivedCandidates = archivedCandidates.filter((p) => matchesReciprocalPreference(currentUserData?.gender, p.preference));

        if (!premiumForFeed && baseCountryCode) {
          archivedCandidates = archivedCandidates.filter((p) => isLocalCountryForFreeUser(p, baseCountryCode));
        }

        // Distance now applies to EVERY tier, but only inside the home
        // country - unlocked countries are a premium perk and stay
        // distance-free.
        if (baseCountryCode && userLat && userLon) {
          archivedCandidates = archivedCandidates.filter((p) => {
            const cc = normalizeCountryCode(p.country_code || p.country || '');
            if (cc && cc !== baseCountryCode) return true;
            if (!p.latitude || !p.longitude) return true;
            const dist = calculateDistance(userLat, userLon, p.latitude, p.longitude);
            distanceMap[p.id] = dist;
            return dist <= safeUserMaxDistance;
          });
        }

        if (premiumForFeed && allowedCountryCodes.length > 1) {
          const archivedSeed = getUserFeedSeed(userId) + '_archived';
          archivedCandidates = mixByCountryRoundRobin(
            archivedCandidates.filter((p) => allowedCountryCodes.includes(normalizeCountryCode(p.country_code || ''))),
            allowedCountryCodes,
            archivedSeed,
            true
          );
        }

        if (activePoolSizeBeforeArchived === 0) {
          // Last resort: archived IS the feed. Uncapped, and this is the one
          // case where the page-level "you're seeing inactive profiles"
          // banner (isArchivedFallback) still makes sense to show, since
          // every card on screen is archived, not just a small mix.
          archivedCandidates.forEach((p) => { p.__isArchivedMixin = true; });
          filteredProfiles = archivedCandidates;
          usingArchivedFallback = true;
        } else if (archivedCandidates.length > 0) {
          // Healthy active pool: cap so archived ends up ~10% of the
          // COMBINED total (active + archived), not 10% of the fetch.
          //
          // BUG FIX: for a small-but-nonzero active pool (e.g. 1-8 active
          // matches, common for a niche country/gender/age combo once most
          // of the small active pool has been swiped), this floor()'d down
          // to 0 - silently dropping the archived mix-in entirely on every
          // fetch cycle, even with hundreds of eligible archived candidates
          // sitting right there. That produced a near-empty deck each time
          // and made the app look "out of profiles" long before the real
          // pool was exhausted. Now falls back to a flat minimum batch
          // whenever the proportional formula would round to 0.
          const proportionalCap = Math.floor(activePoolSizeBeforeArchived * (0.10 / 0.90));
          const archivedCap = proportionalCap > 0
            ? proportionalCap
            : Math.min(archivedCandidates.length, 10);
          const cappedArchived = archivedCandidates.slice(0, archivedCap);
          cappedArchived.forEach((p) => { p.__isArchivedMixin = true; });
          filteredProfiles = [...filteredProfiles, ...cappedArchived];
          // Deliberately NOT setting usingArchivedFallback here - that flag
          // drives a page-level "showing inactive profiles" banner, which
          // would be misleading for a deck that's still ~90% active people.
          // No per-card indicator either (removed) - archived mix-ins are
          // presented identically to active profiles, by design.
        }
      }
    }

    // Update the fallback state
    setIsArchivedFallback(usingArchivedFallback);

    // CRITICAL: Always enforce full exclusion client-side as a final safety net.
    // `not.in(...)` is length-limited for PostgREST URLs and can only include a prefix
    // of very large exclusion lists (e.g., users with thousands of prior likes).
    // Without this pass, already-liked profiles can leak back into the deck.
    // Reuse excludedIdsSet built earlier (before location query)
    filteredProfiles = filteredProfiles.filter((p) => !excludedIdsSet.has(p.id));
    localProfiles = localProfiles.filter((p) => !excludedIdsSet.has(p.id));
    intlProfiles = intlProfiles.filter((p) => !excludedIdsSet.has(p.id));

    // TIER 1 — reciprocal orientation check. The gender filter above only
    // ever checked "does this candidate match what the viewer wants"; this
    // is the other direction, "does the candidate want the viewer back."
    // Applied here, once, after everything (premium's mixed pool, free's
    // direct pool, and the archived phase-2 fallback further above, since
    // all three write into filteredProfiles by this point) so every path
    // gets the same fix without duplicating it across every fetch branch.
    const viewerGenderForReciprocity = currentUserData?.gender;
    filteredProfiles = filteredProfiles.filter((p) => matchesReciprocalPreference(viewerGenderForReciprocity, p.preference));
    localProfiles = localProfiles.filter((p) => matchesReciprocalPreference(viewerGenderForReciprocity, p.preference));
    intlProfiles = intlProfiles.filter((p) => matchesReciprocalPreference(viewerGenderForReciprocity, p.preference));

    // ✅ FINAL EMPTY RULE
    // Free users: empty when local is empty
    // Premium users: empty ONLY when local + intl are empty
    const hasLocal = localProfiles.length > 0;
    const hasIntl = intlProfiles.length > 0;

    if (!premiumForFeed && filteredProfiles.length === 0) {
      setNoMoreProfiles(true);
      setEmptyStateMode('exhausted');
      return { matches: [], images: {}, distances: distanceMap, index: 0, asyncActivityDeck: null };
    }

    if (premiumForFeed && !hasLocal && !hasIntl && filteredProfiles.length === 0) {
      setNoMoreProfiles(true);
      setEmptyStateMode('exhausted');
      return { matches: [], images: {}, distances: distanceMap, index: 0, asyncActivityDeck: null };
    }
 
    // For FREE users: Apply age filtering, activity weighting, and stratification here
    // (Premium users already did this per-group before mixing)
    if (!premiumForFeed) {
      const userMinAge = currentUserData?.min_age || DEFAULT_MIN_AGE;
      const userMaxAge = currentUserData?.max_age || DEFAULT_MAX_AGE;
      
      filteredProfiles = filteredProfiles.filter(profile => {
        if (!profile.date_of_birth) return false;
        const age = calculateAge(profile.date_of_birth);
        return age >= userMinAge && age <= userMaxAge;
      });
      
      filteredProfiles = filteredProfiles.filter(profile => profile.id !== userId);
      
      // Keep the server's order (fair per viewer, closer first more often - see get_random_discover_profiles).
      // Only the very first paint is capped; a refill needs everyone this call found.
      filteredProfiles = isRefill ? filteredProfiles : filteredProfiles.slice(0, 60);
    }

    // If active pool existed but became empty after post-filters/suppression,
    // run one more archived fallback pass before showing true exhaustion.
    if (filteredProfiles.length === 0 && !usingArchivedFallback) {
      const allowedCountryCodes = Array.from(
        new Set([
          ...(baseCountryCode ? [baseCountryCode] : []),
          ...(premiumForFeed ? unlockedCountries : []),
        ])
      ).map((c) => normalizeCountryCode(String(c || ''))).filter(Boolean);

      const archivedRetryCountryCodes = premiumForFeed && allowedCountryCodes.length > 0
        ? allowedCountryCodes
        : (baseCountryCode ? [baseCountryCode] : []);

      const userLat = currentUserData?.latitude;
      const userLon = currentUserData?.longitude;
      // Same bug as the primary archived mix-in above: this box used to be
      // centered on the viewer's own coordinates, so applying it while also
      // querying unlocked countries silently excluded every archived
      // candidate from those countries. This is the true last-resort fetch
      // (runs only when the pool is genuinely empty), so this was the main
      // reason a premium user with unlocked countries could still hit "No
      // more profiles" despite a large archived pool existing in those
      // countries.
      const archivedRetryRadiusInDegrees = (!premiumForFeed && baseCountryCode && userLat && userLon)
        ? boundingBoxDegrees(safeUserMaxDistance, Number(userLat), Number(userLon))
        : null;

      // ⭐ FAIRNESS: server-side ORDER BY feed_random_weight (a stable,
      // indexed column reshuffled once nightly via pg_cron, not a fresh
      // random() per call) - see get_random_discover_profiles.
      const { data: archivedRetryRows, error: archivedRetryError } = archivedRetryCountryCodes.length > 0
        ? await discoverRpc({
            p_country_codes: archivedRetryCountryCodes,
            p_allowed_genders: allowedGenders,
            p_archived: true,
            p_excluded_ids: excludedIds,
            p_limit: 50,
            p_lat: archivedRetryRadiusInDegrees != null ? userLat : null,
            p_lon: archivedRetryRadiusInDegrees != null ? userLon : null,
            p_radius_degrees: archivedRetryRadiusInDegrees,
          })
        : { data: [], error: null };

      if (!archivedRetryError && archivedRetryRows && archivedRetryRows.length > 0) {
        filteredProfiles = Array.isArray(archivedRetryRows) ? (archivedRetryRows as unknown as ProfileRow[]) : [];
        // This retry only ever fires when the pool is genuinely empty at
        // this point (the guard above), so - same as the primary archived
        // mix-in's empty-pool branch - it's an uncapped last resort, and the
        // page-level "showing inactive profiles" banner is warranted.
        filteredProfiles.forEach((p) => { p.__isArchivedMixin = true; });
        usingArchivedFallback = true;

        // This fetch runs after the shared reciprocal-preference filter
        // point above (it populates filteredProfiles fresh, bypassing it),
        // so it needs its own pass - same Tier 1 guarantee as every other
        // source of candidates.
        filteredProfiles = filteredProfiles.filter((p) => matchesReciprocalPreference(currentUserData?.gender, p.preference));

        if (!premiumForFeed && baseCountryCode) {
          filteredProfiles = filteredProfiles.filter((p) => isLocalCountryForFreeUser(p, baseCountryCode));
        }

        // Home-country candidates always respect the viewer's distance
        // setting (all tiers); unlocked countries stay distance-free.
        if (baseCountryCode && userLat && userLon) {
          filteredProfiles = filteredProfiles.filter((p) => {
            const cc = normalizeCountryCode(p.country_code || p.country || '');
            if (cc && cc !== baseCountryCode) return true;
            if (!p.latitude || !p.longitude) return true;
            const dist = calculateDistance(userLat, userLon, p.latitude, p.longitude);
            distanceMap[p.id] = dist;
            return dist <= safeUserMaxDistance;
          });
        }
      }
    }

    // Final empty decision after all active filters + archived retry pass.
    if (filteredProfiles.length === 0) {
      setNoMoreProfiles(true);
      setEmptyStateMode('exhausted');
      return { matches: [], images: {}, distances: distanceMap, index: 0, asyncActivityDeck: null };
    }

    // Add empty images array and precomputed distance
    const profilesWithImages: PotentialMatch[] = filteredProfiles.map((profile) =>
      toPotentialMatch(profile, {
        images: [],
        distance: distanceMap[profile.id], // Precomputed distance from locationService
      })
    );

    // ⭐ DEDUPLICATION: Remove any duplicate profiles by ID
    const uniqueProfiles: PotentialMatch[] = Array.from(
      new Map(profilesWithImages.map(p => [p.id, p])).values()
    );

    // ⭐ STRATIFIED SAMPLING: Fair distribution by account age
    // Bucket A (≤7 days): 3/15 (20%), Bucket B (8-30 days): 4/15 (27%)
    // Bucket C (1-6 months): 4/15 (27%), Bucket D (>6 months): 4/15 (26%)
    // This ensures new users get visibility (47%) while established users stay visible (53%)
    // ⭐ PER-USER RANDOMIZATION: Each user gets a unique shuffle order
    const shuffleSeed = getUserFeedSeed(userId);
    
    // ⭐ Check if we have a saved profile order for today
    // IMPORTANT: include the “feed signature” so unlocking countries regenerates a mixed order
    const feedSignature = buildFeedSignature(baseCountryCode, unlockedCountries, premiumForFeed, safeUserMaxDistance);
    const savedOrderKey = buildSavedOrderKey(userId, feedSignature);
    const allowedCountryCodesForFeed = Array.from(
      new Set([
        ...(baseCountryCode ? [baseCountryCode] : []),
        ...(premiumForFeed ? unlockedCountries : []),
      ])
    ).map((c) => normalizeCountryCode(String(c || ''))).filter(Boolean);
    const savedOrderRaw = readPersistentItem(savedOrderKey);

    const normCountry = (c: unknown) => (typeof c === 'string' ? normalizeCountryCode(c) : '');
    const validateRotationCoverage = (profiles: Array<{ country_code?: string | null }>) => {
      if (!premiumForFeed) return true;

      // Only require countries that actually exist in today's fetched pool.
      const availableCountries = new Set(profiles.map((p) => normCountry(p.country_code)).filter(Boolean));
      const requiredCountries = allowedCountryCodesForFeed.filter((c) => availableCountries.has(normCountry(c)));
      if (requiredCountries.length <= 1) return true;

      // Check the first chunk; if we're missing countries here, the saved order is likely stale/bad.
      const chunkSize = Math.min(profiles.length, Math.max(24, requiredCountries.length * 8));
      const firstChunk = profiles.slice(0, chunkSize);
      const seen = new Set(firstChunk.map((p) => normCountry(p.country_code)).filter(Boolean));
      return requiredCountries.every((c) => seen.has(normCountry(c)));
    };
    
    let savedOrderValid = false;
    let savedOrderIds: string[] = [];

    // (debug logs removed to keep console clean)
    
    let shuffled: typeof uniqueProfiles;
    
    if (savedOrderRaw) {
      try {
        const parsed: unknown = JSON.parse(savedOrderRaw);
        const obj = (parsed && typeof parsed === 'object') ? (parsed as Record<string, unknown>) : null;

        const savedPremium = obj?.premium === true;
        const savedCountries = Array.isArray(obj?.countries)
          ? obj!.countries.filter((c): c is string => typeof c === 'string')
          : [];
        const savedIds = Array.isArray(obj?.order)
          ? obj!.order.filter((id): id is string => typeof id === 'string')
          : [];


        const samePremium = savedPremium === premiumForFeed;
        const sameCountries =
          savedCountries.length === allowedCountryCodesForFeed.length &&
          savedCountries.every((c: string) => allowedCountryCodesForFeed.includes(normalizeCountryCode(c || '')));


        if (samePremium && sameCountries && savedIds.length > 0) {
          savedOrderValid = true;
          savedOrderIds = savedIds;
        }
      } catch {
        // ignore corrupt saved order
      }
    }

    if (savedOrderValid) {
      const orderMap = new Map(uniqueProfiles.map(p => [p.id, p]));

      const orderedProfiles = savedOrderIds
        .map(id => orderMap.get(id))
        .filter((p): p is typeof uniqueProfiles[0] => !!p);

      const seen = new Set(orderedProfiles.map(p => p.id));
      const newProfiles = uniqueProfiles.filter(p => !seen.has(p.id));

      shuffled = [...orderedProfiles, ...newProfiles];

      // ⭐ SAFETY: If saved order doesn't actually include all selected countries, rebuild.
      // This fixes cases where a stale/buggy saved order locks Premium into 1-2 countries.
      if (!validateRotationCoverage(shuffled)) {
        shuffled = uniqueProfiles;
        savedOrderValid = false;
      }

    } else {
      // Premium activated or countries changed → force rebuild
      // Server order (see get_random_discover_profiles) - no client re-shuffle.
      shuffled = uniqueProfiles;

    }

    // ⭐ ANDROID FIRST BATCH: Keep the initial visible batch small, refill later
    if (isAndroidPlatform()) {
      const androidInitialCap = 30;
      shuffled = shuffled.slice(0, androidInitialCap);
    }

    // TIER 2 — compatibility scoring. Biases the deck toward people who
    // share interests and/or sit close on the personality sliders with the
    // viewer, plus a soft distance preference - without collapsing it into a
    // rigid "best score first" sort (see applyCompatibilityWeighting's own
    // docblock for why: that would fight the fairness/variety machinery
    // above it, showing the same top-scoring handful to everyone). Runs
    // last, right before the liked-you injection, since it's meant to be
    // the finest-grained reorder on top of the pool composition the earlier
    // steps (country mix, age-bucket stratification, recency) established.
    //
    // A candidate never gets scored down for silence: interests/personality
    // components only ever fire when BOTH the viewer and that candidate
    // show real signal (see matchScoring.ts for exactly why - in this
    // schema, an empty/default value can't be told apart from "never
    // touched," so treating it as a score of zero would incorrectly
    // penalize people, not just skip them).
    //
    // Archived-mixin candidates are deliberately excluded from this scoring
    // pass and appended after it, always. Caught this by actually running
    // the feed end-to-end: a nearby archived profile's distance-decay score
    // alone was enough to land it in the "high compatibility" bucket -
    // meaning it could jump to the very FRONT of the deck, directly
    // contradicting "active always fills first, archived only fills gaps."
    // Tier 2 has no opinion on activity/staleness, so it can't be trusted to
    // preserve that ordering on its own.
    //
    // ⭐ STABILITY FIX: when a saved order was restored, only run this scoring
    // pass over the newly-appended profiles (people not in yesterday/earlier's
    // saved order) - never over the already-ordered prefix. A seeded shuffle is
    // only stable against its ORIGINAL input; feeding it its own prior output
    // (which restoring-then-rescoring effectively does, every single reload)
    // produces a genuinely different permutation each time even with an
    // identical seed, because Fisher-Yates walks the array's current order,
    // not some seed-derived absolute position. That was silently reshuffling
    // the whole deck - including the card currently on top - on every
    // refresh/relaunch, even though nothing had been swiped. Restricting
    // rescoring to only the unordered tail keeps the already-decided prefix
    // byte-for-byte identical across reloads, so the top card only ever
    // changes because it was actually swiped.
    const previouslyOrderedIds = new Set(savedOrderIds);
    const applyCompatWeighting = (pool: typeof shuffled, seedSuffix: string) => {
      const archivedMixin = pool.filter((p) => p.is_archived);
      const activePool = pool.filter((p) => !p.is_archived);
      const weightedActive = applyCompatibilityWeighting(
        activePool,
        {
          interests: currentUserData?.interests,
          favorites: parseFavorites(currentUserData?.favorites),
          introvert_extrovert: currentUserData?.introvert_extrovert,
          spontaneous_planner: currentUserData?.spontaneous_planner,
          messy_organized: currentUserData?.messy_organized,
        },
        distanceMap,
        `${shuffleSeed}${seedSuffix}`
      );
      return mixArchived(weightedActive, archivedMixin);
    };

    if (savedOrderValid) {
      const alreadyOrdered = shuffled.filter((p) => previouslyOrderedIds.has(p.id));
      const freshlyAdded = shuffled.filter((p) => !previouslyOrderedIds.has(p.id));
      shuffled = [...alreadyOrdered, ...applyCompatWeighting(freshlyAdded, '_compat_new')];
    } else {
      shuffled = applyCompatWeighting(shuffled, '_compat');
    }

    // Save profile order to localStorage (post-mix)
    try {
      const profileIds = shuffled.map(p => p.id);

      writePersistentItem(
        savedOrderKey,
        JSON.stringify({
          premium: premiumForFeed,
          countries: allowedCountryCodesForFeed,
          order: profileIds
        })
      );
    } catch (error) {
      // Ignore localStorage errors
    }

    // NOTE: "liked you" reveals used to also be injected here, baked directly
    // into this per-day persisted deck order (capped at 15% of the feed, in
    // fixed deck-position intervals). That ran independently of - and on top
    // of - the live per-swipe reveal schedule in useLikeBackInjection.ts,
    // making actual reveal frequency unpredictable and impossible to reason
    // about as one coherent rate. Reveals are now handled by exactly one
    // mechanism: the decaying swipe-based schedule in useLikeBackInjection.ts
    // (2 reveals in the first 20 swipes, 1 in the next 20, 1 in the next 30,
    // tapering further from there).

    // ⭐ PROFILE POSITION PERSISTENCE: Resume from last viewed profile
    const startIndex = resolveResumeIndex(shuffled, userId);

    const imageMap: { [key: string]: string[] } = {};
    if (shuffled.length > 0) {
      // Take first 4 profiles for the instant-paint batch (or fewer if less exist).
      // Only the top 1-2 cards are ever visible in the stack at once, and the
      // per-swipe preloader (preloadProfileImages, triggered on currentIndex change)
      // keeps loading further ahead as the user actually swipes - so this initial
      // batch only needs to cover first paint, not the whole session.
      const firstEight = shuffled.slice(0, 4);
      const firstEightIds = firstEight.map(p => p.id);

      // Get ALL approved images for the first 8 profiles
      const { data: imageRows, error: imgError } = await supabase
        .from('user_images')
        .select('user_id, image_url, image_order, label, caption')
        .in('user_id', firstEightIds)
        .eq('is_approved', true)
          .neq('image_order', -1)
        .order('user_id', { ascending: true })
        .order('image_order', { ascending: true });

      if (!imgError && imageRows) {
        mergeImageCaptions(imageRows);
        // Group by user_id
        const byUser: Record<string, string[]> = {};
        for (const row of imageRows) {
          if (!byUser[row.user_id]) byUser[row.user_id] = [];
          byUser[row.user_id].push(row.image_url);
        }

        // Apply limits:
        // 1st profile: 3 images
        // 2nd profile: 2 images
        // 3rd–8th: 1 image each
        firstEight.forEach((profile, index) => {
          const imgs = byUser[profile.id] || [];
          if (imgs.length === 0) return;

          let maxCount = 1;
          if (index === 0) maxCount = 3;
          else if (index === 1) maxCount = 2;

          imageMap[profile.id] = imgs.slice(0, maxCount);
        });
      }

      // If there were fewer than 8 profiles or any without images, it's fine.
      // The centralized preloader + loadAllImagesForProfile will keep loading the rest as user swipes.
    }

    // The deck keeps the server's order; there is no later re-sorted copy to swap in any more.
    const asyncActivityDeck = null;

    return {
      matches: shuffled,
      images: imageMap,
      distances: distanceMap,
      index: startIndex,
      asyncActivityDeck,
    };
  }, [premiumActive, currentUser, fetchUnlockedCountryProfiles, mergeImageCaptions]);

  // Batch language fetch (avoid per-card calls)
  const batchFetchLanguages = useCallback(async (profileIds: string[]) => {
    if (profileIds.length === 0) return;
    
    try {
      const { data, error } = await supabase
        .from('profiles')
        .select('id, preferred_language')
        .in('id', profileIds);
      
      if (!error && data) {
        const languageMap = data.reduce((acc, profile) => {
          if (profile.preferred_language) {
            acc[profile.id] = getLanguageName(profile.preferred_language);
          }
          return acc;
        }, {} as { [key: string]: string });
        setUserLanguages(prev => ({ ...prev, ...languageMap }));
      }
    } catch (error) {
      // Silently handle language fetch errors
    }
  }, []);

  const DISCOVER_DECK_CACHE_TTL_MS = useMemo(() => 60 * 60 * 1000, []); // 1 hour
  const buildDeckCacheKey = useCallback((cacheKey: string) => `driplove_discover_deck_${cacheKey}`, []);
  const deckMemoryCacheRef = useRef<Map<string, { ts: number; deck: MatchOrAd[] }>>(new Map());

  const readDeckCache = useCallback((cacheKey: string): MatchOrAd[] | null => {
    const key = buildDeckCacheKey(cacheKey);
    const readFromStorage = (store?: Storage) => {
      if (!store) return null;
      const raw = store.getItem(key);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as { ts: number; deck: MatchOrAd[] };
      if (!parsed?.ts || !Array.isArray(parsed?.deck)) return null;
      if (Date.now() - parsed.ts > DISCOVER_DECK_CACHE_TTL_MS) return null;
      return parsed.deck;
    };

    try {
      const local = readFromStorage(localStorage);
      if (local) return local;
    } catch {
      // ignore
    }

    try {
      const session = readFromStorage(sessionStorage);
      if (session) return session;
    } catch {
      // ignore
    }

    const mem = deckMemoryCacheRef.current.get(key);
    if (mem && Date.now() - mem.ts <= DISCOVER_DECK_CACHE_TTL_MS) {
      return mem.deck;
    }

    return null;
  }, [buildDeckCacheKey, DISCOVER_DECK_CACHE_TTL_MS]);

  const writeDeckCache = useCallback((cacheKey: string, deck: MatchOrAd[]) => {
    if (!Array.isArray(deck) || deck.length === 0) return;
    const key = `driplove_discover_deck_${cacheKey}`;
    const payload = JSON.stringify({ ts: Date.now(), deck });

    try {
      localStorage.setItem(key, payload);
    } catch {
      // ignore
    }

    try {
      sessionStorage.setItem(key, payload);
    } catch {
      // ignore
    }

    deckMemoryCacheRef.current.set(key, { ts: Date.now(), deck });
  }, []);

  // Companion to the effect above that writes `driplove_last_card_images_*` -
  // read back on the cache-restore path so the very first paint after a
  // relaunch doesn't have to wait on a network round trip for photo URLs.
  const readLastCardImagesCache = useCallback((userId: string): { [key: string]: string[] } | null => {
    try {
      const raw = localStorage.getItem(`driplove_last_card_images_${userId}`);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as { ts: number; images: { [key: string]: string[] } };
      if (!parsed?.ts || !parsed?.images) return null;
      if (Date.now() - parsed.ts > DISCOVER_DECK_CACHE_TTL_MS) return null;
      return parsed.images;
    } catch {
      return null;
    }
  }, [DISCOVER_DECK_CACHE_TTL_MS]);

  // Reorder an existing deck using a weighted profile list while keeping ad positions stable.
  const reorderDeckWithWeightedProfiles = useCallback(
    (deck: MatchOrAd[], weightedProfiles: PotentialMatch[], preserveRealHead = 5): MatchOrAd[] => {
      if (!deck.length || !weightedProfiles.length) return deck;

      const deckReal = deck.filter((item): item is PotentialMatch => !isAd(item));
      if (!deckReal.length) return deck;

      const preservedIds = new Set(
        deckReal.slice(0, Math.max(0, preserveRealHead)).map((p) => p.id)
      );

      const deckRealIds = new Set(deckReal.map((p) => p.id));
      const weightedReal = weightedProfiles.filter((p) => deckRealIds.has(p.id) && !preservedIds.has(p.id));

      if (weightedReal.length === 0) return deck;

      // Once every weighted profile has been placed, later slots must keep
      // their original card instead of reusing the last one - the previous
      // version kept `realIdx` pinned at `weightedReal.length - 1` forever,
      // which meant the same single profile got assigned to EVERY remaining
      // slot in the deck once the (usually much shorter) weighted list ran
      // out. That's the literal duplicate-card-every-swipe bug: the deck
      // looked huge, but most of it was one repeated person.
      let realIdx = 0;
      return deck.map((item) => {
        if (isAd(item)) return item;
        if (preservedIds.has(item.id)) return item;
        if (realIdx >= weightedReal.length) return item;
        const nextProfile = weightedReal[realIdx];
        realIdx += 1;
        return nextProfile;
      });
    },
    []
  );

  // Match tabs reuse fetchPotentialMatchesData exactly as-is (same query, same preferences); discoverRpc
  // narrows each query to the tab's ranked pool and narrowForCategory orders the result, closest first.
  // Closest match first; ties keep the deck's own order, which already favours people nearby. Archived people
  // without a photo go last (rankByCategoryPool). Ads stay put.
  const rankByPool = useCallback((list: MatchOrAd[]): MatchOrAd[] => {
    const pool = activePool();
    if (!pool) return list;
    const people = list.filter((item) => !isAd(item)) as PotentialMatch[];
    const ranked = rankByCategoryPool(people, pool);
    let next = 0;
    return list.map((item) => (isAd(item) ? item : ranked[next++]));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The first three people of each tab are different: when a tab's deck is built, anyone already among the
  // first three showing on another tab (For You, Sign Match, My Energy) moves just behind this tab's first
  // three. Order is otherwise kept; ads stay where they are.
  // `keep`: how many cards at the front are already on screen / previewed and must not move.
  const avoidOtherTabsTop = useCallback(<T extends MatchOrAd>(list: T[], keep = 0): T[] => {
    const current = discoverCategoryRef.current;
    const taken = new Set<string>();
    for (const [cat, snap] of Object.entries(categoryDeckSnapshotsRef.current)) {
      if (cat === current || !snap) continue;
      snap.matches.slice(snap.index).filter((m) => !isAd(m)).slice(0, 3).forEach((m) => taken.add(m.id));
    }
    if (taken.size === 0) return list;
    const people = list.filter((m) => !isAd(m));
    const top: T[] = people.slice(0, Math.min(keep, 3));
    for (const p of people.slice(top.length)) {
      if (top.length >= 3) break;
      if (!taken.has(p.id)) top.push(p);
    }
    const topIds = new Set(top.map((p) => p.id));
    const reordered = [...top, ...people.filter((p) => !topIds.has(p.id))];
    let next = 0;
    return list.map((m) => (isAd(m) ? m : reordered[next++]));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // What a match tab shows from a fetched batch: Sign Match = compatible signs; My Energy = its pool.
  // Closest first either way. For You: unchanged.
  const narrowForCategory = useCallback(<T extends MatchOrAd>(list: T[]): T[] => {
    const c = discoverCategoryRef.current;
    if (c === 'signMatch' || c === 'energy') return rankByPool(list.filter((item) => fitsCategory(item))) as T[];
    return list;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const fetchPotentialMatches = useCallback(async (opts?: { background?: boolean; cacheKey?: string }) => {

    if (!currentUser?.id) return;
    const isBackgroundFetch = opts?.background === true;

    // Swipe cache is now hydrated early via useEffect - no need to check here
    suppressFetchRef.current = false;

    // Latest-wins: if multiple fetches overlap (e.g., free -> premium flip),
    // only apply results from the most recent foreground invocation.
    // Background refreshes should not invalidate an in-flight initial foreground fetch.
    const fetchSeq = isBackgroundFetch ? fetchSequenceRef.current : ++fetchSequenceRef.current;
  
    try {
      // Only foreground fetches should drive the blocking loader.
      if (!isBackgroundFetch) {
        setIsLoading(true);
      }
      setNoMoreProfiles(false); // Reset when fetching new profiles
      setEmptyStateMode('exhausted');

      await ensureCategoryPool(discoverCategoryRef.current, allowedGenders);
      const result = await Promise.race([
        fetchPotentialMatchesData(currentUser.id, allowedGenders),
        new Promise<never>((_, reject) => {
          setTimeout(() => reject(new Error('Discover fetch timed out')), 25000);
        }),
      ]);

      // Sign Match narrows a random base-query batch down to only
      // compatible people (see narrowForCategory) - with a fairly
      // selective compatibility graph, a single batch can easily happen to
      // contain zero compatible people even when plenty exist overall
      // (get_random_discover_profiles samples fresh each call, so retrying
      // explores a different slice of the pool). Without retrying here, the
      // very first unlucky batch permanently showed "no sign matches" for
      // the rest of the session once combined with the category snapshot
      // cache below. Only retry when the RAW batch wasn't empty - a truly
      // empty raw batch means the base query itself is exhausted, which no
      // amount of retrying will fix.
      if (result) {
        if (fetchSeq !== fetchSequenceRef.current) {
          // Discard stale fetch results
          return;
        }
        const { matches, images, distances, index, asyncActivityDeck } = result;

        const narrowed = narrowForCategory(matches);
        // (the server deck's order is final: the other tabs' first cards never move it)
        const signFilteredMatches = isBackgroundFetch || isServerDeckResult(result) ? narrowed : avoidOtherTabsTop(narrowed);

        const matchesWithAds = injectAds(signFilteredMatches);

        // IMPORTANT: Maintain the invariant that the current card is always at index 0.
        // If we restore a resume index, trim the deck so we don't keep earlier cards around
        // (otherwise moveToNext() resetting currentIndex to 0 makes old profiles "come back").
        // "Resume where you left off" is For You only: the match tabs always open on their closest matches
        // (the saved card is For You's, and `index` was worked out on the unranked list anyway).
        const safeIndex = poolCategory(discoverCategoryRef.current)
          ? 0
          : Number.isFinite(index) ? Math.max(0, Math.min(index, matchesWithAds.length)) : 0;
        const initialDeck = safeIndex > 0 ? matchesWithAds.slice(safeIndex) : matchesWithAds;

        // Captured from inside the setState updater below so the deck cache
        // write further down persists what's ACTUALLY in React state (the
        // resumed card preserved at the front by the merge branch), not
        // `initialDeck` - this fetch's own raw/trimmed result. Writing
        // `initialDeck` here used to be the deeper half of the resume bug:
        // a background refresh's random sample often doesn't happen to
        // include the profile the user was actually looking at, so its own
        // resume-index calc lands on 0 for a totally different profile -
        // caching THAT (while React's live state correctly still showed the
        // real resumed card, since the merge preserves `prev`'s front)
        // poisoned the very next reload, which reads the cache fresh with
        // no live state to protect it.
        let deckForCache: MatchOrAd[] = initialDeck;
        setPotentialMatches(prev => {
          // ⭐ CRITICAL: Always filter against locally swiped profiles to prevent repetition
          const swipedIds = locallySwipedProfileIds.current;
          const now = Date.now();
          const thirtyDaysMs = PASS_EXPIRY_MS;

          const filterSwiped = (deck: MatchOrAd[]): MatchOrAd[] => {
            return deck.filter(item => {
              if (isAd(item)) return true;
              const swipeData = swipedIds.get(item.id);
              if (!swipeData) return true;
              // Always exclude liked profiles, exclude passed if < 30 days old
              if (swipeData.action === 'like') return false;
              return (now - swipeData.timestamp) >= thirtyDaysMs;
            });
          };

          const merged = prev.length === 0
            ? filterSwiped(initialDeck)
            : mergeDecksWithoutProfileDupes(prev, matchesWithAds, swipedIds);
          deckForCache = merged;
          return merged;
        });
        // Merge (not replace) userImages: this fetch's `images` map only covers
        // its OWN freshly-shuffled top-4 profiles. On a background cache-refresh
        // (opts?.background === true, fired right after a cold-start cache
        // restore), the resumed/current profile almost never lands in that
        // top-4, so a full replace here was wiping out image data the
        // cache-restore preload effect had just loaded for it - leaving the
        // resumed card's photos blank until the user swiped away (at which
        // point a different preload path takes over). Merging preserves
        // already-loaded images for every other profile while still applying
        // this fetch's own results; on a true first load `prev` is empty so
        // merge and replace are equivalent.
        setUserImages(prev => ({ ...prev, ...images }));
        setUserDistances(distances);
        setCurrentIndex(0);

        // ⭐ ASYNC ACTIVITY WEIGHTING: apply after first paint to keep UI snappy
        if (asyncActivityDeck) {
          setTimeout(() => {
            setPotentialMatches(prev => {
              const weightedDeck = reorderDeckWithWeightedProfiles(prev, asyncActivityDeck, 6);
              return weightedDeck;
            });
          }, 0);
        }

        // ⭐ SMART INITIAL IMAGE PRELOADING: Load images with priority
        // First 8 profiles: 1 image each (already loaded in images object)
        // Now preload them with correct priority
        Object.entries(images).forEach(([, imageUrls], index) => {
          if (imageUrls.length > 0) {
            if (index === 0) {
              // Current profile: preload first 3 images with high priority
              preloadImages(imageUrls.slice(0, 3), 'high');
            } else if (index === 1) {
              // Next profile: preload first 2 images with medium priority
              preloadImages(imageUrls.slice(0, 2), 'medium');
            } else {
              // Other profiles: preload first image with low priority
              preloadImages([imageUrls[0]], 'low');
            }
          }
        });

        const cacheKeyForWrite = opts?.cacheKey;
        if (cacheKeyForWrite) {
          writeDeckCache(cacheKeyForWrite, deckForCache);
        }

        // Mark as complete immediately
        setIsLoading(false);
        setHasCompletedInitialFetch(true);

        // ⭐ FAST LOADING: Defer language fetching to not block UI
        // Profiles render with missing language names, then update when languages load
        const profileIds = matches.map(m => m.id).filter(Boolean);
        if (profileIds.length > 0) {
          setTimeout(() => batchFetchLanguages(profileIds), 0);
        }
      }
    } catch (error) {
      const err = error as {
        message?: unknown;
        details?: unknown;
        hint?: unknown;
        code?: unknown;
      };
      console.error('[DiscoverPage] Fetch error:', {
        message: err?.message,
        details: err?.details,
        hint: err?.hint,
        code: err?.code,
        raw: error,
      });

      // Only show message if user is offline
      if (!navigator.onLine) {
        toast({
          title: "Connection issue",
          description: "You seem offline. Please check your connection.",
          variant: "destructive",
        });
      }

      setPotentialMatches([]);
      // Fetch errors are not true feed exhaustion.
      setNoMoreProfiles(false);
      setEmptyStateMode('transient-error');
      setIsLoading(false);
      setHasCompletedInitialFetch(true);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentUser, allowedGenders, toast, fetchPotentialMatchesData, injectAds, batchFetchLanguages, narrowForCategory, ensureCategoryPool]);

  // ⭐ SMART BACKGROUND LOADING: Preload more profiles when user is idle
  // ⭐ ANDROID FIX: Limited idle loading on Android (20 profiles max) to balance UX and performance
  useEffect(() => {
    if (!hasCompletedInitialFetch) return;
    if (potentialMatches.length === 0) return;
    // Server deck: only the next 3 cards are ever warmed (per-swipe effect below) - nothing further ahead.
    if (skip.idleBackgroundPreload) return;
    
    const isAndroid = isAndroidPlatform();
    
    let idleTimer: NodeJS.Timeout;
    let isIdle = false;
    const backgroundTimers = new Set<ReturnType<typeof setTimeout>>();
    const scheduleBackground = (run: () => void, delay: number) => {
      const timer = setTimeout(() => {
        backgroundTimers.delete(timer);
        if (isIdle) run();
      }, delay);
      backgroundTimers.add(timer);
    };
    const cancelBackground = () => {
      backgroundTimers.forEach(clearTimeout);
      backgroundTimers.clear();
    };
    
    const startIdleLoading = () => {
      isIdle = true;
      
      // ⭐ ANDROID OPTIMIZATION: Limit background loading to 20 profiles on Android
      // This caches profiles for smoother swiping when user returns, while staying memory-friendly
      const maxBackgroundProfiles = isAndroid ? 20 : 15;
      const backgroundStartOffset = currentIndexRef.current + (isAndroid ? 3 : 2); // Only warm cards ahead of the viewer
      const backgroundEndOffset = isAndroid ? Math.min(backgroundStartOffset + maxBackgroundProfiles, potentialMatches.length) : 8;
      const staggerDelay = isAndroid ? 800 : 500; // Longer delay on Android to reduce CPU pressure
      
      // Background load remaining images for upcoming profiles (if not already loaded)
      const profilesToBackgroundLoad = potentialMatches.slice(backgroundStartOffset, backgroundEndOffset).filter(p => !isAd(p)) as PotentialMatch[];
      
      profilesToBackgroundLoad.forEach((profile, idx) => {
        const allImages = userImagesRef.current[profile.id] || [];
        const loadedCount = (userImages[profile.id] || []).length;
        
        // If this profile has more images than currently loaded, load them
        if (allImages.length > loadedCount) {
          const remainingImages = allImages.slice(loadedCount);
          // Stagger the loading to avoid network congestion
          scheduleBackground(() => {
            if (isIdle) {
              preloadImages(remainingImages, 'low');
            }
          }, idx * staggerDelay);
        }
      });
      
      // ⭐ PROACTIVE LOADING: Load images for far profiles in the background
      // Android: Load profiles up to the 20-profile limit; iOS/Web: Load more aggressively
      const farProfilesStart = isAndroid ? backgroundEndOffset : currentIndexRef.current + 8;
      const farProfilesEnd = isAndroid ? Math.min(farProfilesStart + 10, backgroundStartOffset + maxBackgroundProfiles) : 15;
      const farStartDelay = isAndroid ? 3000 : 2000; // Longer initial delay on Android
      const farStaggerDelay = isAndroid ? 1500 : 1000; // Longer stagger on Android
      
      const farProfiles = potentialMatches.slice(farProfilesStart, farProfilesEnd).filter(p => !isAd(p)) as PotentialMatch[];
      farProfiles.forEach((profile, idx) => {
        // Only load if we haven't started loading this profile yet
        if (!userImages[profile.id] && !requestedImageProfileIds.current.has(profile.id)) {
          scheduleBackground(() => {
            if (isIdle) {
              requestedImageProfileIds.current.add(profile.id);
              loadAllImagesForProfile(profile.id).then(imgs => {
                if (isIdle && imgs && imgs.length > 0) {
                  setUserImages(prevImgs => ({ ...prevImgs, [profile.id]: imgs }));
                  // Preload first image with low priority
                  preloadImages([imgs[0]], 'low');
                }
                requestedImageProfileIds.current.delete(profile.id);
              });
            }
          }, farStartDelay + idx * farStaggerDelay);
        }
      });
    };
    
    const resetIdleTimer = () => {
      isIdle = false;
      clearTimeout(idleTimer);
      cancelBackground();
      // ⭐ ANDROID FIX: Slightly longer idle delay on Android (3s vs 2s)
      const idleDelay = isAndroid ? 3000 : 2000;
      idleTimer = setTimeout(startIdleLoading, idleDelay);
    };
    
    // Listen for user activity
    window.addEventListener('touchstart', resetIdleTimer);
    window.addEventListener('mousedown', resetIdleTimer);
    
    // Start initial timer
    resetIdleTimer();
    
    return () => {
      isIdle = false;
      clearTimeout(idleTimer);
      cancelBackground();
      window.removeEventListener('touchstart', resetIdleTimer);
      window.removeEventListener('mousedown', resetIdleTimer);
    };
  }, [hasCompletedInitialFetch, potentialMatches, userImages, preloadImages, loadAllImagesForProfile, skip.idleBackgroundPreload]);

  // Mark truly empty after retry completes (separate effect to avoid loops)
  useEffect(() => {
    if (!premiumActive) return;
    if (potentialMatches.length > 0) return;
    if (!noMoreProfiles) return;
    if (!premiumEmptyAutoRetryRef.current) return;
    
    // Only mark as truly empty after the retry completed and still found nothing
    setPremiumTrulyEmptyAfterRetry(true);
    premiumEmptyAutoRetryRef.current = false;
  }, [premiumActive, potentialMatches.length, noMoreProfiles]);

  const preloadProfileImages = useCallback((profiles: PotentialMatch[], startIndex: number = 0) => {
    const isAndroid = isAndroidPlatform();
    // ⭐ ANDROID FIX: Increased batch size from 3 to 5 for smoother swiping
    // This ensures next profiles are ready when user swipes quickly
    // Server deck: the card on screen and the next 3 - never more, never a card already passed (those leave the deck).
    const batchSize = deckPreloadBatch(serverDeckRef.current ? 'v2' : 'legacy', isAndroid);
    const profilesToLoad = profiles.slice(startIndex, startIndex + batchSize);
    
    // Filter out profiles that are already loaded or currently loading
    const profilesNeedingImages = profilesToLoad.filter((user) => {
      if (!user?.id) return false;
      if (userImagesRef.current[user.id]?.length > 0) return false; // Already loaded
      if (requestedImageProfileIds.current.has(user.id)) return false; // Already loading
      return true;
    });

    if (profilesNeedingImages.length === 0) return;

    const idsToLoad = profilesNeedingImages.map((u) => u.id);
    idsToLoad.forEach((id) => requestedImageProfileIds.current.add(id));

    // Load in background - don't await
    (async () => {
      try {
        type UserImageRow = { user_id: string; image_url: string; image_order: number | null; label?: string | null; caption?: string | null };

        const { data: imageRows } = await supabase
          .from('user_images')
          .select('user_id, image_url, image_order, label, caption')
          .in('user_id', idsToLoad)
          .eq('is_approved', true)
          .neq('image_order', -1)
          .order('user_id', { ascending: true })
          .order('image_order', { ascending: true })
          .returns<UserImageRow[]>();

        if (imageRows) mergeImageCaptions(imageRows);

        const byUser: Record<string, string[]> = {};
        const allowedUserIds = new Set(idsToLoad);
        for (const row of imageRows || []) {
          if (!row?.user_id || !row?.image_url) continue;
          if (!allowedUserIds.has(row.user_id)) continue;
          if (!byUser[row.user_id]) byUser[row.user_id] = [];
          byUser[row.user_id].push(row.image_url);
        }

        const userImageUpdates: Record<string, string[]> = {};
        const usersWithImages: PotentialMatch[] = [];

        // Build updates first, then apply in one state update to reduce re-renders.
        for (const user of profilesNeedingImages) {
          const imageUrls = byUser[user.id] || [];
          if (imageUrls.length === 0) {
            requestedImageProfileIds.current.delete(user.id);
            continue;
          }
          userImageUpdates[user.id] = imageUrls;
          usersWithImages.push(user);
        }

        if (Object.keys(userImageUpdates).length > 0) {
          setUserImages((prev) => ({ ...prev, ...userImageUpdates }));
        }

        // Every platform warms photos through the shared preloader (the
        // browser's own cache, the exact URL the card renders), first photo
        // of each profile ahead of the rest. iOS/web used to also download
        // EVERY photo of the next 10 profiles at once into blob copies - no
        // limit on how many at a time, competing with the photo actually
        // needed next, and each profile finishing re-rendered the whole page,
        // often mid-swipe. That was the stutter and the "loads while swiping".
        // The per-swipe effect below promotes the next cards to high priority.
        preloadImages(usersWithImages.map((user) => userImageUpdates[user.id][0]).filter(Boolean), 'medium');
        preloadImages(usersWithImages.flatMap((user) => userImageUpdates[user.id].slice(1)), 'low');
        for (const user of usersWithImages) {
          requestedImageProfileIds.current.delete(user.id);
        }
      } catch {
        // ignore preload errors; fallback to original URLs
      } finally {
        // Ensure we don't leak "loading" state
        idsToLoad.forEach((id) => requestedImageProfileIds.current.delete(id));
      }
    })();
  }, [mergeImageCaptions, preloadImages]);

  // Force refresh function for preference changes
  const forceRefresh = useCallback(() => {
    if (!currentUser?.id) return;

    // Reset the initialized ref to force re-initialization
    initializedUserRef.current = null;
    // A manual refresh starts the back-off over: refills and recovery checks run at their normal pace again.
    refillEmptyStreakRef.current = 0;
    recoveryDelayRef.current = RECOVERY_BASE_DELAY_MS;
    deckEndConfirmedAtRef.current = 0;

    // Reset deck state
    fetchSequenceRef.current += 1;
    revokeAllBlobUrls();
    setPotentialMatches([]);
    setCurrentIndex(0);
    setImageIndex(0);
    setNoMoreProfiles(false);
    setEmptyStateMode('exhausted');
    setHasCompletedInitialFetch(false);
    setIsArchivedFallback(false);
    setPremiumTrulyEmptyAfterRetry(false);
    premiumEmptyAutoRetryRef.current = false;
    
    // Trigger re-initialization by updating a state that's in the dependency array
    // The main useEffect will pick this up and re-run
    setIsLoading(true);
  }, [currentUser?.id, revokeAllBlobUrls]);

  // Self-heal when client cache/pagination gets stuck on a false empty
  // state. Cooldown-gated, not one-shot: it used to permanently disable
  // itself after firing once per user/premium-status change, so on a long
  // swiping session, the FIRST "no more profiles" of the session could
  // self-heal correctly, but any later one (even minutes afterward, even
  // with a huge archived/unlocked-country pool genuinely still available)
  // would never get checked again - directly working against "keep loading
  // until they truly run out." A cooldown lets it re-check as many times
  // as the user actually hits empty, while still preventing tight loops.
  const lastEmptyStateRecoveryAtRef = useRef(0);
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // A genuine, always-changing dependency to force the effect below to
  // re-run on a timer - toggling noMoreProfiles false-then-true in the same
  // tick wouldn't work here, since React 18 batches synchronous state
  // updates and would just compute the same end value (true) it started
  // with, seeing no change at all.
  const [emptyStateRetryTick, setEmptyStateRetryTick] = useState(0);
  const EMPTY_STATE_RECOVERY_COOLDOWN_MS = 15_000;
  // Gap before the next recovery check: starts at 15s and doubles (30s, 60s, max 120s) while the pool stays
  // empty, so a drained pool is not hammered all day. Resets when cards arrive, on a manual refresh, or when
  // the user/plan changes.
  const recoveryDelayRef = useRef(EMPTY_STATE_RECOVERY_COOLDOWN_MS);
  useEffect(() => {
    lastEmptyStateRecoveryAtRef.current = 0;
    recoveryDelayRef.current = EMPTY_STATE_RECOVERY_COOLDOWN_MS;
  }, [currentUser?.id, premiumActive]);
  useEffect(() => {
    if (potentialMatches.length > 0) recoveryDelayRef.current = EMPTY_STATE_RECOVERY_COOLDOWN_MS;
  }, [potentialMatches.length]);
  // Coming back to the app while the "no more profiles" screen is up: check again (still honours the back-off).
  useEffect(() => {
    const onVisible = () => {
      if (!document.hidden) setEmptyStateRetryTick((t) => t + 1);
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, []);

  useEffect(() => {
    if (!currentUser?.id) return;
    if (!hasCompletedInitialFetch) return;
    if (!noMoreProfiles) return;
    if (potentialMatches.length > 0) return;
    // Not looking at Discover (other tab / app in the background): don't poll; the visibility + tab effects re-run this.
    if (!isActiveTab || (typeof document !== 'undefined' && document.hidden)) return;
    const now = Date.now();
    if (now - lastEmptyStateRecoveryAtRef.current < recoveryDelayRef.current) return;

    lastEmptyStateRecoveryAtRef.current = now;
    let isCancelled = false;

    const runRecovery = async () => {
      // 1) Direct DB sanity query (bypass local cache/deck state).
      // If DB has valid candidates, immediately repopulate instead of showing empty.
      try {
        const userId = currentUser.id;
        const userPref = currentUser.preference || 'everyone';
        const allowedGendersForRecovery = getGenderFilter(userPref);

        const [{ data: currentUserData }, likesRes, matchesRes, blocksRes, passesRes, cooldownsRes] = await Promise.all([
          supabase
            .from('profiles')
            .select('max_distance, distance_preference, country, country_code, min_age, max_age, latitude, longitude, unlocked_countries')
            .eq('id', userId)
            .single(),
          fetchAllRows<{ liked_id: string }>(() => supabase.from('likes').select('liked_id').eq('liker_id', userId)),
          supabase.from('matches').select('user1_id,user2_id').or(`user1_id.eq.${userId},user2_id.eq.${userId}`),
          fetchBlockRows(userId),
          supabase
            .from('passes')
            .select('passed_id,passed_at')
            .eq('passer_id', userId)
            .gte('passed_at', new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString()),
          supabase
            .from('match_cooldowns')
            .select('user1_id, user2_id')
            .or(`user1_id.eq.${userId},user2_id.eq.${userId}`)
            .gt('expires_at', new Date().toISOString()),
        ]);

        if (!isCancelled && currentUserData) {
          const baseCountryCode = getTrustedBaseCountryCode(currentUserData.country_code, currentUserData.country);
          const maxDistanceRaw = Number(currentUserData.max_distance ?? currentUserData.distance_preference ?? DEFAULT_MAX_DISTANCE_KM);
          // BUG FIX: this recovery pass capped distance at the free-tier limit
          // unconditionally, same class of bug as the country-code fix above -
          // a premium user's recovery query was silently narrowed to the free
          // distance cap even though the main fetch respects their real one.
          const distanceCapForRecovery = premiumActive ? PREMIUM_USER_MAX_DISTANCE_KM : FREE_USER_MAX_DISTANCE_KM;
          const maxDistance = Number.isFinite(maxDistanceRaw) && maxDistanceRaw > 0 ? Math.min(maxDistanceRaw, distanceCapForRecovery) : DEFAULT_MAX_DISTANCE_KM;
          const minAge = Number(currentUserData.min_age ?? DEFAULT_MIN_AGE);
          const maxAge = Number(currentUserData.max_age ?? DEFAULT_MAX_AGE);
          // BUG FIX: this whole recovery pass used to be written as if every
          // user were free - hardcoded to baseCountryCode only, active
          // profiles only, and a distance box centered on the viewer's own
          // coordinates applied unconditionally. For a premium user with
          // unlocked countries, that silently hid every candidate from
          // those countries (and every archived one everywhere) right at
          // the one check that's supposed to catch a false "no more
          // profiles" - so it never could. Same allowedCountryCodes/gating
          // pattern used by the main fetch above.
          const allowedCountryCodes = Array.from(
            new Set([
              ...(baseCountryCode ? [baseCountryCode] : []),
              ...(premiumActive ? normalizeCountryCodeList(currentUserData.unlocked_countries, baseCountryCode) : []),
            ])
          ).map((c) => normalizeCountryCode(String(c || ''))).filter(Boolean);

          const excluded = new Set<string>([userId]);
          (likesRes || []).forEach((x) => x?.liked_id && excluded.add(x.liked_id));
          (matchesRes.data || []).forEach((m) => {
            const other = m.user1_id === userId ? m.user2_id : m.user1_id;
            if (other) excluded.add(other);
          });
          (blocksRes.data || []).forEach((b) => {
            if (b?.blocked_id) excluded.add(b.blocked_id);
            if (b?.blocker_id) excluded.add(b.blocker_id);
          });
          (passesRes.data || []).forEach((p) => p?.passed_id && excluded.add(p.passed_id));
          (cooldownsRes.data || []).forEach((c) => {
            const other = c.user1_id === userId ? c.user2_id : c.user1_id;
            if (other) excluded.add(other);
          });

          // Swipes are optimistic: the deck removes a card immediately and persists
          // the like/pass to the DB in the background afterward. This query only
          // knows about DB-persisted swipes, so without also checking this local,
          // in-memory record, a profile swiped moments ago (whose write hasn't
          // landed yet) would get pulled right back into the deck it was just
          // removed from - showing up as if the swipe never happened.
          const now = Date.now();
          const thirtyDaysMs = PASS_EXPIRY_MS;
          const locallyExcluded = new Set<string>();
          for (const [id, data] of locallySwipedProfileIds.current.entries()) {
            if (data.action === 'like' || (now - data.timestamp) < thirtyDaysMs) {
              locallyExcluded.add(id);
            }
          }

          const runRecoveryQuery = async (archived: boolean): Promise<ProfileRow[]> => {
            const recoveryCountryCodes = premiumActive && allowedCountryCodes.length > 0
              ? allowedCountryCodes
              : (baseCountryCode ? [baseCountryCode] : []);
            if (recoveryCountryCodes.length === 0) return [];

            // Distance applies to everyone inside the home country. A
            // server-side box can only be used when unlocked countries
            // aren't part of this query (it would be centered on the
            // viewer and wrongly exclude them); otherwise it's enforced
            // client-side, home-country rows only, below.
            const hasUnlockedInRecovery = premiumActive && recoveryCountryCodes.length > 1;
            const recoveryRadiusInDegrees = (!hasUnlockedInRecovery && currentUserData.latitude && currentUserData.longitude)
              ? boundingBoxDegrees(maxDistance, Number(currentUserData.latitude), Number(currentUserData.longitude))
              : null;

            // ⭐ FAIRNESS: server-side ORDER BY feed_random_weight (a stable,
            // indexed column reshuffled once nightly via pg_cron, not a
            // fresh random() per call) - see get_random_discover_profiles.
            // RPC params travel in the POST body, so the full exclusion set is
            // always usable here too (no more ~90-id URL-length cap).
            const { data: rows } = await discoverRpc({
              p_country_codes: recoveryCountryCodes,
              p_allowed_genders: allowedGendersForRecovery,
              p_archived: archived,
              p_excluded_ids: Array.from(excluded),
              p_limit: 200,
              p_lat: recoveryRadiusInDegrees != null ? currentUserData.latitude : null,
              p_lon: recoveryRadiusInDegrees != null ? currentUserData.longitude : null,
              p_radius_degrees: recoveryRadiusInDegrees,
            });
            return (Array.isArray(rows) ? (rows as ProfileRow[]) : [])
              .filter((p) => {
                // Final guard for large exclusion lists (liked/matched/passed/blocked).
                if (excluded.has(p.id)) return false;
                if (locallyExcluded.has(p.id)) return false;
                if (!matchesReciprocalPreference(currentUser.gender, p.preference)) return false;
                if (premiumActive) {
                  const cc = normalizeCountryCode(p.country_code || '');
                  if (!cc || !allowedCountryCodes.includes(cc)) return false;
                } else {
                  if (!baseCountryCode) return false;
                  if (!isLocalCountryForFreeUser(p, baseCountryCode)) return false;
                }
                if (!p.date_of_birth) return false;
                const age = calculateAge(p.date_of_birth);
                if (!Number.isFinite(age) || age < minAge || age > maxAge) return false;
                if (currentUserData.latitude && currentUserData.longitude && p.latitude && p.longitude) {
                  const cc = normalizeCountryCode(p.country_code || '');
                  const isHomeCountry = !baseCountryCode || !cc || cc === baseCountryCode;
                  if (isHomeCountry) {
                    const d = calculateDistance(currentUserData.latitude, currentUserData.longitude, p.latitude, p.longitude);
                    if (d > maxDistance) return false;
                  }
                }
                return true;
              });
          };

          // Active pool first; only reach for archived if active is genuinely empty -
          // same tiering the rest of Discover uses, which this recovery pass
          // previously skipped entirely (it only ever checked is_archived = false).
          let recoveredRows = await runRecoveryQuery(false);
          if (!isCancelled && recoveredRows.length === 0) {
            recoveredRows = await runRecoveryQuery(true);
          }

          const recoveredProfiles = recoveredRows.map((p) => toPotentialMatch(p, { images: [] })).filter((p) => fitsCategory(p));

          if (!isCancelled && recoveredProfiles.length > 0) {
            setPotentialMatches(injectAds(recoveredProfiles));
            setCurrentIndex(0);
            setImageIndex(0);
            setNoMoreProfiles(false);
            setIsLoading(false);
            return;
          }
        }
      } catch {
        // ignore direct recovery errors and continue with cache reset path
      }

      // 2) Fallback: clear stale Discover cache and force a fresh initialization.
      try {
        const userId = currentUser.id;
        const swipedKey = `swiped_profiles_${userId}`;
        const lastProfileKey = `driplove_last_profile_${userId}`;
        const lastProfileTimeKey = `driplove_last_profile_time_${userId}`;

        try { localStorage.removeItem(swipedKey); } catch { /* ignore */ }
        try { sessionStorage.removeItem(swipedKey); } catch { /* ignore */ }
        try { localStorage.removeItem(lastProfileKey); } catch { /* ignore */ }
        try { localStorage.removeItem(lastProfileTimeKey); } catch { /* ignore */ }
        try { sessionStorage.removeItem(lastProfileKey); } catch { /* ignore */ }
        try { sessionStorage.removeItem(lastProfileTimeKey); } catch { /* ignore */ }

        const deckPrefix = `driplove_discover_deck_${userId}_`;
        const orderPrefix = `driplove_profile_order_${userId}_`;

        try {
          Object.keys(localStorage).forEach((key) => {
            if (key.startsWith(deckPrefix) || key.startsWith(orderPrefix)) {
              localStorage.removeItem(key);
            }
          });
        } catch {
          // ignore
        }

        try {
          Object.keys(sessionStorage).forEach((key) => {
            if (key.startsWith(deckPrefix) || key.startsWith(orderPrefix)) {
              sessionStorage.removeItem(key);
            }
          });
        } catch {
          // ignore
        }
      } catch {
        // ignore recovery cleanup errors
      }

      if (isCancelled) return;
      // The direct DB sanity query above already found no eligible candidates,
      // AND we just cleared all local caches.  There is genuinely nobody left to
      // show right now, so settle into the exhausted empty state rather than
      // calling forceRefresh() — which would reset hasCompletedInitialFetch→false
      // and isLoading→true and could stall forever if the re-triggered fetch
      // never completes (e.g. for users who truly have 0 eligible profiles).
      locallySwipedProfileIds.current.clear();
      setNoMoreProfiles(true);
      setEmptyStateMode('exhausted');
      setIsLoading(false);
      // hasCompletedInitialFetch stays true so the UI renders the empty state
      // card instead of the spinner.

      // Keep checking, on the same cooldown, instead of going silent forever.
      // setNoMoreProfiles(true) above is a no-op re-render when it's already
      // true (React bails out on an unchanged boolean), so without this timer
      // nothing would ever re-run this effect again once genuinely empty -
      // "no more profiles" would stick even if a candidate becomes eligible
      // moments later (someone else's account/like activity, a swipe elsewhere
      // freeing a slot, etc.), only fixable by the user manually refreshing.
      const nextDelay = recoveryDelayRef.current;
      recoveryDelayRef.current = nextRecoveryDelayMs(nextDelay);
      retryTimerRef.current = setTimeout(() => {
        if (isCancelled) return;
        lastEmptyStateRecoveryAtRef.current = 0; // allow the next run immediately
        setEmptyStateRetryTick((t) => t + 1);
      }, nextDelay);
    };

    void runRecovery();

    return () => {
      isCancelled = true;
      if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
    };
  }, [
    currentUser?.id,
    hasCompletedInitialFetch,
    noMoreProfiles,
    potentialMatches.length,
    forceRefresh,
    premiumActive,
    currentUser?.preference,
    getGenderFilter,
    injectAds,
    emptyStateRetryTick,
    isActiveTab,
  ]);

  // Expose force refresh to window for ProfilePage to trigger
  useEffect(() => {
    if (typeof window !== 'undefined') {
      const win = window as Window & { discoverForceRefresh?: () => void };
      win.discoverForceRefresh = forceRefresh;
      return () => {
        delete win.discoverForceRefresh;
      };
    }
  }, [forceRefresh]);

  // Main effect to fetch data - optimized for fast loading
  useEffect(() => {
    if (!currentUser?.id) return;

    // Reset deck when premium context changes so we don't keep a stale single-country deck.
    if (lastPremiumActiveRef.current !== null && lastPremiumActiveRef.current !== premiumActive) {
      // Invalidate any in-flight fetch results so they cannot overwrite the new deck.
      fetchSequenceRef.current += 1;

      // Keep empty-state UI visible while this automatic re-initialization runs.
      // This avoids flashing the foreground "finding matches" loader when the user
      // is already in a confirmed empty state and we are just refreshing in background.
      const shouldKeepEmptyStateVisible =
        hasCompletedInitialFetchRef.current && potentialMatchesRef.current.length === 0;

      setPotentialMatches([]);
      setCurrentIndex(0);
      setImageIndex(0);
      setNoMoreProfiles(false);
      setHasCompletedInitialFetch(!shouldKeepEmptyStateVisible ? false : true);
      setIsArchivedFallback(false);
      setPremiumTrulyEmptyAfterRetry(false);
      premiumEmptyAutoRetryRef.current = false;

      if (shouldKeepEmptyStateVisible) {
        setIsLoading(false);
      }
    }
    lastPremiumActiveRef.current = premiumActive;

    // Create preference hash from key fields that affect matching
    const baseCountryCodeForKey = getTrustedBaseCountryCode(currentUser.country_code, currentUser.country);
    // CRITICAL: For FREE users, ignore unlocked_countries in cache key (they shouldn't see international profiles)
    const unlockedCountriesForKey = premiumActive 
      ? (currentUser.unlocked_countries || []).sort().join(',')
      : ''; // Free users always get empty unlocked countries
    const prefHash = [
      currentUser.gender || '',
      currentUser.preference || '',
      currentUser.min_age || '',
      currentUser.max_age || '',
      currentUser.max_distance || '',
      baseCountryCodeForKey,
      unlockedCountriesForKey,
    ].join('_');

    // Create cache key that includes date, premium status, AND preferences
    const today = new Date().toISOString().split('T')[0];
    const cacheKey = `${currentUser.id}_${today}_${premiumActive ? 'premium' : 'free'}_${prefHash}`;

    if (initializedUserRef.current === cacheKey) {
      return; // Already initialized for this user today with these preferences
    }

    // ⭐ CRITICAL FIX: Reconcile local swipe cache against DB source-of-truth on page load.
    // This prevents stale/corrupt local swipe entries from permanently hiding valid profiles.
    // Keep only server-backed history + very recent optimistic local swipes.
    // Resolves true when the reconciliation RELEASED someone: an id the local swipe history was still hiding that
    // the server does not know about (a stale entry). Only then can a fresh deck differ from the one just loaded.
    const syncDbLikesToLocalStorage = async (): Promise<boolean> => {
      try {
        // Fetch likes/matches/passes that Discover exclusion logic depends on.
        const now = Date.now();
        const thirtyDaysAgo = new Date(now - 30 * 24 * 60 * 60 * 1000).toISOString();
        // Keep unsynced optimistic swipes only for a short grace window.
        const LOCAL_OPTIMISTIC_GRACE_MS = 10 * 60 * 1000;
        
        const [likesResult, matchesResult, passesResult] = await Promise.all([
          supabase
            .from('likes')
            .select('liked_id, created_at')
            .eq('liker_id', currentUser.id),
          supabase
            .from('matches')
            .select('user1_id, user2_id, created_at')
            .or(`user1_id.eq.${currentUser.id},user2_id.eq.${currentUser.id}`),
          supabase
            .from('passes')
            .select('passed_id, passed_at')
            .eq('passer_id', currentUser.id)
            .gte('passed_at', thirtyDaysAgo)
        ]);

        const reconciled = new Map<string, { action: 'like' | 'pass'; timestamp: number }>();

        // Merge server likes (permanent exclusion)
        if (likesResult.data && likesResult.data.length > 0) {
          for (const like of likesResult.data) {
            const likedId = like.liked_id;
            if (!likedId) continue;
            const timestamp = like.created_at ? new Date(like.created_at).getTime() : now;
            reconciled.set(likedId, { action: 'like', timestamp });
          }
        }

        // Merge server matches as permanent likes
        if (matchesResult.data && matchesResult.data.length > 0) {
          for (const match of matchesResult.data) {
            const matchedId = match.user1_id === currentUser.id ? match.user2_id : match.user1_id;
            if (!matchedId) continue;
            const timestamp = match.created_at ? new Date(match.created_at).getTime() : now;
            reconciled.set(matchedId, { action: 'like', timestamp });
          }
        }

        // Merge server passes (30-day exclusion)
        if (passesResult.data && passesResult.data.length > 0) {
          for (const pass of passesResult.data) {
            const passedId = pass.passed_id;
            if (!passedId) continue;
            // Never downgrade a permanent like/match into pass
            if (reconciled.get(passedId)?.action === 'like') continue;
            const timestamp = pass.passed_at ? new Date(pass.passed_at).getTime() : now;
            reconciled.set(passedId, { action: 'pass', timestamp });
          }
        }

        // Preserve only very recent optimistic local entries that might not be synced yet.
        for (const [id, data] of locallySwipedProfileIds.current.entries()) {
          if (!id || !data) continue;
          if (reconciled.has(id)) continue;
          if (!Number.isFinite(data.timestamp)) continue;
          if ((now - data.timestamp) <= LOCAL_OPTIMISTIC_GRACE_MS) {
            reconciled.set(id, data);
          }
        }

        // Was anyone hidden only by the local history (liked, or passed in the last 30 days) and is not any more?
        let released = false;
        for (const [id, data] of locallySwipedProfileIds.current.entries()) {
          if (!id || !data || reconciled.has(id)) continue;
          if (data.action === 'like' || (now - data.timestamp) < PASS_EXPIRY_MS) {
            released = true;
            break;
          }
        }

        locallySwipedProfileIds.current = reconciled;
        persistSwipedIds();
        return released;
      } catch (error) {
        // Silently fail - app will still work with localStorage data
        console.warn('[DiscoverPage] Failed to sync DB likes/matches:', error);
        return false;
      }
    };

    // Ensure local swipe history is hydrated before we read cached decks or build exclusions.
    // This prevents already-liked/passed profiles from resurrecting after refresh.
    try {
      const stored = getStoredSwipedIds();
      if (stored.size > 0 || locallySwipedProfileIds.current.size === 0) {
        locallySwipedProfileIds.current = stored;
      }
    } catch {
      // ignore storage errors 
    }

    const pruneExpiredPassedSwipes = () => {
      const now = Date.now();
      const thirtyDaysMs = PASS_EXPIRY_MS;
      let needsUpdate = false;

      for (const [id, data] of locallySwipedProfileIds.current.entries()) {
        if (data.action === 'pass' && (now - data.timestamp) > thirtyDaysMs) {
          locallySwipedProfileIds.current.delete(id);
          needsUpdate = true;
        }
      }

      if (needsUpdate) {
        persistSwipedIds();
      }
    };

    const scheduleStorageCleanup = () => {
      setTimeout(() => {
        try {
          const today = todayStr();
          const prefix = `driplove_profile_order_${currentUser.id}_`;
          const deckPrefix = `driplove_discover_deck_${currentUser.id}_`;

          // Remove old profile orders (not today's) and old cached decks (different preferences)
          const keys = Object.keys(localStorage);
          keys.forEach(key => {
            // Remove old profile orders
            if (key.startsWith(prefix) && !key.includes(`_${today}_`)) {
              localStorage.removeItem(key);
            }
            // Remove cached decks that don't match current cache key
            if (key.startsWith(deckPrefix) && key !== `driplove_discover_deck_${cacheKey}`) {
              localStorage.removeItem(key);
            }
          });
        } catch {
          // Ignore localStorage errors
        }
      }, 1000); // Defer cleanup to not block initialization
    };

    // Start loading immediately - always fetch fresh to exclude swiped profiles
    let isCancelled = false;

    const initializeProfiles = async () => {
      initializedUserRef.current = cacheKey;

      const hydrateLocalSwipedIds = () => {
        try {
          const stored = getStoredSwipedIds();
          if (stored.size > 0 || locallySwipedProfileIds.current.size === 0) {
            locallySwipedProfileIds.current = stored;
          }
        } catch {
          // ignore
        }
      };

      // Kick off reconciliation in background so startup is never blocked.
      const syncPromise = syncDbLikesToLocalStorage();

      pruneExpiredPassedSwipes();
      scheduleStorageCleanup();

      // Apply reconciliation result when it completes. The deck is only fetched again when the reconciliation
      // released someone the first load was still hiding; otherwise the load that just ran (or is running) already
      // used the server's own likes / matches / passes and a second identical fetch would return the same people -
      // it used to run on every launch, doubling the deck requests.
      void syncPromise
        .then((released) => {
          if (isCancelled) return;
          if (initializedUserRef.current !== cacheKey) return;
          if (!hasCompletedInitialFetchRef.current) return;
          pruneExpiredPassedSwipes();
          hydrateLocalSwipedIds();
          if (released) void fetchPotentialMatches({ background: true, cacheKey });
        })
        .catch(() => {
          // ignore sync completion failures
        });

      // Final safety net: hydrate again right before using cache.
      // (Helps during fast mount/unmount cycles or storage races.)
      hydrateLocalSwipedIds();

      const cachedDeck = readDeckCache(cacheKey);
      if (cachedDeck && cachedDeck.length > 0) {
        // ⭐ CRITICAL: Filter cached deck against locally swiped profiles to prevent repetition
        const now = Date.now();
        const thirtyDaysMs = PASS_EXPIRY_MS;
        const swipedToExclude = new Set<string>();
        
        for (const [id, data] of locallySwipedProfileIds.current.entries()) {
          // Always exclude liked profiles, exclude passed profiles if less than 30 days old
          if (data.action === 'like' || (now - data.timestamp) < thirtyDaysMs) {
            swipedToExclude.add(id);
          }
        }
        
        const keyForStorage = buildDeckCacheKey(cacheKey);
        
        // Calculate max distance, capped at the shared per-tier limit
        const userMaxDistanceForCache = currentUser.max_distance || currentUser.distance_preference || 500;
        const freeUserMaxDistance = premiumActive
          ? Math.min(userMaxDistanceForCache, PREMIUM_USER_MAX_DISTANCE_KM)
          : Math.min(userMaxDistanceForCache, FREE_USER_MAX_DISTANCE_KM);
        const userLat = currentUser.latitude;
        const userLon = currentUser.longitude;
        
        const filteredCachedDeck = cachedDeck.filter(item => {
          if (isAd(item)) return true; // Keep ads
          if (swipedToExclude.has(item.id)) return false;
          // Free users: never show other countries AND enforce distance limit
          if (!premiumActive) {
            if (!baseCountryCodeForKey) return false;
            // First check country
            if (!isLocalCountryForFreeUser(item, baseCountryCodeForKey)) return false;
            // Then check distance (if coordinates available)
            if (userLat && userLon && item.latitude && item.longitude) {
              const dist = calculateDistance(userLat, userLon, item.latitude, item.longitude);
              if (dist > freeUserMaxDistance) return false;
            }
            return true;
          }
          return true;
        });

        // If cache contains disallowed entries, delete it so refresh can't resurrect them.
        const hadProfilesRemoved = filteredCachedDeck.length !== cachedDeck.length;
        if (hadProfilesRemoved) {
          try { localStorage.removeItem(keyForStorage); } catch { /* ignore */ }
          try { sessionStorage.removeItem(keyForStorage); } catch { /* ignore */ }
          deckMemoryCacheRef.current.delete(keyForStorage);
        }
        
        if (filteredCachedDeck.length > 0) {
          // ⭐ INSTANT LOAD: Use filtered cached deck for immediate display.
          // Codebase-wide invariant: currentIndex is always 0 - "resuming"
          // means trimming the array so the resumed profile IS index 0, not
          // pointing an index into an untrimmed array. Every background
          // refresh after this (see fetchPotentialMatches below) unconditionally
          // resets currentIndex to 0 once it merges in fresh data, so leaving
          // this at a non-zero position (as a previous version of this fix
          // did) meant that very next background refresh silently swapped
          // the visible card out from under the user - "0" then pointed at
          // a completely different profile in the newly-merged array.
          const resumeIndex = resolveResumeIndex(filteredCachedDeck, currentUser.id);
          const resumedDeck = resumeIndex > 0 ? filteredCachedDeck.slice(resumeIndex) : filteredCachedDeck;
          setPotentialMatches(resumedDeck);
          setCurrentIndex(0);
          setImageIndex(0);
          setIsLoading(false);
          setHasCompletedInitialFetch(true);

          // The deck itself is cached, but `userImages` never is - it starts
          // empty on every fresh mount (cold app restart, most reliably).
          // The background refresh below fetches its OWN random top-4
          // profiles' images, which essentially never happens to include
          // the resumed card, so waiting on it left the resumed photo blank
          // for however long that whole re-fetch pipeline took (~5s), then
          // often landing outside its top-2 anyway and getting capped at a
          // single image instead of the full set.
          //
          // First, paint instantly with zero network wait from the small
          // last-seen-cards cache (written by the effect near userImagesRef)
          // if it has these exact profiles - then still fetch live in the
          // background afterward so a since-changed photo set self-corrects.
          const lastCardImages = readLastCardImagesCache(currentUser.id);
          if (lastCardImages) {
            const instant: { [key: string]: string[] } = {};
            for (const p of resumedDeck.slice(0, 2)) {
              if (!isAd(p) && lastCardImages[p.id]?.length) instant[p.id] = lastCardImages[p.id];
            }
            if (Object.keys(instant).length > 0) {
              setUserImages(prev => ({ ...instant, ...prev }));
            }
          }

          const resumedProfile = resumedDeck[0];
          const upNextProfile = resumedDeck[1];
          if (resumedProfile && !isAd(resumedProfile) && !userImagesRef.current[resumedProfile.id]?.length) {
            loadAllImagesForProfile(resumedProfile.id).then(imgs => {
              if (imgs && imgs.length > 0) {
                setUserImages(prev => ({ ...prev, [resumedProfile.id]: imgs }));
                preloadImages(imgs.slice(0, 3), 'high');
                if (imgs.length > 3) preloadImages(imgs.slice(3), 'low');
              }
            });
          }
          if (upNextProfile && !isAd(upNextProfile) && !userImagesRef.current[upNextProfile.id]?.length) {
            loadAllImagesForProfile(upNextProfile.id).then(imgs => {
              if (imgs && imgs.length > 0) {
                setUserImages(prev => ({ ...prev, [upNextProfile.id]: imgs }));
                preloadImages(imgs.slice(0, 2), 'medium');
              }
            });
          }

          // Refresh silently in background to apply new swipes / new users
          void fetchPotentialMatches({ background: true, cacheKey });
          return;
        }
        // If filtered cache is empty, fall through to fresh fetch
      }

      // Cold start - fetch fresh profiles
      await fetchPotentialMatches({ background: false, cacheKey });
    };

    // Start immediately without setTimeout
    initializeProfiles();
    fetchReverseUsage();

    return () => {
      isCancelled = true;
    };
  }, [
    currentUser?.id,
    currentUser?.country,
    currentUser?.country_code,
    currentUser?.distance_preference,
    currentUser?.gender,
    currentUser?.latitude,
    currentUser?.longitude,
    currentUser?.max_age,
    currentUser?.max_distance,
    currentUser?.min_age,
    currentUser?.preference,
    currentUser?.unlocked_countries,
    premiumActive,
    buildDeckCacheKey,
    fetchPotentialMatches,
    fetchReverseUsage,
    persistSwipedIds,
    getStoredSwipedIds,
    readDeckCache,
    loadAllImagesForProfile,
    preloadImages,
    readLastCardImagesCache,
  ]);

  // Switching the top bar's category swaps to that category's own deck.
  // Each category's deck (cards, index, and whether it's still loading/
  // empty) is snapshotted here the moment you leave it, so switching back
  // restores it instantly from memory instead of clearing to empty and
  // re-fetching - that re-fetch was the actual cause of the "no profiles"
  // flash reported when switching back to an already-loaded tab: clearing
  // potentialMatches to [] made the empty-state screen below render for the
  // ~1s round trip before the fresh fetch landed, even though the exact same
  // deck was sitting right there a moment earlier. A category never visited
  // yet this session still falls through to a real fetch, same as before.
  const categoryDeckSnapshotsRef = useRef<Partial<Record<DiscoverCategory, {
    matches: MatchOrAd[];
    index: number;
    hasCompletedInitialFetch: boolean;
    noMoreProfiles: boolean;
    emptyStateMode: 'exhausted' | 'transient-error';
  }>>>({});
  // Saved match-tab decks (Sign Match, My Energy), so a refresh brings back the same cards. Kept 12 hours, and
  // only while nothing that decides who belongs in the tab has changed (signature below).
  const MATCH_DECK_TTL_MS = 12 * 60 * 60 * 1000;
  const matchDeckKey = (category: DiscoverCategory) => `driplove_match_deck_${category}_${currentUser?.id ?? 'anon'}`;
  const matchDeckSig = (category: DiscoverCategory): string => {
    const u = (currentUser ?? {}) as Record<string, unknown>;
    const who = category === 'signMatch'
      ? String(primarySign(currentUser?.adinkra_symbols) ?? '')
      : `${u.relationship_intent}/${u.introvert_extrovert}/${u.spontaneous_planner}/${u.messy_organized}`;
    return [category, who, [...allowedGenders].sort().join(','), u.max_distance, u.distance_preference, u.country_code,
      premiumActive ? 'p' : 'f', ((u.unlocked_countries as string[] | null) ?? []).join(','), todayStr()].join('|');
  };
  const readMatchDeck = (category: DiscoverCategory): MatchOrAd[] | null => {
    try {
      const raw = localStorage.getItem(matchDeckKey(category));
      if (!raw) return null;
      const parsed = JSON.parse(raw) as { ts: number; sig: string; deck: MatchOrAd[] };
      if (!parsed?.ts || Date.now() - parsed.ts > MATCH_DECK_TTL_MS || parsed.sig !== matchDeckSig(category) || !Array.isArray(parsed.deck)) return null;
      const now = Date.now();
      const deck = parsed.deck.filter((item) => {
        if (isAd(item)) return true;
        const swiped = locallySwipedProfileIds.current.get(item.id);
        if (!swiped) return true;
        return swiped.action !== 'like' && now - swiped.timestamp >= PASS_EXPIRY_MS;
      });
      return deck.some((m) => !isAd(m)) ? deck : null;
    } catch {
      return null;
    }
  };
  // Save the open match tab's deck shortly after it changes (a swipe, a refill).
  useEffect(() => {
    if (!poolCategory(discoverCategory) || !hasCompletedInitialFetch || !currentUser?.id) return;
    const deck = potentialMatches.slice(0, 40);
    const category = discoverCategory;
    const id = window.setTimeout(() => {
      try {
        if (deck.some((m) => !isAd(m))) {
          localStorage.setItem(matchDeckKey(category), JSON.stringify({ ts: Date.now(), sig: matchDeckSig(category), deck }));
        } else {
          localStorage.removeItem(matchDeckKey(category));
        }
      } catch {
        /* storage full or blocked: the tab just loads fresh next time */
      }
    }, 400);
    return () => window.clearTimeout(id);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [potentialMatches, discoverCategory, hasCompletedInitialFetch]);

  const previousCategoryRef = useRef<DiscoverCategory>(discoverCategory);
  const isFirstCategoryRenderRef = useRef(true);
  useEffect(() => {
    if (isFirstCategoryRenderRef.current) {
      isFirstCategoryRenderRef.current = false;
      previousCategoryRef.current = discoverCategory;
      return;
    }
    if (!currentUser?.id) return;

    // Snapshot the deck being left, exactly as it stands right now.
    categoryDeckSnapshotsRef.current[previousCategoryRef.current] = {
      matches: potentialMatchesRef.current,
      index: currentIndexRef.current,
      hasCompletedInitialFetch: hasCompletedInitialFetchRef.current,
      noMoreProfiles: noMoreProfilesRef.current,
      emptyStateMode: emptyStateModeRef.current,
    };
    previousCategoryRef.current = discoverCategory;

    const snapshot = categoryDeckSnapshotsRef.current[discoverCategory];
    if (snapshot) {
      // Already fetched this session - restore instantly, no flash.
      setPotentialMatches(snapshot.matches);
      setCurrentIndex(snapshot.index);
      setHasCompletedInitialFetch(snapshot.hasCompletedInitialFetch);
      setNoMoreProfiles(snapshot.noMoreProfiles);
      setEmptyStateMode(snapshot.emptyStateMode);

      // Self-heal a stale "no matches" Sign Match snapshot: compatibility
      // filtering narrows a random batch down hard, so an earlier visit
      // this session can easily have landed on an unlucky empty sample even
      // though compatible people exist - without this, that one bad sample
      // stayed cached as "exhausted" for the rest of the session no matter
      // how many times the tab was revisited. Runs silently in the
      // background (no loading flash) and only replaces the deck if it
      // actually finds real matches.
      if (poolCategory(discoverCategory) && snapshot.matches.length === 0) {
        void fetchPotentialMatches({ background: true });
      }
      return;
    }

    // A match tab opened for the first time since the app started: bring back the cards it showed before the
    // refresh (same people, same order, minus anyone swiped since), like For You does. New people only join
    // as the deck runs low (refill), so the tab doesn't reshuffle every time it opens.
    if (poolCategory(discoverCategory)) {
      const saved = readMatchDeck(discoverCategory);
      if (saved && saved.length > 0) {
        setPotentialMatches(saved);
        setCurrentIndex(0);
        setImageIndex(0);
        setNoMoreProfiles(false);
        setEmptyStateMode('exhausted');
        setHasCompletedInitialFetch(true);
        setIsLoading(false);
        const people = saved.filter((m): m is PotentialMatch => !isAd(m));
        for (const p of people.slice(0, 2)) {
          if (userImagesRef.current[p.id]?.length) continue;
          void loadAllImagesForProfile(p.id).then((imgs) => {
            if (imgs && imgs.length > 0) setUserImages((prev) => ({ ...prev, [p.id]: imgs }));
          });
        }
        preloadProfileImages(people, 2);
        void ensureCategoryPool(discoverCategory, allowedGenders); // ready for the next refill
        return;
      }
    }

    // First time visiting this category this session - genuinely nothing to
    // restore, so this (and only this) case still clears and fetches fresh.
    // isLoading must go back to true here too: with hasCompletedInitialFetch
    // and potentialMatches both cleared but isLoading left at its old
    // (false) value, NONE of the three loading/empty-state guards below
    // matched, so the component fell through to the main deck render with
    // an empty array - currentMatch came out undefined and reading any
    // property off it (first_name, date_of_birth, ...) threw, which is
    // exactly the crash hit switching to a category for the first time
    // (Sign Match, almost always a first visit).
    setPotentialMatches([]);
    setCurrentIndex(0);
    setNoMoreProfiles(false);
    setEmptyStateMode('exhausted');
    setHasCompletedInitialFetch(false);
    setIsLoading(true);
    void fetchPotentialMatches({ background: false });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [discoverCategory]);


  // Cleanup on unmount (minimal now that continuous loader is removed)
  useEffect(() => {
    return () => {
      // Cleanup any remaining global references
      try {
        if (typeof window !== 'undefined') {
          const win = window as WindowWithIntervals;
          if (win.continuousLoadingInterval) {
            clearInterval(win.continuousLoadingInterval);
            win.continuousLoadingInterval = null;
          }
        }
      } catch (e) {
        // ignore cleanup errors
      }
    };
  }, []);

  useEffect(() => {
    setImageIndex(0);
  }, [currentIndex, potentialMatches]);

  // Dynamic content height measurement
  useEffect(() => {
    const measureContentHeight = () => {
      if (contentRef.current && showMoreInfo) {
        // Wait a bit for content to render, then measure
        setTimeout(() => {
          if (contentRef.current) {
            const scrollHeight = contentRef.current.scrollHeight;
            const clientHeight = contentRef.current.clientHeight;
            
            // Calculate padding needed to make all content scrollable
            // If content is longer than container, add padding to ensure scroll access
            const paddingNeeded = scrollHeight > clientHeight 
              ? Math.max(60, scrollHeight - clientHeight + 40) // Extra padding for long content
              : 60; // Minimal padding for short content
            
            setContentHeight(paddingNeeded);
          }
        }, 100);
      } else {
        // Reset when collapsed
        setContentHeight(60);
      }
    };

    measureContentHeight();
    
    // Also measure when window resizes
    window.addEventListener('resize', measureContentHeight);
    return () => window.removeEventListener('resize', measureContentHeight);
  }, [showMoreInfo, currentIndex, potentialMatches]);

  // The "not yet" refusals speak the same way whether a swipe was refused at release (below) or reached handleLike /
  // executePassLogic through another door (the buttons, a stale gesture).
  const toastSwipeBalanceLoading = () => {
    toast({
      title: (
        <span className="inline-flex items-center gap-1.5">
          <Loader2 className="w-4 h-4 animate-spin" /> One Moment
        </span>
      ),
      description: 'Checking your swipe balance...',
      duration: 1500,
    });
  };
  const toastProfileCompletionRequired = () => {
    toast({
      title: t('discover.errors.profileCompletionRequired'),
      description: (
        <div className="flex items-center justify-between gap-3">
          <span className="flex-1">
            {t('discover.errors.profileCompletionMessage')}
          </span>
          {onNavigateToProfile && (
            <button
              type="button"
              className="shrink-0 underline font-semibold"
              onClick={onNavigateToProfile}
            >
              Profile
            </button>
          )}
        </div>
      ),
      variant: 'destructive'
    });
  };

  // A swipe that cannot count never leaves: the card springs back at once and the page says why, instead of the card
  // flying away and the refusal arriving a moment later (with the card coming back after a second). Same numbers and the
  // same order as handleLike / executePassLogic: not loaded yet, then (for a real profile) the profile-completion rule,
  // then the daily limit. An ad is skipped, not counted, so it is never refused for those two.
  type SwipeRefusal = 'loading' | 'completion' | 'limit';
  const swipeRefusal = (): SwipeRefusal | null => {
    const card = potentialMatches[currentIndex];
    if (!card) return null;
    if (!hasLoadedSwipeCountFromDb || todaySwipeCount === null || (!premiumResolved && !premiumActive)) return 'loading';
    if (isAd(card)) return null;
    const effective = todaySwipeCount + pendingSwipesRef.current;
    if (effectiveProfileCompletion < PROFILE_COMPLETION_REQUIRED_PERCENT && effective >= PROFILE_COMPLETION_GRACE_SWIPES) return 'completion';
    return effective >= (dailySwipeLimit) ? 'limit' : null;
  };

  // One gesture core for touch, mouse and keyboard (see discover/useCardSwipe). The card
  // movement, fly-off and spring-back are written straight to the DOM, so they never wait on
  // React; the coarse UI state below is pushed as a transition so this very large page
  // re-renders in small slices between frames instead of inside the touch event.
  const cardSwipe = useCardSwipe({
    cardRef: cardElRef,
    likeStampRef,
    passStampRef,
    isBlocked: () => isReportModalOpenRef.current,
    onUiChange: (patch) => startTransition(() => setSwipeUI(prev => ({ ...prev, ...patch }))),
    onExitStart: (dir) => startTransition(() => {
      setExitDirection(dir);
      setExitingCard(true);
    }),
    onExitEnd: () => {
      setExitingCard(false);
      setExitDirection(null);
    },
    onCommit: (dir) => {
      noteBoostSwipe(); // the card's Boost button shows after a few swipes (boostAttention.ts)
      noteCheckinSwipe(); // "Are you enjoying DripLove?" once, about 5 swipes in (rating/checkin.ts)
      if (dir === 'right') handleLike(); else handlePass();
    },
    // Keep the old card off-screen after the swipe and put the (reused) card element back only once the NEXT
    // profile has rendered (see the effect below). Before, it snapped back to centre showing the old profile for a
    // frame, then switched - a flicker on every swipe.
    holdAfterCommit: true,
    // Checked at the moment of release (see swipeRefusal): a refused swipe springs back and the page says why.
    canCommit: () => swipeRefusal() === null,
    onRefuse: () => {
      const why = swipeRefusal();
      if (why === 'limit') {
        haptic('warning'); // the card did not leave and the day is used up: say so with the hand, not only the screen
        setIsOutOfSwipes(true);
      } else if (why === 'completion') {
        toastProfileCompletionRequired(); // a destructive toast: it brings its own touch
      } else if (why === 'loading') {
        toastSwipeBalanceLoading(); // quiet: the balance is simply not here yet
      }
    },
  });
  const cardSwipeHandlers = cardSwipe.handlers;
  const settleSwipedCard = cardSwipe.settle;
  const currentCardId = potentialMatches[currentIndex]?.id;
  useLayoutEffect(() => {
    settleSwipedCard();
  }, [currentCardId, settleSwipedCard]);

  // A hello was just sent to someone: take them out of the deck right away (they come back if no one answers in 24h).
  useEffect(() => {
    const onSent = (e: Event) => {
      const id = (e as CustomEvent<{ id?: string }>).detail?.id;
      if (!id) return;
      setPotentialMatches((prev) => (prev.some((m) => !isAd(m) && m.id === id) ? prev.filter((m) => isAd(m) || m.id !== id) : prev));
    };
    window.addEventListener('dl:icebreaker-sent', onSent);
    return () => window.removeEventListener('dl:icebreaker-sent', onSent);
  }, []);

  // BOOST: people who are boosted right now go to the front of MY queue - even when my deck is already loaded.
  // Every ~75s while Discover is open (and on resume) ask the server who is boosted for me (up to 20), load the ones
  // not in my deck yet through the same profile + photo path as the other deck sources, and lay them all out with
  // layoutBoostedDeck (src/utils/boost.ts): +1 / +3 / +5 after the current card alternate with normal cards, the rest
  // every 3rd card after that, and who gets the front rotates fairly on every poll. The current card never changes,
  // nobody is duplicated, nobody I swiped / am waiting on / blocked comes back. When a boost ends (its end time passes
  // - a local timer - or the server stops listing them) the person goes back to their normal spot, or leaves the deck
  // if they were only in it because of the boost. Nothing happens until the backend has the RPC.
  const boostInjectDepsRef = useRef({ currentUser, premiumActive, allowedGenders, loadAllImagesForProfile, preloadImages, isArchivedFallback });
  boostInjectDepsRef.current = { currentUser, premiumActive, allowedGenders, loadAllImagesForProfile, preloadImages, isArchivedFallback };
  const cardSwipeRef = useRef(cardSwipe);
  cardSwipeRef.current = cardSwipe;
  // Per Discover category: each category keeps its own deck (restored from a snapshot when switching back).
  const boostLayoutRef = useRef<Record<string, BoostDeckState<MatchOrAd>>>({});
  const boostEntriesRef = useRef<BoostedEntry[]>([]);
  // Boosted people not in my deck: their deck-ready card (null = doesn't fit my filters), refreshed every 10 min.
  const boostProfileCacheRef = useRef(new Map<string, { match: PotentialMatch | null; at: number }>());
  const boostApplyMemoRef = useRef<{ token: object; prev: MatchOrAd[]; deck: MatchOrAd[] } | null>(null);
  const boostOwnerRef = useRef<string | null>(null);
  useEffect(() => {
    if (!isActiveTab || !hasCompletedInitialFetch || !currentUser?.id) return undefined;
    if (boostOwnerRef.current !== currentUser.id) {
      boostOwnerRef.current = currentUser.id;
      boostLayoutRef.current = {};
      boostEntriesRef.current = [];
      boostProfileCacheRef.current = new Map();
    }
    let cancelled = false;
    let running = false;
    let retry: ReturnType<typeof setTimeout> | null = null;
    let expiry: ReturnType<typeof setTimeout> | null = null;
    const PROFILE_CACHE_MS = 10 * 60_000;

    const excludedNow = (): Set<string> => {
      const me = boostInjectDepsRef.current.currentUser;
      const nowTs = Date.now();
      const excluded = new Set<string>([...(me?.id ? [me.id] : []), ...getPendingTargetIds()]);
      for (const [id, data] of locallySwipedProfileIds.current.entries()) {
        if (data.action === 'like' || nowTs - data.timestamp < PASS_EXPIRY_MS) excluded.add(id);
      }
      return excluded;
    };
    const profileFor = (id: string): MatchOrAd | undefined => {
      // Boost places people in For You. The match tabs keep their own closest-first order (a boosted person
      // up front in every tab would also break "the first three are different on each tab").
      if (poolCategory(discoverCategoryRef.current)) return undefined;
      return boostProfileCacheRef.current.get(id)?.match ?? undefined;
    };
    const layoutOpts = (rotate: boolean) => ({ excludedIds: excludedNow(), isAd, now: Date.now(), rotate });
    const layoutState = () => boostLayoutRef.current[discoverCategoryRef.current] ?? emptyBoostDeckState<MatchOrAd>();

    // A boost ending is handled on time, not at the next poll.
    const scheduleExpiry = () => {
      if (expiry) clearTimeout(expiry);
      expiry = null;
      const nowTs = Date.now();
      const ends = boostEntriesRef.current.map((e) => e.endsAt).filter((t): t is number => t !== null && t > nowTs);
      if (!ends.length) return;
      const wait = Math.min(Math.min(...ends) - nowTs + 300, 30 * 60_000);
      expiry = setTimeout(() => {
        expiry = null;
        boostEntriesRef.current = boostEntriesRef.current.filter((e) => e.endsAt === null || e.endsAt > Date.now());
        apply(false, 0);
      }, Math.max(250, wait));
    };

    // Never change the deck while a card is being dragged or flying out: try again in a moment.
    const apply = (rotate: boolean, attempt: number) => {
      if (cancelled) return;
      // Server deck: Boost cards sit in the deck's own Boost slots - nothing is laid out here.
      if (serverDeckRef.current) return;
      const busy = (typeof document !== 'undefined' && document.documentElement.hasAttribute('data-dl-swiping')) || cardSwipeRef.current?.isExiting();
      if (busy && attempt < 10) {
        if (retry) clearTimeout(retry);
        retry = setTimeout(() => apply(rotate, attempt + 1), 400);
        return;
      }
      // Match tabs: no Boost placement (see profileFor) - they keep their closest-first order.
      const entries = poolCategory(discoverCategoryRef.current) ? [] : boostEntriesRef.current;
      const opts = layoutOpts(rotate);
      const token = {};
      const category = discoverCategoryRef.current;
      setPotentialMatches((prev) => {
        // A state updater may run twice: the second run returns the first one's answer.
        const memo = boostApplyMemoRef.current;
        if (memo && memo.token === token && memo.prev === prev) return memo.deck;
        const r = layoutBoostedDeck(prev, currentIndexRef.current, entries, profileFor, boostLayoutRef.current[category] ?? emptyBoostDeckState<MatchOrAd>(), opts);
        boostLayoutRef.current[category] = r.state;
        boostApplyMemoRef.current = { token, prev, deck: r.deck };
        if (r.deck !== prev) {
          swipeDebug('boost: layout', { rotate, fronted: r.fronted, placed: r.placed, restored: r.restored, removed: r.removed, deckLen: r.deck.length, head: r.deck.slice(0, 12).map((m) => (isAd(m) ? 'ad' : m.id)), before: prev.slice(0, 12).map((m) => (isAd(m) ? 'ad' : m.id)) });
        }
        return r.deck;
      });
      scheduleExpiry();
    };

    const run = async () => {
      if (cancelled || running) return;
      if (serverDeckRef.current) return;
      if (typeof document !== 'undefined' && document.hidden) return;
      const deps = boostInjectDepsRef.current;
      const me = deps.currentUser;
      // Also for a deck running on the archived fallback: a thin pool is exactly where a live boosted person helps most.
      if (!me?.id) return;
      running = true;
      try {
        const res = await fetchBoostedProfilesForMe(BOOSTED_FOR_ME_MAX);
        if (cancelled) return;
        const nowTs = Date.now();
        if (!res) {
          // The call failed: keep who we knew about (their own end times still apply), no new round.
          boostEntriesRef.current = boostEntriesRef.current.filter((e) => e.endsAt === null || e.endsAt > nowTs);
          apply(false, 0);
          return;
        }
        const fresh: BoostedEntry[] = uniqUuids(res.rows.map((r) => r.profileId)).map((id) => ({
          id,
          endsAt: res.rows.find((r) => r.profileId === id)?.endsAt ?? null,
        }));
        // A full page may leave boosted people out: keep the ones we knew until their own end time.
        const freshIds = new Set(fresh.map((e) => e.id));
        const carried = res.complete ? [] : boostEntriesRef.current.filter((e) => !freshIds.has(e.id) && (e.endsAt === null || e.endsAt > nowTs));
        const live = [...fresh, ...carried];
        if (live.length === 0 && Object.keys(layoutState().placements).length === 0) {
          boostEntriesRef.current = [];
          return;
        }

        // Load the boosted people who are not in my deck yet (and not known from an earlier poll).
        const excluded = excludedNow();
        const inDeck = new Set<string>();
        potentialMatchesRef.current.forEach((m) => {
          if (!isAd(m)) inDeck.add(m.id);
        });
        const cache = boostProfileCacheRef.current;
        const toFetch = live
          .map((e) => e.id)
          .filter((id) => !excluded.has(id) && !inDeck.has(id))
          .filter((id) => {
            const c = cache.get(id);
            return !c || nowTs - c.at > PROFILE_CACHE_MS;
          })
          .slice(0, BOOSTED_FOR_ME_MAX);

        // Same country / distance / preference rules as every other candidate source in this file.
        const baseCountryCode = getTrustedBaseCountryCode(me.country_code, me.country);
        const allowedCountryCodes = Array.from(new Set([
          ...(baseCountryCode ? [baseCountryCode] : []),
          ...(deps.premiumActive ? normalizeCountryCodeList(me.unlocked_countries, baseCountryCode) : []),
        ])).filter(Boolean);
        const newlyLoaded: PotentialMatch[] = [];
        if (toFetch.length > 0 && allowedCountryCodes.length > 0) {
          const maxDistanceRaw = Number(me.max_distance ?? me.distance_preference ?? DEFAULT_MAX_DISTANCE_KM);
          const maxDistance = Math.min(
            Number.isFinite(maxDistanceRaw) && maxDistanceRaw > 0 ? maxDistanceRaw : DEFAULT_MAX_DISTANCE_KM,
            deps.premiumActive ? PREMIUM_USER_MAX_DISTANCE_KM : FREE_USER_MAX_DISTANCE_KM
          );
          const minAge = Number(me.min_age ?? DEFAULT_MIN_AGE);
          const maxAge = Number(me.max_age ?? DEFAULT_MAX_AGE);

          const { data: freshRows } = await Promise.race([
            supabase
              .from('profiles')
              .select('id, first_name, last_name, bio, city, country, country_code, occupation, education_level, date_of_birth, interests, favorites, gender, preference, max_distance, distance_preference, latitude, longitude, fun_fact, perfect_first_date, last_googled, relationship_intent, smoking, drinking, exercise_level, sleeping_schedule, introvert_extrovert, spontaneous_planner, messy_organized, adinkra_symbols, created_at, last_login_at, is_verified, height_cm, languages, family_plans, communication_style, love_style, pets, social_media')
              .in('id', toFetch)
              .in('country_code', allowedCountryCodes)
              .eq('account_status', 'active')
              .eq('is_admin', false)
              .eq('is_archived', false),
            new Promise<{ data: null }>((_, reject) => setTimeout(() => reject(new Error('boost fetch timeout')), 6000)),
          ]);
          if (cancelled) return;

          const fits = (p: ProfileRow) => {
            const cc = normalizeCountryCode(p.country_code || '');
            if (!cc || !allowedCountryCodes.includes(cc)) return false;
            if (p.gender && deps.allowedGenders.length > 0 && !deps.allowedGenders.includes(String(p.gender))) return false;
            if (!matchesReciprocalPreference(me.gender, p.preference)) return false;
            if (p.date_of_birth) {
              const age = calculateAge(p.date_of_birth);
              if (Number.isFinite(age) && (age < minAge || age > maxAge)) return false;
            }
            const isHome = !baseCountryCode || cc === baseCountryCode;
            if (isHome && me.latitude && me.longitude && p.latitude && p.longitude) {
              if (calculateDistance(me.latitude, me.longitude, p.latitude, p.longitude) > maxDistance) return false;
            }
            return true;
          };
          const byId = new Map((Array.isArray(freshRows) ? (freshRows as unknown as ProfileRow[]) : []).map((p) => [p.id, p]));
          for (const id of toFetch) {
            const p = byId.get(id);
            if (!p || !fits(p)) {
              cache.set(id, { match: null, at: nowTs });
              swipeDebug('boost: does not fit my filters', { id, found: !!p });
              continue;
            }
            const dist = me.latitude && me.longitude && p.latitude && p.longitude
              ? calculateDistance(me.latitude, me.longitude, p.latitude, p.longitude)
              : undefined;
            const match = toPotentialMatch(p, { images: [], distance: dist });
            cache.set(id, { match, at: nowTs });
            newlyLoaded.push(match);
          }
        }
        // Only people I can actually show: already in my deck, or loaded and fitting my filters.
        boostEntriesRef.current = live.filter((e) => inDeck.has(e.id) || !!cache.get(e.id)?.match);
        if (poolCategory(discoverCategoryRef.current)) {
          boostEntriesRef.current = boostEntriesRef.current.filter((e) => { const m = cache.get(e.id)?.match; return !m || fitsCategory(m); });
        }

        // Photos first for whoever will be up front, so the card is ready (and decoded) by the time it comes up.
        const preview = layoutBoostedDeck(potentialMatchesRef.current, currentIndexRef.current, boostEntriesRef.current, profileFor, layoutState(), layoutOpts(true));
        const soon = preview.deck
          .slice(currentIndexRef.current, currentIndexRef.current + 7)
          .filter((m) => !isAd(m) && boostEntriesRef.current.some((e) => e.id === m.id) && !(userImagesRef.current[m.id]?.length));
        if (soon.length > 0) {
          const withImages = await Promise.all(soon.map(async (m) => ({ id: m.id, imgs: await deps.loadAllImagesForProfile(m.id).catch(() => [] as string[]) })));
          if (cancelled) return;
          const imageUpdates: { [key: string]: string[] } = {};
          withImages.forEach(({ id, imgs }) => {
            if (imgs.length > 0 && !(userImagesRef.current[id]?.length)) imageUpdates[id] = imgs;
          });
          if (Object.keys(imageUpdates).length > 0) setUserImages((prev) => ({ ...prev, ...imageUpdates }));
          const firstPhotos = withImages.map(({ imgs }) => imgs[0]).filter(Boolean);
          if (firstPhotos.length > 0) deps.preloadImages(firstPhotos, 'high');
        }
        if (newlyLoaded.length > 0) swipeDebug('boost: loaded', { ids: newlyLoaded.map((m) => m.id) });
        apply(true, 0);
      } catch {
        // A bonus on top of a valid deck - never worth an error.
      } finally {
        running = false;
      }
    };

    const first = setTimeout(() => void run(), 4000);
    const interval = setInterval(() => void run(), 75_000);
    const onVisible = () => {
      if (!document.hidden) void run();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      cancelled = true;
      clearTimeout(first);
      clearInterval(interval);
      if (retry) clearTimeout(retry);
      if (expiry) clearTimeout(expiry);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [isActiveTab, hasCompletedInitialFetch, currentUser?.id, discoverCategory]);

  // Keyboard parity for desktop / switch-control users: Left = pass, Right = like, with the
  // exact same fly-away as a gesture. Never fires while typing or while any dialog is open.
  useEffect(() => {
    if (!isActiveTab) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest?.('input, textarea, select, [contenteditable="true"]')) return;
      if (document.querySelector('[role="dialog"], [role="alertdialog"]')) return;
      if (!potentialMatches[currentIndex]) return;
      e.preventDefault();
      cardSwipe.commitSwipe(e.key === 'ArrowRight' ? 'right' : 'left');
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isActiveTab, potentialMatches, currentIndex, cardSwipe]);

  // Android hardware back closes the TOP overlay instead of leaving the app. Each of these
  // registers only while open (escape handled by the dialogs themselves).
  useBackClose(showFiltersModal, () => setShowFiltersModal(false), { escape: false });
  useBackClose(isOutOfSwipes, () => setIsOutOfSwipes(false), { escape: false });
  useBackClose(showMoreInfo, () => setShowMoreInfo(false), { escape: false });
  // The tab stays mounted (display:none) when another tab is open: close the details so coming back shows the card, not
  // a half-open panel, and so the back gesture above no longer belongs to a screen nobody can see.
  useEffect(() => {
    if (!isActiveTab) setShowMoreInfo(false);
  }, [isActiveTab]);

  // Opening a card's full info counts as viewing that profile (the other person may get an anonymous
  // "someone viewed your profile" push - the server decides; see utils/profileViews).
  const infoProfileId = (() => {
    const m = potentialMatches[currentIndex];
    return showMoreInfo && m && !isAd(m) ? m.id : null;
  })();
  useEffect(() => {
    if (infoProfileId) recordProfileView(infoProfileId, 'dripcheck');
  }, [infoProfileId]);


  const handleImageAreaClick = () => {
    // Prevent swipe action if dragging occurred
    if (cardSwipe.didDrag()) return;

    // This function is mainly a compatibility shim - slide navigation lives inside MatchCard
  };

  // Function to load more matches when running low - optimized for 5 at a time
  const loadMoreMatches = useCallback(async (hasRemainingCards: boolean = false) => {
    if (!currentUser?.id || isLoadingMore || loadMoreInFlightRef.current) return;

    try {
      loadMoreInFlightRef.current = true;
      setIsLoadingMore(true);

      // ✅ Refill should use the *same* eligibility rules as the initial fetch.
      // We call the shared fetch routine, then append only *new* profiles (deduped).
      const deckIds = potentialMatches
        .filter((p): p is PotentialMatch => !isAd(p))
        .map((p) => p.id);
      await ensureCategoryPool(discoverCategoryRef.current, allowedGenders);
      const result = await fetchPotentialMatchesData(currentUser.id, allowedGenders, { isRefill: true, excludeIds: deckIds });
      if (!result) {
        refillEmptyStreakRef.current += 1;
        if (!hasRemainingCards) {
          setNoMoreProfiles(true);
          setEmptyStateMode('transient-error');
        }
        return;
      }

      const { images, distances } = result;
      // A whole server deck (50 cards, already in its final order): all of it joins the queue, nothing is re-ranked,
      // and an empty answer is the honest end (the server already looked at everyone it may show).
      const fromServerDeck = isServerDeckResult(result);
      // Same sign-compatibility narrowing fetchPotentialMatches applies to
      // the initial/foreground fetch (see narrowForCategory) -
      // without this, a background refill while swiping through Sign Match
      // would silently mix incompatible profiles back into the deck.
      const matches = narrowForCategory(result.matches);

      // BUG FIX: this is called proactively while the user still has real
      // cards on screen (both the "≤25/14 remaining" effect below and the
      // per-swipe "≤5 remaining" trigger call this as a background prefetch,
      // not a last resort). fetchPotentialMatchesData can itself flip
      // noMoreProfiles(true) internally when ITS query comes back empty -
      // but an empty background-prefetch attempt does NOT mean the deck is
      // exhausted, since there are still cards left to swipe through. Setting
      // that flag here used to permanently block every future refill attempt
      // (both triggers below early-return on `noMoreProfiles`), so a single
      // failed background fetch would silently stop all further background
      // loading for the rest of the session - the user would coast through
      // their remaining cards with zero retries, then hit a hard "no more
      // profiles" wall the moment the deck actually reached 0, undoing the
      // whole point of prefetching early. Now: while real cards remain, a
      // failed attempt just no-ops (the cooldown lets the next trigger try
      // again) instead of latching the app into a false exhausted state.
      if (hasRemainingCards) {
        setNoMoreProfiles(false);
      }

      // CRITICAL FIX: Don't set noMoreProfiles if we got results but they're duplicates
      // This happens when the query returns profiles we already have
      // Instead, only set noMoreProfiles if the DB returned 0 profiles at all
      // (an empty result falls through to the wide retry below first).

      const existingProfileIds = new Set(
        potentialMatches
          .filter((p): p is PotentialMatch => !isAd(p))
          .map((p) => p.id)
      );

      const newProfiles = matches.filter((m) => !existingProfileIds.has(m.id));
      const refillChunkSize = fromServerDeck ? newProfiles.length : isAndroidPlatform() ? 20 : 25;
      let refillChunk = newProfiles.slice(0, refillChunkSize);

      if (fromServerDeck && refillChunk.length === 0) {
        refillEmptyStreakRef.current += 1;
        deckEndConfirmedAtRef.current = Date.now();
        setEmptyStateMode('exhausted');
        if (!hasRemainingCards) setNoMoreProfiles(true);
        return;
      }

      if (refillChunk.length === 0) {
        // Duplicate-heavy (or, for Sign Match, compatibility-filtered-to-zero)
        // result set: retry with fresh random batches instead of giving up
        // immediately. Sign Match gets a few extra attempts since a single
        // batch can easily land zero compatible people by chance even when
        // plenty exist overall - non-sign-match keeps the original single
        // retry, which was already enough for the plain duplicate case.
        // Every retry searches wide (the whole distance radius, not just the
        // nearest-500 window) and still leaves out the deck.
        const isSignMatch = discoverCategoryRef.current === 'signMatch';
        const maxRetries = isSignMatch && !activePool() ? 2 : 1;
        let retryAttempt = 0;
        while (retryAttempt < maxRetries && refillChunk.length === 0) {
          retryAttempt += 1;
          const retryResult = await fetchPotentialMatchesData(currentUser.id, allowedGenders, { isRefill: true, excludeIds: deckIds, wide: true }).catch(() => null);
          const retryMatches = retryResult ? narrowForCategory(retryResult.matches) : undefined;
          if (!retryMatches || retryMatches.length === 0) continue;

          const retryNewProfiles = retryMatches.filter((m) => !existingProfileIds.has(m.id));
          refillChunk = retryNewProfiles.slice(0, refillChunkSize);
        }

        if (refillChunk.length === 0) {
          refillEmptyStreakRef.current += 1;
          deckEndConfirmedAtRef.current = Date.now();
          setEmptyStateMode('exhausted');
          // Nobody new anywhere and nothing left to swipe: now it really is
          // the end (the empty-state recovery keeps checking in the background).
          if (!hasRemainingCards) setNoMoreProfiles(true);
          return;
        }
      }

      refillEmptyStreakRef.current = 0; // somebody new arrived: back to the fast cadence
      deckEndConfirmedAtRef.current = 0;
      setNoMoreProfiles(false);
      setEmptyStateMode('exhausted');
      if (premiumTrulyEmptyAfterRetry) setPremiumTrulyEmptyAfterRetry(false);

      // Merge images/distances for the incoming chunk (don't clobber current state)
      const refillIds = new Set(refillChunk.map((p) => p.id));
      const imageUpdates: Record<string, string[]> = {};
      for (const [id, urls] of Object.entries(images || {})) {
        if (refillIds.has(id) && Array.isArray(urls)) imageUpdates[id] = urls;
      }

      const distanceUpdates: Record<string, number> = {};
      for (const id of refillIds) {
        const d = (distances as Record<string, unknown> | undefined)?.[id];
        if (typeof d === 'number' && Number.isFinite(d)) distanceUpdates[id] = d;
      }

      if (Object.keys(imageUpdates).length > 0) {
        setUserImages((prev) => ({ ...prev, ...imageUpdates }));
      }
      if (Object.keys(distanceUpdates).length > 0) {
        setUserDistances((prev) => ({ ...prev, ...distanceUpdates }));
      }

      const refillWithAds = injectAds(refillChunk);
      setPotentialMatches((prev) => {
        const merged = mergeDecksWithoutProfileDupes(prev, refillWithAds, locallySwipedProfileIds.current);
        // Match tabs stay closest-first across refills: the card on screen and the next four (what the person
        // is about to see - and what a refresh brings back) stay put; everything after them is re-sorted
        // together with the newcomers.
        if (!activePool() || merged.length <= 6) return merged;
        return [...merged.slice(0, 5), ...rankByPool(merged.slice(5))];
      });

      // Keep the same preload/language behavior for refills (server deck: only the next 3 cards are ever warmed, by the
      // per-swipe effect - a new deck's later cards are not downloaded ahead of time)
      if (!fromServerDeck) preloadProfileImages(refillChunk, 0);
      batchFetchLanguages(refillChunk.map((p) => p.id).filter(Boolean));
    } catch {
      // While cards remain, the refill effect simply tries again; with an
      // empty deck, settle on the refreshable empty state instead of loading.
      refillEmptyStreakRef.current += 1;
      if (!hasRemainingCards) {
        setNoMoreProfiles(true);
        setEmptyStateMode('transient-error');
      }
    } finally {
      loadMoreInFlightRef.current = false;
      setIsLoadingMore(false);
    }
  }, [
    currentUser,
    allowedGenders,
    potentialMatches,
    isLoadingMore,
    preloadProfileImages,
    injectAds,
    batchFetchLanguages,
    premiumTrulyEmptyAfterRetry,
    fetchPotentialMatchesData,
    narrowForCategory,
  ]);

  const lastAutoRefillAttemptAtRef = useRef<number>(0);

  // ⭐ AUTO-REFILL ON SWIPE - Load more profiles as user swipes
  // Triggers when 25 REAL profiles remaining (excludes ads) - SINGLE SOURCE OF TRUTH for reloads
  useEffect(() => {
    // Count only real profiles (exclude ads) for accurate reload timing
    const remainingReal = potentialMatches
      .slice(currentIndex)
      .filter(m => !isAd(m))
      .length;

    // Refill earlier on Android to avoid swipe starvation. Server deck: the next 50 are built with 10 cards left.
    const REFILL_THRESHOLD = deckRefillThreshold(effectiveDeckMode, isAndroidPlatform());

    if (!hasCompletedInitialFetch) return;
    if (isLoadingMore) return;
    // Out of daily swipes: nothing to feed, so stop loading in the background. The effect re-runs (and
    // prefetching resumes) the moment the limit resets or the user upgrades.
    if (isOutOfSwipes) return;
    // When the empty state is shown, keep it stable until the user manually refreshes.
    if (potentialMatches.length === 0 || noMoreProfiles) return;
    if (remainingReal > REFILL_THRESHOLD) return;

    // Avoid tight loops when the deck is empty. Retry occasionally so new profiles
    // (or newly-indexed location matches) can appear without requiring a manual refresh.
    // Short gap between background refills: a refill that found nobody new
    // used to wait 30 seconds before trying again - long enough for a fast
    // swiper to empty the deck and land on "no more profiles".
    const now = Date.now();
    // 6s while refills keep finding people; doubles (12s, 24s, ... max 60s) after refills that find nobody new.
    const COOLDOWN_MS = refillCooldownMs(refillEmptyStreakRef.current);
    if (now - lastAutoRefillAttemptAtRef.current < COOLDOWN_MS) return;
    lastAutoRefillAttemptAtRef.current = now;

    // remainingReal is always > 0 here (the length===0 guard above already
    // returned) - this is always a background prefetch with real cards still
    // on screen, never the true last-resort case.
    loadMoreMatches(true);
  }, [potentialMatches, currentIndex, isLoadingMore, hasCompletedInitialFetch, noMoreProfiles, loadMoreMatches, isOutOfSwipes, effectiveDeckMode]);

  // ON-SCREEN VIEWS. A card counts as seen only while it is the top card of a screen that is in front of the person
  // (this tab, app in the foreground, not blocked by the out-of-swipes card) for at least one second - a card that was
  // only downloaded, preloaded or flicked past never counts. One timer for the whole page (inside the logger), no
  // per-card listeners, nothing here touches state or layout. Sent in batches; a failed send is dropped silently.
  useEffect(() => {
    cardViews.start();
    return () => cardViews.stop();
  }, []);
  useEffect(() => {
    cardViews.setTabVisible(isActiveTab && hasCompletedInitialFetch && !isOutOfSwipes);
  }, [isActiveTab, hasCompletedInitialFetch, isOutOfSwipes]);
  const topCard = potentialMatches[currentIndex];
  const topCardId = topCard && !isAd(topCard) ? topCard.id : null;
  useEffect(() => {
    if (!topCardId) {
      cardViews.setTop(null);
      return;
    }
    const top = potentialMatchesRef.current.find((m): m is PotentialMatch => !isAd(m) && m.id === topCardId);
    if (!top?.deckMeta && !LOG_OLD_DECK_VIEWS) {
      cardViews.setTop(null);
      return;
    }
    cardViews.setTop({
      shownId: topCardId,
      position: top?.deckMeta?.position ?? null,
      slot: top?.deckMeta?.slot ?? null,
      deckId: top?.deckMeta?.deckId ?? null,
    });
  }, [topCardId]);

  // An empty deck that isn't confirmed exhausted (noMoreProfiles false) shows
  // a short loading state, never "no more profiles" - so this makes sure a
  // refill always runs to settle it: either cards arrive, or loadMoreMatches
  // (called with no cards left) confirms the end by setting noMoreProfiles,
  // which also hands over to the empty-state recovery below. At most two
  // tries per empty spell (a refill already in flight is waited for, not
  // counted); after that the honest empty state shows with its refresh button.
  const emptyDeckRefillTriesRef = useRef(0);
  useEffect(() => {
    if (potentialMatches.length > 0) {
      emptyDeckRefillTriesRef.current = 0;
      return;
    }
    if (!hasCompletedInitialFetch || noMoreProfiles || isLoadingMore) return;
    if (isOutOfSwipes) return; // out of swipes: no point loading; resumes when the limit resets
    if (emptyDeckRefillTriesRef.current >= 2 || deckEndKnown(deckEndConfirmedAtRef.current, Date.now())) {
      setNoMoreProfiles(true);
      return;
    }
    emptyDeckRefillTriesRef.current += 1;
    lastAutoRefillAttemptAtRef.current = Date.now();
    void loadMoreMatches(false);
  }, [potentialMatches.length, hasCompletedInitialFetch, noMoreProfiles, isLoadingMore, loadMoreMatches, isOutOfSwipes]);

  // ⭐ SWIPE FATIGUE RESCUE (Mechanism B): Inject active profiles after long
  // no-match streaks. This prevents user fatigue and increases retention
  // (Tinder-style behavior). Trigger (8-swipe no-match streak, 3-minute
  // cooldown) and the 72h activity gate are unchanged - both were already
  // the right behavior. What's new: previously, if the in-memory deck
  // didn't happen to have at least 5 remaining profiles, this bailed out
  // entirely and did nothing, even if the viewer had plenty of eligible
  // (active, liked-me) candidates that just weren't loaded into the deck
  // yet. Now it expands the pool with a small, targeted DB fetch for those
  // specific missing likers when the in-memory eligible count is low.
  useEffect(() => {
    // Server deck: its dry-spell mode (extra "liked you" slots) replaces this rescue.
    if (skip.rescue) return;
    // Early exit conditions - these are lightweight checks
    if (noMatchStreak < FATIGUE_RESCUE_THRESHOLD) return;
    if (potentialMatches.length === 0) return;
    if (isArchivedFallback) return;

    const now = Date.now();
    if (now - lastRescueRef.current < RESCUE_COOLDOWN_MS) return;

    const remainingProfiles = potentialMatches
      .slice(currentIndex)
      .filter((p): p is PotentialMatch => !isAd(p));

    if (remainingProfiles.length === 0) return;

    const todaySeed = todayStr();
    const likedMeSet = new Set(usersWhoLikedMeIds);
    const SEVENTY_TWO_HOURS_MS = 72 * 60 * 60 * 1000;
    const isActiveWithin72h = (p: PotentialMatch): boolean => {
      if (!p.last_login_at) return false;
      const lastActiveMs = new Date(p.last_login_at).getTime();
      return Number.isFinite(lastActiveMs) && (Date.now() - lastActiveMs) <= SEVENTY_TWO_HOURS_MS;
    };
    const eligibleInMemoryLikers = remainingProfiles.filter((p) => likedMeSet.has(p.id) && isActiveWithin72h(p));

    const runRescue = async () => {
      let candidatePool = remainingProfiles;

      if (eligibleInMemoryLikers.length < 5 && likedMeSet.size > 0 && currentUser?.id) {
        const inMemoryIds = new Set(remainingProfiles.map((p) => p.id));
        const missingLikerIds = Array.from(likedMeSet).filter((id) => !inMemoryIds.has(id));

        // Same country rule as every other candidate source in this file:
        // premium = home + unlocked countries, free = home country only
        // (further distance-capped below). A liker outside that set must
        // never surface here just because they liked the viewer first -
        // country/plan restrictions apply regardless of which mechanism
        // found the candidate.
        const rescueBaseCountryCode = getTrustedBaseCountryCode(currentUser?.country_code, currentUser?.country);
        const rescueUnlockedCountries = premiumActive
          ? normalizeCountryCodeList(currentUser?.unlocked_countries, rescueBaseCountryCode)
          : [];
        const rescueAllowedCountryCodes = Array.from(new Set([
          ...(rescueBaseCountryCode ? [rescueBaseCountryCode] : []),
          ...rescueUnlockedCountries,
        ])).filter(Boolean);

        if (missingLikerIds.length > 0 && rescueAllowedCountryCodes.length > 0) {
          const nowTs = Date.now();
          const thirtyDaysMs = PASS_EXPIRY_MS;
          const locallyExcluded = new Set<string>();
          for (const [id, data] of locallySwipedProfileIds.current.entries()) {
            if (data.action === 'like' || (nowTs - data.timestamp) < thirtyDaysMs) locallyExcluded.add(id);
          }
          const fetchIds = missingLikerIds.filter((id) => !locallyExcluded.has(id)).slice(0, 50);

          if (fetchIds.length > 0) {
            try {
              // Bounded the same way as the other bonus-on-top-of-a-valid-
              // deck fetches in this file: this expansion should never be
              // able to hold up the rescue effect on a slow connection.
              const { data: freshRows } = await Promise.race([
                supabase
                  .from('profiles')
                  .select('id, first_name, last_name, bio, city, country, country_code, occupation, education_level, date_of_birth, interests, favorites, gender, preference, max_distance, distance_preference, latitude, longitude, fun_fact, perfect_first_date, last_googled, relationship_intent, smoking, drinking, exercise_level, sleeping_schedule, introvert_extrovert, spontaneous_planner, messy_organized, adinkra_symbols, created_at, last_login_at, is_verified, height_cm, languages, family_plans, communication_style, love_style, pets, social_media')
                  .in('id', fetchIds)
                  .in('country_code', rescueAllowedCountryCodes)
                  .eq('account_status', 'active')
                  .eq('is_admin', false)
                  .eq('is_archived', false),
                new Promise<{ data: null }>((_, reject) => setTimeout(() => reject(new Error('rescue expansion timeout')), 3000)),
              ]);

              const rescueUserLat = currentUser?.latitude;
              const rescueUserLon = currentUser?.longitude;
              const rescueMaxDistanceRaw = currentUser?.max_distance ?? currentUser?.distance_preference ?? DEFAULT_MAX_DISTANCE_KM;
              const rescueMaxDistance = Number(rescueMaxDistanceRaw);
              const safeRescueMaxDistance = Math.min(
                Number.isFinite(rescueMaxDistance) && rescueMaxDistance > 0 ? rescueMaxDistance : DEFAULT_MAX_DISTANCE_KM,
                premiumActive ? PREMIUM_USER_MAX_DISTANCE_KM : FREE_USER_MAX_DISTANCE_KM
              );
              const rescueBaseCountryCode = getTrustedBaseCountryCode(currentUser?.country_code, currentUser?.country);

              const freshProfiles = (Array.isArray(freshRows) ? (freshRows as unknown as ProfileRow[]) : [])
                .filter((p) => {
                  // Defense-in-depth: re-check country client-side too, same
                  // as the other fetches in this file.
                  const cc = normalizeCountryCode(p.country_code || '');
                  if (!cc || !rescueAllowedCountryCodes.includes(cc)) return false;
                  // Home country respects the distance setting for every
                  // tier; unlocked countries are distance-free.
                  const isRescueHomeCountry = !rescueBaseCountryCode || cc === rescueBaseCountryCode;
                  if (isRescueHomeCountry && rescueUserLat && rescueUserLon && p.latitude && p.longitude) {
                    const dist = calculateDistance(rescueUserLat, rescueUserLon, p.latitude, p.longitude);
                    if (dist > safeRescueMaxDistance) return false;
                  }
                  return true;
                })
                .filter((p) => matchesReciprocalPreference(currentUser?.gender, p.preference))
                .map((p) => toPotentialMatch(p, { images: [] }));

              candidatePool = [...remainingProfiles, ...freshProfiles];
            } catch {
              // DB expansion is a bonus, not a requirement - fall through and
              // rescue from whatever was already in memory.
            }
          }
        }
      }

      const rescueCandidates = getSwipeFatigueRescueCandidates(
        candidatePool,
        3, // Inject up to 3 rescue profiles
        `${currentUser?.id || 'anon'}_${todaySeed}_rescue`,
        likedMeSet
      );

      if (rescueCandidates.length === 0) return;

      const taggedRescueCandidates = rescueCandidates
        .filter((p) => fitsCategory(p as MatchOrAd))
        .map((p) => ({ ...p, likedYouMechanism: 'B' as const }));
      if (taggedRescueCandidates.length === 0) return;

      // Inject rescue profiles near the front of the queue (positions 2-5)
      setPotentialMatches(prev => {
        const currentProfiles = prev.slice(currentIndex);
        const rescueIds = new Set(taggedRescueCandidates.map(p => p.id));

        // Remove rescue profiles from their current positions
        const withoutRescue = currentProfiles.filter(p => !isAd(p) ? !rescueIds.has(p.id) : true);

        // Inject at positions 2, 4, 6 (skip first profile which is current)
        const injected = injectRescueProfiles(withoutRescue, taggedRescueCandidates, {
          maxPercent: 0.15,
          spacing: [2, 4],
          startPosition: 1,
          seed: `${currentUser?.id || 'anon'}_${todaySeed}_rescue_spacing`
        });

        return [...prev.slice(0, currentIndex), ...injected];
      });

      lastRescueRef.current = now;
      // Reset streak after rescue
      setNoMatchStreak(0);

      if (currentUser?.id) {
        // Position is approximate (index within the rescue batch, not the
        // exact post-spacing deck offset) - adequate for the aggregate
        // "did this mechanism correlate with matches" measurement this
        // exists for, not meant to be pixel-precise.
        rescueCandidates.forEach((p, idx) => {
          const lastActiveDays = p.last_login_at
            ? Math.floor((Date.now() - new Date(p.last_login_at).getTime()) / (24 * 60 * 60 * 1000))
            : null;
          trackLikedYouShown({
            viewerId: currentUser.id,
            likerId: p.id,
            mechanism: 'B',
            likerLastActiveDays: lastActiveDays,
            positionInDeck: idx,
          });
        });
      }
    };

    void runRescue();
  }, [noMatchStreak, potentialMatches, currentIndex, currentUser, usersWhoLikedMeIds, RESCUE_COOLDOWN_MS, isArchivedFallback, premiumActive, skip.rescue]);
  // Automatically preloads upcoming profiles based on current position
  useEffect(() => {
    if (!hasCompletedInitialFetch || potentialMatches.length === 0) return;

    // Filter out ads - only preload real profiles
    const realMatches = potentialMatches.filter(m => !isAd(m));
    
    // Preload images for upcoming profiles (pass full array and current position)
    if (realMatches.length > 0) {
      preloadProfileImages(realMatches as PotentialMatch[], currentIndex);
    }
  }, [potentialMatches, currentIndex, hasCompletedInitialFetch, preloadProfileImages]);

  // Every swipe (and coming back to this tab): the current card and the next
  // three cards' first photos are downloaded AND decoded first, so each card's
  // photo is on screen the moment the card is; then the rest of the current
  // and next card's photos, so tapping through them doesn't wait. Everything
  // goes through the browser's own cache - the exact URL the card renders -
  // and anything already loaded is skipped, so running on every update is
  // cheap. Photos further ahead stay at lower priority behind these.
  useEffect(() => {
    if (!isActiveTab) return;
    const firstPhotos: string[] = [];
    const morePhotos: string[] = [];
    for (let i = currentIndex; i <= currentIndex + 3 && i < potentialMatches.length; i++) {
      const match = potentialMatches[i];
      if (!match || isAd(match)) continue;
      const photos = userImages[match.id];
      if (!photos || photos.length === 0) continue;
      firstPhotos.push(photos[0]);
      if (i <= currentIndex + 1) morePhotos.push(...photos.slice(1));
    }
    if (firstPhotos.length > 0) preloadImages(firstPhotos, 'high');
    if (morePhotos.length > 0) preloadImages(morePhotos, 'medium');
  }, [isActiveTab, currentIndex, potentialMatches, userImages, preloadImages]);

  // (Coming back to this tab re-warms the current card through the per-swipe
  // effect above - it depends on isActiveTab. The blob re-warm that used to
  // live here went with the blob copies.)

  // Helper to persist swipe count to database using the proper RPC.
  // Returns the server's authoritative usage figures whenever we actually
  // get an answer back, so callers can reconcile the optimistic local
  // counter (bumpLocalSwipeCount) against ground truth instead of letting
  // it silently drift ahead of what's really persisted - this was the root
  // cause of users seeing "out of swipes" while their real usage was well
  // under the limit: the local counter goes up on every swipe attempt
  // unconditionally, but previously nothing ever corrected it back down
  // (or synced it to the true count) when a persist failed, lagged, or hit
  // a duplicate/no-op path - errors just got logged and swallowed.
  const persistSwipeCount = async (
    userId: string
  ): Promise<{ ok: boolean; serverUsage: number | null; limitReached: boolean }> => {
    const result = await persistSwipeCountInner(userId);
    maybeShowVerifyPrompt(userId);
    return result;
  };

  const persistSwipeCountInner = async (
    userId: string
  ): Promise<{ ok: boolean; serverUsage: number | null; limitReached: boolean }> => {
    try {
      // Use the update_user_usage RPC which correctly handles upsert + increment
      const { data, error } = await (supabase as unknown as {
        rpc: (fn: string, args?: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>;
      }).rpc('update_user_usage', {
        user_id_param: userId,
        usage_type: 'swipe',
        increment_by: 1,
      });

      if (error) {
        console.error('Failed to persist swipe count via RPC:', error);
        // Fallback: Direct SQL upsert with proper increment
        const today = new Date().toISOString().split('T')[0];

        // First check if record exists
        const { data: existing } = await supabase
          .from('user_usage')
          .select('swipes_used')
          .eq('user_id', userId)
          .eq('date', today)
          .maybeSingle();

        if (existing) {
          // Update existing record
          const newUsage = (existing.swipes_used || 0) + 1;
          const { error: updateError } = await supabase
            .from('user_usage')
            .update({ swipes_used: newUsage })
            .eq('user_id', userId)
            .eq('date', today);
          if (updateError) return { ok: false, serverUsage: null, limitReached: false };
          return { ok: true, serverUsage: newUsage, limitReached: false };
        } else {
          // Insert new record
          const { error: insertError } = await supabase
            .from('user_usage')
            .insert({
              user_id: userId,
              date: today,
              swipes_used: 1,
              reverse_dislikes_used: 0,
            });
          if (insertError) return { ok: false, serverUsage: null, limitReached: false };
          return { ok: true, serverUsage: 1, limitReached: false };
        }
      }

      // update_user_usage returns { success, current_usage, limit, message }.
      // success:false means the SERVER's own authoritative count was already
      // at/over the limit when this call landed - a real signal, not a
      // failure, that the local count had drifted and must be corrected.
      const parsed = data as { success?: boolean; current_usage?: number } | null;
      const serverUsage = typeof parsed?.current_usage === 'number' ? parsed.current_usage : null;
      return { ok: parsed?.success !== false, serverUsage, limitReached: parsed?.success === false };
    } catch (err) {
      console.error('Error persisting swipe count:', err);
      return { ok: false, serverUsage: null, limitReached: false };
    }
  };

  // Single call site for "a like/pass RPC just succeeded, now record the
  // swipe usage" - used by both handleLike and executePassLogic (each has a
  // primary-RPC-succeeded path and a fallback-insert-succeeded path, four
  // call sites total), so the persist + reconcile + limit-check sequence
  // exists exactly once instead of copy-pasted at each site.
  const persistSwipeAndReconcile = async (userId: string) => {
    const persistResult = await persistSwipeCount(userId);
    reconcileSwipeCountFromServer(persistResult.serverUsage);
    if (persistResult.limitReached) setIsOutOfSwipes(true);
  };

  // Lifetime swipe count (distinct from the daily usage tracked above) -
  // used only to decide when to nudge an unverified user toward identity
  // verification. Runs after every swipe, like and pass alike.
  const maybeShowVerifyPrompt = async (userId: string) => {
    if (currentUser?.face_descriptor) return; // already verified
    if (popupTimesShown('verify-identity') > 0) return; // already shown once, ever

    try {
      const { data: newCount, error } = await supabase.rpc('increment_swipe_count', {
        user_id_param: userId,
      });

      if (error) {
        console.error('Failed to increment swipe count:', error);
        return;
      }

      if (typeof newCount === 'number' && newCount >= SWIPES_BEFORE_VERIFY_PROMPT) {
        requestPopup('verify-identity');
      }
    } catch (err) {
      console.error('Error incrementing swipe count:', err);
    }
  };

  // Optimistic UI: move to next card instantly, then process like in background
  const handleLike = async () => {
    const currentMatch = potentialMatches[currentIndex];
    if (!currentMatch) return;

    // Prevent refresh from “resetting” swipes: don’t allow swiping until the DB swipe count is loaded.
    // Also wait for premium status to positively resolve (both live signals settled, or the
    // cached status already makes premiumActive true) - otherwise a fast DB-count load racing
    // ahead of a slower premium check would get evaluated against the free cap.
    if (!hasLoadedSwipeCountFromDb || todaySwipeCount === null || (!premiumResolved && !premiumActive)) {
      toastSwipeBalanceLoading();
      return;
    }

    // Include optimistic swipes so ultra-fast swiping can't bypass daily limit.
    const effectiveSwipeCount = todaySwipeCount + pendingSwipesRef.current;

    swipeDebug('handleLike: start', {
      currentIndex,
      deckLen: potentialMatches.length,
      current: isAd(currentMatch) ? `ad:${currentMatch.id}` : currentMatch.id,
      pending: pendingSwipesRef.current,
      todaySwipeCount,
      effectiveSwipeCount,
      swipeLimit: dailySwipeLimit,
      parentProfileCompletion,
      computedProfileCompletion,
      effectiveProfileCompletion,
    });

    // Skip likes on ads - just move to next
    if (isAd(currentMatch)) {
      swipeDebug('handleLike: current is ad -> moveToNext', { adId: currentMatch.id });
      moveToNext(currentMatch);
      return;
    }


    // Check profile completion restriction (70% after 5 swipes)
    if (effectiveProfileCompletion < PROFILE_COMPLETION_REQUIRED_PERCENT && effectiveSwipeCount >= PROFILE_COMPLETION_GRACE_SWIPES) {
      swipeDebug('handleLike: blocked by profile completion', {
        parentProfileCompletion,
        computedProfileCompletion,
        effectiveProfileCompletion,
        todaySwipeCount,
        effectiveSwipeCount,
      });
      toastProfileCompletionRequired();
      return;
    }

    // Check daily limit - MUST be checked BEFORE swipe
    // Free users: FREE_DAILY_SWIPE_LIMIT swipes, Premium users: PREMIUM_DAILY_SWIPE_LIMIT swipes
    const swipeLimit = dailySwipeLimit;

    // Block purely based on the authoritative swipe count.
    if (effectiveSwipeCount >= swipeLimit) {
      haptic('warning'); // the card was thrown and refused: say so with the hand, not only the screen
      setIsOutOfSwipes(true);
      return;
    }

    // Optimistic path: advance UI immediately, then persist the action in background.
    const prevMatch = currentMatch;

    // Closes the loop on the liked-you mechanisms: if this card was actually
    // surfaced via Mechanism A or B (tagged when injected), record what
    // happened to it. Silent no-op for every ordinary card (the vast
    // majority of swipes), since likedYouMechanism is only ever set on
    // injected profiles.
    const reportLikedYouOutcome = (direction: 'like' | 'pass', resultedInMatch: boolean) => {
      if (prevMatch.likedYouMechanism && currentUser?.id) {
        trackLikedYouSwiped({
          viewerId: currentUser.id,
          likerId: prevMatch.id,
          mechanism: prevMatch.likedYouMechanism,
          direction,
          resultedInMatch,
        });
      }
    };

    // ✅ Increment local swipe count immediately (persists across refresh/app close).
    bumpLocalSwipeCount(1);

    // CRITICAL: Add to local exclusion list immediately with 'like' action (permanent)
    locallySwipedProfileIds.current.set(prevMatch.id, { action: 'like', timestamp: Date.now() });
    persistSwipedIds(); // ⭐ Persist to sessionStorage

    // Remove from cache to prevent re-showing
    setUserImages(prev => {
      const updated = { ...prev };
      delete updated[prevMatch.id];
      return updated;
    });
    setPreloadedBlobImages(prev => {
      const updated = { ...prev };
      delete updated[prevMatch.id];
      return updated;
    });

    // Revoke blob URLs after animation completes (400ms) to free memory
    setTimeout(() => {
      revokeBlobUrlsForProfile(prevMatch.id);
    }, 450);

    // Capture values now to avoid stale closures inside the queue job
    const likerId = currentUser.id;
    const likedId = prevMatch.id;
    const premiumParam = premiumActive;

    // Immediately advance the UI
    moveToNext(prevMatch);

    // Persist the like in background immediately (NOT queued).
    // Rationale: queued tasks can lag behind fast swiping; if the app is refreshed/closed,
    // the queued jobs may never run and the DB swipe count under-reports, letting users
    // swipe again after a refresh. Running immediately makes the daily limit persist.
    void (async () => {
      try {
        swipeDebug('handleLike: DB persist starting', { likerId, likedId, premiumParam });
        
        // Attempt the batched RPC to record the like and detect mutual
        // One server call does limit + like + usage; older databases fall back to the two-call path.
        const server = await discoverSwipeRpc('like', likedId, swipeMetaOf(prevMatch));
        const serverCounted = server.available && !server.error;
        if (server.available && server.limitReached) {
          // Refused by the server: the swipe didn't happen. Show the real count and let the card come back.
          reconcileSwipeCountFromServer(server.usage);
          haptic('warning');
          setIsOutOfSwipes(true);
          locallySwipedProfileIds.current.delete(likedId);
          persistSwipedIds();
          return;
        }
        const { data: rpcData, error: rpcError } = server.available
          ? { data: server.data, error: server.error }
          : await (supabase as unknown as {
              rpc: (fn: string, args?: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>;
            }).rpc('like_and_usage_batched', {
              liker_id_param: likerId,
              liked_id_param: likedId,
              premium_param: premiumParam,
            });

        swipeDebug('handleLike: RPC completed', { rpcData, rpcError });

        if (rpcError) {
          swipeDebug('handleLike: RPC failed, attempting fallback', { rpcError });
          // Fallback: attempt to insert like and check mutual
          try {
            const { data: existingLike } = await supabase
              .from('likes')
              .select('id')
              .match({ liker_id: likerId, liked_id: likedId })
              .maybeSingle();

            if (!existingLike) {
              const { error: insertError } = await supabase
                .from('likes')
                .insert({ liker_id: likerId, liked_id: likedId });

              if (insertError) {
                swipeDebug('handleLike: Fallback insert failed', { insertError });
                throw insertError;
              }
              
              swipeDebug('handleLike: Fallback like inserted successfully');
              {
                await persistSwipeAndReconcile(currentUser.id);
              }

              // Notify other parts of the app (e.g., Profile stats) immediately
              if (typeof window !== 'undefined') {
                window.dispatchEvent(
                  new CustomEvent('swipePersisted', { detail: { type: 'like', delta: 1 } })
                );
                publishSwipeDecision(currentUser.id, prevMatch.id, 'like');
              }
              
              // Check how many likes the target user has received and send notification
              try {
                const { count, error: countError } = await supabase
                  .from('likes')
                  .select('id', { count: 'exact', head: true })
                  .eq('liked_id', prevMatch.id);
                
                if (!countError) {
                  const likeCount = typeof count === 'number' ? count : 0;
                  
                  // Send notification on every like
                  await sendMultipleLikesNotification(prevMatch.id, likeCount, currentUser.id);
                }
              } catch (countError) {
                // ignore like count errors
              }
            }

            const { data: mutualLike } = await supabase
              .from('likes')
              .select('id')
              .match({ liker_id: likedId, liked_id: likerId })
              .maybeSingle();

            if (mutualLike) {
              reportLikedYouOutcome('like', true);
              showMatchPopup(prevMatch);

              // Clear chat cache to force refresh when user opens ChatPage
              if (typeof window !== 'undefined') {
                const win = window as WindowWithIntervals;
                win.chatMatchesCache?.delete(currentUser.id);
              }

              // Trigger global event to notify ChatPage of new match
              if (typeof window !== 'undefined') {
                const event = new CustomEvent('newMatch', { detail: { userId: currentUser.id } });
                window.dispatchEvent(event);
              }

              // Send match notification to the other user
              try {
                const matchedUserName = `${currentUser.first_name || ''} ${currentUser.last_name || ''}`.trim() || 'Someone';
                await sendMatchNotification(matchedUserName, prevMatch.id);
              } catch (notificationError) {
                // ignore notification errors
              }
            } else {
              reportLikedYouOutcome('like', false);
            }
          } catch (fallbackErr) {
            // ✅ DO NOT rollback on network/RPC failures.
            // Keep UX moving; we'll retry sync later.
            swipeDebug('handleLike: persist failed (fallback), not rolling back', { err: fallbackErr });
            return;
          }
        } else {
          // RPC succeeded — increment swipe count after successful DB write
          swipeDebug('handleLike: RPC succeeded');
          if (serverCounted) reconcileSwipeCountFromServer(server.usage);
          else await persistSwipeAndReconcile(currentUser.id);

          // Notify other parts of the app (e.g., Profile stats) immediately
          if (typeof window !== 'undefined') {
            window.dispatchEvent(
              new CustomEvent('swipePersisted', { detail: { type: 'like', delta: 1 } })
            );
            publishSwipeDecision(currentUser.id, prevMatch.id, 'like');
          }
          
          // If server reports a match, show animation
          const hasMatch =
            !!rpcData &&
            typeof rpcData === 'object' &&
            Boolean((rpcData as Record<string, unknown>).match);
          if (hasMatch) {
            reportLikedYouOutcome('like', true);
            // ⭐ SWIPE FATIGUE RESCUE: Reset streak on match
            setNoMatchStreak(0);

            showMatchPopup(prevMatch);

            // Clear chat cache to force refresh when user opens ChatPage
            if (typeof window !== 'undefined') {
              const win = window as WindowWithIntervals;
              win.chatMatchesCache?.delete(currentUser.id);
            }
            
            // Trigger global event to notify ChatPage of new match
            if (typeof window !== 'undefined') {
              const event = new CustomEvent('newMatch', { detail: { userId: currentUser.id } });
              window.dispatchEvent(event);
            }
            
            // Send match notification to the other user
            try {
              const matchedUserName = `${currentUser.first_name || ''} ${currentUser.last_name || ''}`.trim() || 'Someone';
              await sendMatchNotification(matchedUserName, prevMatch.id);
            } catch (notificationError) {
              // ignore notification errors
            }
          } else {
            reportLikedYouOutcome('like', false);
            // ⭐ SWIPE FATIGUE RESCUE: Increment streak on no-match like
            setNoMatchStreak(prev => prev + 1);

            // Like was recorded but no match - send like notification
            try {
              const { count, error: countError } = await supabase
                .from('likes')
                .select('id', { count: 'exact', head: true })
                .eq('liked_id', prevMatch.id);
              
              if (!countError) {
                const likeCount = typeof count === 'number' ? count : 0;
                
                // Send notification on every like
                await sendMultipleLikesNotification(prevMatch.id, likeCount, currentUser.id);
              }
            } catch (countError) {
              // ignore like count errors
            }
          }
        }
      } catch (jobErr) {
        // ✅ DO NOT rollback on unexpected network/RPC failures.
        // Keep UX moving; we'll retry sync later.
        swipeDebug('handleLike: persist failed (job), not rolling back', { err: jobErr });
      } finally {
        // No-op: local swipe count is bumped immediately and is authoritative.
      }
    })();
  };

  // Optimistic UI: move to next card instantly, then process pass in background
  // Function to execute pass after user confirms (used when "they liked you" popup is shown)
  const executePassLogic = async (matchToPass: PotentialMatch) => {
    // Prevent refresh from “resetting” swipes: don’t allow swiping until the DB swipe count is loaded.
    // Also wait for premium status to positively resolve (both live signals settled, or the
    // cached status already makes premiumActive true) - otherwise a fast DB-count load racing
    // ahead of a slower premium check would get evaluated against the free cap.
    if (!hasLoadedSwipeCountFromDb || todaySwipeCount === null || (!premiumResolved && !premiumActive)) {
      toastSwipeBalanceLoading();
      return;
    }

    // Include optimistic swipes so ultra-fast swiping can't bypass daily limit.
    const effectiveSwipeCount = todaySwipeCount + pendingSwipesRef.current;

    swipeDebug('executePassLogic: start', {
      currentIndex,
      deckLen: potentialMatches.length,
      matchToPassId: matchToPass?.id,
      pending: pendingSwipesRef.current,
      todaySwipeCount,
      effectiveSwipeCount,
      swipeLimit: dailySwipeLimit,
      parentProfileCompletion,
      computedProfileCompletion,
      effectiveProfileCompletion,
    });

    // Check profile completion restriction (70% after 5 swipes)
    if (effectiveProfileCompletion < PROFILE_COMPLETION_REQUIRED_PERCENT && effectiveSwipeCount >= PROFILE_COMPLETION_GRACE_SWIPES) {
      swipeDebug('executePassLogic: blocked by profile completion', {
        parentProfileCompletion,
        computedProfileCompletion,
        effectiveProfileCompletion,
        todaySwipeCount,
        effectiveSwipeCount,
      });
      toastProfileCompletionRequired();
      return;
    }

    // Check daily limit - MUST be checked BEFORE swipe
    // Free users: FREE_DAILY_SWIPE_LIMIT swipes, Premium users: PREMIUM_DAILY_SWIPE_LIMIT swipes
    const swipeLimit = dailySwipeLimit;

    // Block purely based on the authoritative swipe count.
    if (effectiveSwipeCount >= swipeLimit) {
      haptic('warning'); // the card was thrown and refused: say so with the hand, not only the screen
      setIsOutOfSwipes(true);
      return;
    }

    // Optimistic path for pass: add to passed list locally, advance UI, persist in background and rollback on error
    // ✅ Use the passed parameter, not undefined currentMatch
    const prevMatch = matchToPass;

    // ✅ Increment local swipe count immediately (persists across refresh/app close).
    bumpLocalSwipeCount(1);

    // CRITICAL: Add to local exclusion list immediately with 'pass' action (expires after 6 days)
    locallySwipedProfileIds.current.set(prevMatch.id, { action: 'pass', timestamp: Date.now() });
    persistSwipedIds(); // ⭐ Persist to sessionStorage

    // Remove from cache to prevent re-showing
    setUserImages(prev => {
      const updated = { ...prev };
      delete updated[prevMatch.id];
      return updated;
    });
    setPreloadedBlobImages(prev => {
      const updated = { ...prev };
      delete updated[prevMatch.id];
      return updated;
    });

    // Revoke blob URLs after animation completes (400ms) to free memory
    setTimeout(() => {
      revokeBlobUrlsForProfile(prevMatch.id);
    }, 450);

    // Optimistically add to passed list
    setPassedUsers(prev => [{ user_id: prevMatch.id, passed_at: new Date() }, ...prev.slice(0, 9)]);

    // Capture values now to avoid stale closures inside the queue job
    const passerId = currentUser.id;
    const passedId = prevMatch.id;
    const premiumParam = premiumActive;

    // Closes the loop on the liked-you mechanisms - a pass is a definitive
    // outcome with no async result to wait for, unlike a like (which might
    // still turn into a match), so this fires immediately.
    if (prevMatch.likedYouMechanism && currentUser?.id) {
      trackLikedYouSwiped({
        viewerId: currentUser.id,
        likerId: prevMatch.id,
        mechanism: prevMatch.likedYouMechanism,
        direction: 'pass',
        resultedInMatch: false,
      });
    }

    // Immediately advance UI
    moveToNext(prevMatch);

    // Persist the pass in background immediately (NOT queued).
    // This keeps DB usage in sync even if the user refreshes/closes quickly after swiping.
    void (async () => {
      try {
        const server = await discoverSwipeRpc('pass', passedId, swipeMetaOf(prevMatch));
        const serverCounted = server.available && !server.error;
        if (server.available && server.limitReached) {
          reconcileSwipeCountFromServer(server.usage);
          haptic('warning');
          setIsOutOfSwipes(true);
          locallySwipedProfileIds.current.delete(passedId);
          persistSwipedIds();
          setPassedUsers((prev) => prev.filter((p) => p.user_id !== passedId));
          return;
        }
        const { error: rpcError } = server.available
          ? { error: server.error }
          : await (supabase as unknown as {
              rpc: (fn: string, args?: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>;
            }).rpc('pass_and_usage_batched', {
              passer_id_param: passerId,
              passed_id_param: passedId,
              premium_param: premiumParam,
            });

        if (rpcError) {
          swipeDebug('executePassLogic: RPC failed, attempting fallback', { rpcError });
          // Fallback: insert pass directly
          try {
            const { data: existingPass } = await supabase
              .from('passes')
              .select('id')
              .match({ passer_id: passerId, passed_id: passedId })
              .maybeSingle();

            if (!existingPass) {
              const { error: insertError } = await supabase
                .from('passes')
                .insert({ passer_id: passerId, passed_id: passedId });

              if (insertError) {
                throw insertError;
              }
              
              {
                await persistSwipeAndReconcile(currentUser.id);
              }

              // Notify other parts of the app (for debugging/telemetry)
              if (typeof window !== 'undefined') {
                window.dispatchEvent(
                  new CustomEvent('swipePersisted', { detail: { type: 'pass', delta: 1 } })
                );
                publishSwipeDecision(currentUser.id, prevMatch.id, 'pass');
              }
            }
          } catch (fallbackErr) {
            // ✅ DO NOT rollback on network/RPC failures.
            // Keep UX moving; we'll retry sync later.
            swipeDebug('executePassLogic: persist failed (fallback), not rolling back', { err: fallbackErr });
            return;
          }
        } else {
          // RPC succeeded — persist server usage
          if (serverCounted) reconcileSwipeCountFromServer(server.usage);
          else await persistSwipeAndReconcile(currentUser.id);

          // Notify other parts of the app (for debugging/telemetry)
          if (typeof window !== 'undefined') {
            window.dispatchEvent(
              new CustomEvent('swipePersisted', { detail: { type: 'pass', delta: 1 } })
            );
            publishSwipeDecision(currentUser.id, prevMatch.id, 'pass');
          }
        }
      } catch (jobErr) {
        // ✅ DO NOT rollback on unexpected network/RPC failures.
        // Keep UX moving; we'll retry sync later.
        swipeDebug('executePassLogic: persist failed (job), not rolling back', { err: jobErr });
      } finally {
        // No-op: local swipe count is bumped immediately and is authoritative.
      }
    })();
  };

  const handlePass = async () => {
    const currentMatch = potentialMatches[currentIndex];
    if (!currentMatch) return;

    // Skip passes on ads - just move to next
    if (isAd(currentMatch)) {
      moveToNext(currentMatch);
      return;
    }

    // Passed on someone who already likes you: a gentle heads-up - Premium only. Free users don't get to see who
    // liked them (that's what the Liked page keeps blurred), so naming them here would give it away.
    if (isPremium === true && (usersWhoLikedMeIds.includes(currentMatch.id) || currentMatch.deckMeta?.slot === 'liked_you')) {
      toast({
        title: (
          <span className="inline-flex items-center gap-1.5">
            <Heart className="w-4 h-4 text-pink-500" /> {currentMatch.first_name} likes you
          </span>
        ),
        description: 'Changed your mind? Tap undo.',
        duration: 3000,
      });
    }

    // ⭐ SWIPE FATIGUE RESCUE: Increment streak on pass (passes never result in matches)
    // Ads should never affect fatigue.
    setNoMatchStreak(prev => prev + 1);
    
    // Execute pass normally
    await executePassLogic(currentMatch);
  };

  // Daily undo cap reached: say what the member's plan gives and offer the next one up.
  const showUndoLimitToast = () => toast(undoLimitToast(t, silverCapped));

  const handleReverse = async () => {
    if (passedUsers.length === 0) return;

    const lastPassedUser = passedUsers[0];

    try {
      // Server first: it enforces the daily undo limit and gives the swipe back in one step.
      const serverUndo = await undoPassRpc(lastPassedUser.user_id);
      if (serverUndo.available) {
        if (serverUndo.limitReached) {
          showUndoLimitToast();
          return;
        }
        if (serverUndo.error || (!serverUndo.data?.success && !serverUndo.notFound)) {
          toast({ title: t('common.error'), description: t('discover.errors.reverseFailed'), variant: 'destructive' });
          return;
        }
        reconcileSwipeCountFromServer(serverUndo.usage);
      } else {
        // Older database: check the limit, delete the pass, then give the swipe back.
        if (dailyUndoLimit !== Number.POSITIVE_INFINITY) {
          const usageResult = await checkUsageLimit('reverse_dislike');
          if (!usageResult.success) {
            showUndoLimitToast();
            return;
          }
        }
        const { error: deleteError } = await supabase
          .from('passes')
          .delete()
          .match({ passer_id: currentUser.id, passed_id: lastPassedUser.user_id });
        if (deleteError) {
          toast({ title: t('common.error'), description: t('discover.errors.reverseFailed'), variant: 'destructive' });
          return;
        }
        if ((todaySwipeCount ?? 0) > 0) {
          const refund = await (supabase as unknown as {
            rpc: (fn: string, args?: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>;
          }).rpc('update_user_usage', { user_id_param: currentUser.id, usage_type: 'swipe', increment_by: -1 });
          // The server can refuse a refund (success:false) - only count it back when it really happened.
          const refundOk = !refund.error && (refund.data as { success?: boolean } | null)?.success !== false;
          if (refundOk) bumpLocalSwipeCount(-1);
        }
      }
      haptic('medium'); // the undo landed
      // Find the passed user data and bring them back to the front
      const passedUserData = potentialMatches.find(match => match.id === lastPassedUser.user_id);
      
      if (passedUserData) {
        // Insert the user at the current index so they appear as the next card
        const newMatches = [...potentialMatches];
        newMatches.splice(currentIndex, 0, passedUserData);
        setPotentialMatches(newMatches);
      } else {
        // If not in current matches, try to fetch their profile data
        const { data: profileData, error: profileError } = await supabase
          .from('profiles')
          .select('id, first_name, last_name, bio, city, country, country_code, occupation, education_level, date_of_birth, interests, favorites, gender, preference, max_distance, distance_preference, latitude, longitude, fun_fact, perfect_first_date, last_googled, relationship_intent, smoking, drinking, exercise_level, sleeping_schedule, introvert_extrovert, spontaneous_planner, messy_organized, adinkra_symbols, is_verified, height_cm, languages, family_plans, communication_style, love_style, pets, social_media')
          .eq('id', lastPassedUser.user_id)
          .eq('account_status', 'active')
          .single();

        if (!profileError && profileData) {
          // Add the user back with empty images array (will be loaded when needed)
          const userWithImages = toPotentialMatch(profileData as unknown as ProfileRow, { images: [] });
          const newMatches = [...potentialMatches];
          newMatches.splice(currentIndex, 0, userWithImages);
          setPotentialMatches(newMatches);
        }
      }

      // The card's actual photos come from the separate `userImages` map
      // (keyed by profile id), not from the match object's own .images
      // field - reinserting the profile above doesn't populate that map.
      // Right after a normal pass this "just worked" because the profile's
      // entry was still sitting in that map from when it was first shown;
      // after a refresh rebuilds potentialMatches/userImages from scratch,
      // nothing repopulates it here, so the reversed-back card showed no
      // photos at all. Fetch fresh whenever we don't already have them.
      if (!userImagesRef.current[lastPassedUser.user_id]?.length) {
        loadAllImagesForProfile(lastPassedUser.user_id).then(imgs => {
          if (imgs && imgs.length > 0) {
            setUserImages(prevImgs => ({ ...prevImgs, [lastPassedUser.user_id]: imgs }));
            preloadImages(imgs.slice(0, 3), 'high');
            if (imgs.length > 3) preloadImages(imgs.slice(3), 'low');
          }
        });
      }

      // Remove from passed users list
      setPassedUsers(prev => prev.slice(1));
      
      // ⭐ CRITICAL: Remove from locally swiped IDs so profile can reappear
      locallySwipedProfileIds.current.delete(lastPassedUser.user_id);
      persistSwipedIds(); // Persist to sessionStorage

      // Restore deterministic daily order so this profile doesn't get appended/reordered on reload.
      try {
        const baseCountryCode = normalizeCountryCode(String(currentUser?.country_code ?? ''));
        const unlockedCountries = normalizeCountryCodeList(currentUser?.unlocked_countries, baseCountryCode);
        const userMaxDistanceRaw = currentUser?.max_distance ?? currentUser?.distance_preference ?? DEFAULT_MAX_DISTANCE_KM;
        const userMaxDistance = Number(userMaxDistanceRaw);
        const safeUserMaxDistance = Number.isFinite(userMaxDistance) && userMaxDistance > 0 ? userMaxDistance : DEFAULT_MAX_DISTANCE_KM;
        const feedSignature = buildFeedSignature(baseCountryCode, unlockedCountries, premiumActive, safeUserMaxDistance);
        const savedOrderKey = buildSavedOrderKey(currentUser?.id || '', feedSignature);
        const savedOrder = readPersistentItem(savedOrderKey);
        if (savedOrder) {
          const parsed: unknown = JSON.parse(savedOrder);
          const obj = (parsed && typeof parsed === 'object') ? (parsed as Record<string, unknown>) : null;
          const orderIds = Array.isArray(obj?.order)
            ? obj!.order.filter((id): id is string => typeof id === 'string')
            : (Array.isArray(parsed)
                ? parsed.filter((id): id is string => typeof id === 'string')
                : []);
          if (!orderIds.includes(lastPassedUser.user_id)) {
            const next = { premium: premiumActive, countries: unlockedCountries, order: [lastPassedUser.user_id, ...orderIds] };
            writePersistentItem(savedOrderKey, JSON.stringify(next));
          }
        }
      } catch {
        // ignore localStorage errors
      }

      // Count the undo whenever the plan has a daily undo cap (Free and Silver)
      if (dailyUndoLimit !== Number.POSITIVE_INFINITY) {
        setReverseUsageToday(prev => prev + 1);
      }

    } catch (error) {
      toast({
        title: t('common.error'),
        description: t('discover.errors.reverseFailed'),
        variant: 'destructive'
      });
    }
  };

  // Advance the deck after a swipe.
  // Accept the exact swiped item so we can remove by ID (not by a potentially-stale index).
  const moveToNext = (swiped?: MatchOrAd) => {
    swipeDebug('moveToNext: called', {
      currentIndex,
      swiped: swiped ? (isAd(swiped) ? `ad:${swiped.id}` : swiped.id) : null,
      deckLen: potentialMatches.length,
    });
    
    // ⭐ CRITICAL: Remove by ID (profiles) / matching ad ID (ads)
    setPotentialMatches(prev => {
      if (prev.length === 0) return prev;

      const now = Date.now();
      const thirtyDaysMs = PASS_EXPIRY_MS;

      const fallback = prev[0];
      const swipedItem = swiped ?? fallback;
      if (!swipedItem) return prev;

      // Ads: remove the first matching ad by id (fallback to removing the head)
      if (isAd(swipedItem)) {
        const idx = prev.findIndex((p) => isAd(p) && p.id === swipedItem.id);
        swipeDebug('moveToNext: removing ad', { adId: swipedItem.id, idx });
        const newMatches = idx >= 0 ? prev.filter((_, i) => i !== idx) : prev.slice(1);
        // ⭐ Persist where the user is in the feed so refresh can resume from exact position
        try {
          const nextProfile = newMatches.find((m) => !isAd(m)) as PotentialMatch | undefined;
          // For You's place only - swiping on a match tab must not move it.
          if (nextProfile?.id && currentUser?.id && discoverCategoryRef.current === 'mine') {
            localStorage.setItem(`driplove_last_profile_${currentUser.id}`, nextProfile.id);
            localStorage.setItem(`driplove_last_profile_time_${currentUser.id}`, String(Date.now()));
          }
        } catch {
          // ignore localStorage errors
        }
        return newMatches;
      }

      const swipedProfileId = swipedItem.id;
      const newMatches = prev.filter((item) => {
        if (isAd(item)) return true;

        // Remove ALL instances of the swiped profile
        if (item.id === swipedProfileId) return false;

        // Also remove anything already locally swiped (likes always; passes for 8 days)
        const swipedData = locallySwipedProfileIds.current.get(item.id);
        if (swipedData) {
          if (swipedData.action === 'like' || (now - swipedData.timestamp) < thirtyDaysMs) {
            return false;
          }
        }
        return true;
      });

      swipeDebug('moveToNext: deck mutated', {
        removedProfileId: swipedProfileId,
        beforeLen: prev.length,
        afterLen: newMatches.length,
        locallySwipedSize: locallySwipedProfileIds.current.size,
      });

      // ⭐ Persist where the user is in the feed so refresh can resume from exact position
      // Store the next *profile* id (not an ad id) since restore logic keys off profile IDs.
      try {
        const nextProfile = newMatches.find((m) => !isAd(m)) as PotentialMatch | undefined;
        // For You's place only - swiping on a match tab must not move it.
        if (nextProfile?.id && currentUser?.id && discoverCategoryRef.current === 'mine') {
          localStorage.setItem(`driplove_last_profile_${currentUser.id}`, nextProfile.id);
          localStorage.setItem(`driplove_last_profile_time_${currentUser.id}`, String(Date.now()));
        }
      } catch {
        // ignore localStorage errors
      }
      
      // ⭐ Update saved profile order in localStorage (remove swiped profile)
      try {
        const baseCountryCode = normalizeCountryCode(String(currentUser?.country_code ?? ''));
        const unlockedCountries = normalizeCountryCodeList(currentUser?.unlocked_countries, baseCountryCode);
        const userMaxDistanceRaw = currentUser?.max_distance ?? currentUser?.distance_preference ?? DEFAULT_MAX_DISTANCE_KM;
        const userMaxDistance = Number(userMaxDistanceRaw);
        const safeUserMaxDistance = Number.isFinite(userMaxDistance) && userMaxDistance > 0 ? userMaxDistance : DEFAULT_MAX_DISTANCE_KM;
        const feedSignature = buildFeedSignature(baseCountryCode, unlockedCountries, premiumActive, safeUserMaxDistance);
        const savedOrderKey = buildSavedOrderKey(currentUser?.id || '', feedSignature);
        
        const savedOrder = readPersistentItem(savedOrderKey);
        if (savedOrder) {
          const parsed: unknown = JSON.parse(savedOrder);
          const obj = (parsed && typeof parsed === 'object') ? (parsed as Record<string, unknown>) : null;
          const orderIds = Array.isArray(obj?.order)
            ? obj!.order.filter((id): id is string => typeof id === 'string')
            : (Array.isArray(parsed)
                ? parsed.filter((id): id is string => typeof id === 'string')
                : []);
          const updatedOrder = orderIds.filter((id) => id !== swipedProfileId);
          const next = { premium: premiumActive, countries: unlockedCountries, order: updatedOrder };
          writePersistentItem(savedOrderKey, JSON.stringify(next));
        }
      } catch (error) {
        // Ignore localStorage errors
      }
      
      // Auto-refill lives in the dedicated effect + the "running low" check
      // further below in this same updater - not duplicated here.

      // ⭐ SMART IMAGE LOADING: Cancel previous profile images and preload next profiles with priority
      // Cancel ALL images from the swiped profile (no longer needed)
      if (!isAd(swipedItem)) {
        const swipedImages = userImagesRef.current[swipedItem.id] || [];
        if (swipedImages.length > 0) {
          // Cancel all images for this profile to free up bandwidth
          cancelImages(swipedImages);
        }
      }
      
      // ⭐ FIX 3A: Preload NEXT profiles using NEW array (after removal)
      // Priority: Load 3 images for current profile, 2 for next profile
      const currentProfile = newMatches[0]; // After removal, the next card is index 0
      const nextProfile = newMatches[1]; // Profile after current
      
      if (currentProfile && !isAd(currentProfile)) {
        if (!userImagesRef.current[currentProfile.id]?.length) {
          loadAllImagesForProfile(currentProfile.id).then(imgs => {
            if (imgs && imgs.length > 0) {
              setUserImages(prevImgs => ({ ...prevImgs, [currentProfile.id]: imgs }));
              // Preload first 3 images with high priority, rest with low priority
              preloadImages(imgs.slice(0, 3), 'high');
              if (imgs.length > 3) {
                // Queue remaining images with low priority for background loading
                preloadImages(imgs.slice(3), 'low');
              }
            }
          });
        } else {
          const cachedImgs = userImagesRef.current[currentProfile.id] || [];
          if (cachedImgs.length > 0) {
            preloadImages(cachedImgs.slice(0, 3), 'high');
            if (cachedImgs.length > 3) preloadImages(cachedImgs.slice(3), 'low');
          }
        }
      }
      
      if (nextProfile && !isAd(nextProfile)) {
        if (!userImagesRef.current[nextProfile.id]?.length) {
          loadAllImagesForProfile(nextProfile.id).then(imgs => {
            if (imgs && imgs.length > 0) {
              setUserImages(prevImgs => ({ ...prevImgs, [nextProfile.id]: imgs }));
              // Preload first 2 images with medium priority
              preloadImages(imgs.slice(0, 2), 'medium');
            }
          });
        } else {
          const cachedImgs = userImagesRef.current[nextProfile.id] || [];
          if (cachedImgs.length > 0) preloadImages(cachedImgs.slice(0, 2), 'medium');
        }
      }
      
      // ⭐ KEEP THE DECK FULL. Three layers, so the next cards are already
      // there when the swipe reaches them:
      //  1. The main refill starts in the background with REFILL_THRESHOLD
      //     cards left (25, Android 14) - the auto-refill effect below.
      //  2. If the deck still gets down to URGENT_REFILL_AT (5) or fewer, a
      //     refill runs right away on each swipe (1.5s apart at most, so a
      //     burst of swipes doesn't fire duplicates) - by the time those last
      //     few cards are swiped, the next ones have landed.
      //  3. Emergency only: a swipe that empties the deck refills at once and
      //     shows a short loading state (see the empty-deck effect).
      // Scheduled with setTimeout - this runs inside a state update.
      const remainingProfiles = newMatches.filter(m => !isAd(m)).length;
      if (remainingProfiles <= URGENT_REFILL_AT && !isLoadingMore && !loadMoreInFlightRef.current && !isOutOfSwipesRef.current && hasCompletedInitialFetch && !noMoreProfiles) {
        const now = Date.now();
        // 1.5s apart while refills succeed; backs off (6s .. 60s) once they keep coming back empty.
        // End already confirmed and only a few cards left: a quiet re-check every 10s (new people, returners, new likes).
        const urgentGapMs = deckEndConfirmedAtRef.current > 0 ? END_RECHECK_GAP_MS : urgentRefillGapMs(refillEmptyStreakRef.current);
        if (remainingProfiles === 0 && deckEndKnown(deckEndConfirmedAtRef.current, now)) {
          // The refill that ran while cards were still on screen already found nobody new: show the answer now.
          setTimeout(() => {
            setEmptyStateMode('exhausted');
            setNoMoreProfiles(true);
          }, 0);
        } else if (remainingProfiles === 0) {
          lastAutoRefillAttemptAtRef.current = now;
          setTimeout(() => {
            loadMoreMatches(false);
          }, 0);
        } else if (now - lastAutoRefillAttemptAtRef.current >= urgentGapMs) {
          lastAutoRefillAttemptAtRef.current = now;
          setTimeout(() => {
            loadMoreMatches(true);
          }, 0);
        }
      }
      
      return newMatches;
    });
    
    // ⭐ RULE 5: Hard-cut instant card removal - always stay at index 0
    setCurrentIndex(0);
    
    // ⭐ 25% LIKE-BACK INJECTION: Inject profiles who liked the current user
    // This happens AFTER the current profile is removed, inserting at +2 to +4
    onLikeBackSwipe(potentialMatches, (injectedProfile, position) => {
      setPotentialMatches(prev => {
        if (!fitsCategory(injectedProfile)) return prev;
        // Don't inject if profile is already in queue
        const existingIds = new Set(prev.filter(p => !isAd(p)).map(p => p.id));
        if (existingIds.has(injectedProfile.id)) return prev;
        
        // Insert at calculated position (clamped to valid range)
        const insertPos = Math.min(position, prev.length);
        const updated = [...prev];
        updated.splice(insertPos, 0, injectedProfile);
        
        swipeDebug('likeBackInjection: injected', {
          profileId: injectedProfile.id,
          name: `${injectedProfile.first_name} ${injectedProfile.last_name}`,
          position: insertPos,
          newDeckLen: updated.length,
        });
        
        // Preload images for injected profile
        loadAllImagesForProfile(injectedProfile.id).then(imgs => {
          if (imgs) {
            setUserImages(prevImgs => ({ ...prevImgs, [injectedProfile.id]: imgs }));
          }
        });
        
        return updated;
      });
    });
    
    // Progressive Refill System Integration - load more profiles in background when running low
    checkAndTriggerRefill(currentUser.id, 0);
  };

  // Debug: log whenever the “current” card identity changes after a deck update
  useEffect(() => {
    if (!isSwipeDebugEnabled()) return;
    const m = potentialMatches[currentIndex];
    swipeDebug('render: current card snapshot', {
      currentIndex,
      deckLen: potentialMatches.length,
      current: m ? (isAd(m) ? `ad:${m.id}` : m.id) : null,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentIndex, potentialMatches.length]);

  // The match celebration is a coordinator popup (src/popups/registry.tsx): it shows immediately,
  // never under another popup, and tells the rating engine a happy moment ended when it closes.
  function showMatchPopup(match: PotentialMatch) {
    requestPopup('match', {
      matchedUserId: match.id,
      matchedUserName: `${match.first_name} ${match.last_name}`,
      matchedUserImage: match.images?.[0],
    });
  }

  // Extracted so it can be rendered from every early-return branch below, not
  // just the main card return - completing a swipe can flip the page into
  // the loading/out-of-swipes/ad-card branch mid-guide, and since each of
  // those used to `return` a completely different tree, the guide (only
  // ever inlined in the main return before) would unmount right along with
  // it, well before its own 5s timer was up. It's plain JSX computed off
  // state, not a hook, so it's safe to build here ahead of the conditionals.
  // Suppressed while the user is genuinely out of swipes - this overlay's
  // z-[10000] otherwise visually covers the "out of swipes" modal for its
  // first ~5s (pointerEvents:none means the modal is still clickable
  // underneath, but the user can't read its message or see its buttons
  // during that window, which reads as the message not showing at all).
  const swipeGuideOverlay = showSwipeGuide && !isOutOfSwipes ? (
    // Self-contained (see discover/SwipeGuide): it is swiped with its own gesture engine and has no access to the
    // deck, so it can never count as a like / pass. It renders `absolute inset-0` at z-[10000] (above the top
    // bar's 9999) wherever this element is placed, so it must stay a child of the discover container.
    <SwipeGuide onDismiss={dismissSwipeGuide} />
  ) : null;


  // Removed loading indicator - everything loads in background

  if (isOutOfSwipes) {
    return (
      <>
      {swipeGuideOverlay}
      <OutOfSwipesCard
        t={t}
        premiumActive={premiumActive}
        silverCapped={silverCapped}
        onOk={() => {
          // Close the modal and show the last profile they were viewing
          // They can see the profile but if they try to swipe, the limit will be checked again
          setIsOutOfSwipes(false);
        }}
        onGames={() => navigate('/games')}
      />
      </>
    );
  }

  const currentMatch = potentialMatches[currentIndex];
  const nextMatch = potentialMatches[currentIndex + 1];
  
  // Use preloaded images for current and next card
  const currentMatchImages = currentMatch && !isAd(currentMatch) ? (userImages[currentMatch.id] || []) : [];
  const nextMatchImages = nextMatch && !isAd(nextMatch) ? (userImages[nextMatch.id] || []) : [];

  // Handle ads separately
  if (currentMatch && isAd(currentMatch)) {
    const getAdCardTransform = () => {
      if (exitingCard && exitDirection) {
        return exitTransform(exitDirection, window.innerWidth, window.innerHeight);
      }
      // At rest AND mid-drag: the live drag offset is written straight to the DOM in
      // handleTouchMove. Keeping this string constant while dragging means React never
      // re-writes the transform mid-drag - previously each throttled re-render
      // committed a slightly stale offset and yanked the card back a few px, which
      // read as jitter on every drag (worst on Android, where renders are slower).
      return CARD_REST_TRANSFORM;
    };

    const adCardTransform = getAdCardTransform();
    // Same "flush at rest, rounds in the moment it's picked up or flung away" feel as
    // the profile card - keeps the ad card visually identical to a real match card
    // when the user is actually interacting with it.
    const adCardIsLifted = swipeUI.isDragging || exitingCard;
    // Same resting shape as the profile card (rounded bottom corners against the nav), so an ad does not look squarer than the cards around it.
    const adCardCornerRadius = adCardIsLifted ? '26px' : '0px 0px 22px 22px';

    return (
      <>
      <div className="h-full w-full relative overflow-hidden"
           style={{
             // Plain in-flow box: MainApp's content wrapper already reserves the header
             // (padding-top) and the nav (padding-bottom), so filling 100% of it is
             // exactly "between the header and the nav" on every screen size. No fixed
             // positioning and no vh math that can disagree with the real available space.
             touchAction: 'pan-y',
             overscrollBehavior: 'contain',
             userSelect: 'none',
             WebkitUserSelect: 'none',
             WebkitTouchCallout: 'none'
           }}>
        {/* Child of this div (not a preceding sibling) so its absolute
            inset-0 resolves against this same relative, gap-inclusive box -
            see swipeGuideOverlay's own definition for why. */}
        {swipeGuideOverlay}

        <div ref={cardElRef} className="h-full w-full relative z-10 flex flex-col"
             style={{
               transform: adCardTransform,
               transformOrigin: 'center center',
               transition: exitingCard
                 ? `transform ${CARD_EXIT_MS}ms ${CARD_EXIT_EASE}` // Same curve as the imperative fly-off
                 : swipeUI.isDragging
                   ? 'none' // transform tracks the finger instantly
                   : 'transform 0.45s cubic-bezier(0.22, 1, 0.36, 1)', // Springy snap-back
               willChange: 'transform',
               borderRadius: adCardCornerRadius,
               overflow: 'hidden',
               // Same fix as the main swipe card: this drives its own transform off both
               // axes via JS, so native touch-action panning must be fully disabled here
               // or it fights the manual drag (see the main discover-image-area for the
               // full explanation).
               touchAction: 'none',
             }}
             {...cardSwipeHandlers}>
          <div
            aria-hidden="true"
            className="absolute inset-0 pointer-events-none transition-opacity duration-200"
            style={{
              border: '1.5px solid rgba(236,72,153,0.95)',
              borderRadius: adCardCornerRadius,
              opacity: swipeUI.isDragging ? 1 : 0,
              zIndex: 30,
              willChange: 'opacity',
            }}
          />
          <AdCard ad={currentMatch} onSwipe={moveToNext} onAdvertiseClick={onNavigateToAdvertise} trackAnalytics clearTopBar />
          {/* Undo has nothing to undo on an ad (canReverse is false): hidden, because the greyed button used to float over the
              ad's title and call-to-action. */}
          <SwipeButtons
            onReverse={handleReverse}
            canReverse={false}
            isPremium={premiumActive}
            hidden
          />
        </div>
      </div>
      </>
    );
  }

  // Rendered identically ahead of every return below (loading, loading-more,
  // empty state) so the category bar - and with it the only way to switch
  // off an empty tab - is never lost no matter which of these states
  // Discover is currently in. The main deck render further down already has
  // its own copy inside discover-container; exactly one of these ever
  // mounts per render, so there's never a duplicate.
  const topBar = (
    <>
      <DiscoverTopBar
        isActiveTab={isActiveTab}
        activeCategory={discoverCategory}
        onCategoryChange={setDiscoverCategory}
        onFilterClick={() => setShowFiltersModal(true)}
      />
      {currentUser && filtersModalMounted && (
        <React.Suspense fallback={null}>
          <DiscoverFiltersModal
            isOpen={showFiltersModal}
            onClose={() => setShowFiltersModal(false)}
            currentUser={currentUser}
            isPremium={premiumActive}
            onUpgradeClick={() => openPremiumUpgrade()}
            onNavigateToProfileSection={onNavigateToProfileSection}
          />
        </React.Suspense>
      )}
    </>
  );

  // Show loading state ONLY while initial fetch is in progress AND we have no profiles
  if (!hasCompletedInitialFetch && potentialMatches.length === 0 && isLoading) {
    return (
      <>
        {topBar}
        <DiscoverSkeleton />
      </>
    );
  }

  // Deck hit zero while a refill is in flight or before one has confirmed the
  // end (noMoreProfiles still false - e.g. fast swiping outran the background
  // refill). Show the same lightweight loading state instead of the "no more
  // profiles" dead end. It can't get stuck: the empty-deck effect above always
  // runs a refill that either brings cards or sets noMoreProfiles.
  if (potentialMatches.length === 0 && hasCompletedInitialFetch && (isLoadingMore || !noMoreProfiles)) {
    return (
      <>
        {topBar}
        <DiscoverSkeleton />
      </>
    );
  }

  // When the deck is empty after initial fetch completed - show empty state immediately
  // Do NOT show loading spinner when deck is empty - this prevents infinite reload loop
  if (potentialMatches.length === 0 && hasCompletedInitialFetch) {
    // Show empty state - user can manually refresh
    // Background loading will continue silently without showing spinner
    return (
      <>
      {topBar}
      <DiscoverEmptyState
        mode={emptyStateMode === 'transient-error' ? 'error' : 'exhausted'}
        isSignMatch={discoverCategory === 'signMatch'}
        matchTab={discoverCategory === 'energy' ? 'energy' : null}
        needsProfile={discoverCategory === 'energy' && !hasOwnEnergy(currentUser) && !hasOwnGoal(currentUser)}
        onSetUpProfile={onNavigateToProfileSection ? () => onNavigateToProfileSection('personality') : undefined}
        isPremium={premiumActive}
        isSilver={silverCapped}
        trialEligible={!!emptyStateTrialEligible}
        onRefresh={() => {
          // Clear all caches and force a complete refresh
          revokeAllBlobUrls();
          setPotentialMatches([]);
          setUserImages({});
          setUserDistances({});
          setCurrentIndex(0);
          setNoMoreProfiles(false);
          setEmptyStateMode('exhausted');
          setIsLoading(true);
          setIsLoadingMore(false);
          setHasCompletedInitialFetch(false);

          // Clear image cache
          clearCache();

          // Fetch fresh profiles
          setTimeout(() => {
            fetchPotentialMatches();
          }, 100);
        }}
        onAdjustFilters={() => setShowFiltersModal(true)}
        onPlayGames={() => navigate('/games')}
        onUpgrade={(plan) => openPremiumUpgrade(plan ? { plan } : undefined)}
      />
      </>
    );
  }

  // Defensive catch-all: every render path below this point assumes
  // potentialMatches[currentIndex] exists (currentMatch.first_name,
  // .date_of_birth, etc. are read unconditionally, with no optional
  // chaining) - the three guards above are meant to be exhaustive for every
  // way the deck can be empty, but this is what actually stood between an
  // empty deck and a hard crash. It's what was missing when switching to a
  // category for the first time (Sign Match): the state reset cleared
  // potentialMatches and hasCompletedInitialFetch together without also
  // setting isLoading back to true, so none of the three guards above
  // matched for a moment and the empty deck fell all the way through to
  // here. Kept as a safety net even now that the actual reset is fixed, so
  // the same gap can't reintroduce a crash again.
  if (potentialMatches.length === 0) {
    return (
      <>
        {topBar}
        <DiscoverSkeleton />
      </>
    );
  }

  // Blur + dark tint on the next card visible behind the one being dragged,
  // so a user mid-swipe can't already see who's next before they've actually
  // committed to the swipe.
  //
  // Earlier version revealed progressively based on drag distance vs.
  // minSwipeDistance (screenWidth * 0.25, capped 120px) - but that's the
  // distance that merely REGISTERS a swipe as valid on release, not how far
  // people actually drag before letting go. A real drag routinely travels
  // 200-300px+ while the finger is still down, well past that ~100px mark,
  // so the old formula saturated to "fully revealed" while the user was
  // still barely a third of the way across the screen, still holding -
  // exactly the "reveals everything mid-swipe" bug reported.
  //
  // Fixed: no distance-based reveal during the hold at all. Fully
  // blurred+dark for the entire drag, no matter how far, and it only clears
  // the instant the swipe actually completes (finger lifts past threshold,
  // exitingCard fires and the card starts flying away) - "hidden until the
  // swipe goes completely through," exactly as asked. A drag that doesn't
  // clear the threshold and springs back never reveals it at all.
  //
  // CSS blur is a real GPU cost on low-end Android WebViews (same reasoning
  // DominantColorImageBg already applies to its own backdrop blur) - capped
  // lower there. Opacity does most of the actual hiding work everywhere and
  // is essentially free on any device, so it isn't reduced by platform.
  const NEXT_CARD_MAX_BLUR_PX = 15; // same on iOS and Android (the blur is static now, so it costs nothing per frame)
  const NEXT_CARD_MAX_DARK_OPACITY = 0.3;
  const nextCardRevealProgress = exitingCard ? 1 : 0;
  const nextCardBlurPx = NEXT_CARD_MAX_BLUR_PX * (1 - nextCardRevealProgress);
  const nextCardDarkOpacity = NEXT_CARD_MAX_DARK_OPACITY * (1 - nextCardRevealProgress);

  // Simple card transform for smooth dragging - use translate3d for GPU acceleration
  const cardTransform = (() => {
    if (exitingCard && exitDirection) {
      // Card shrinks away as it flies off — reads as receding into the distance, not zooming in
      return exitTransform(exitDirection, window.innerWidth, window.innerHeight);
    }
    // At rest AND mid-drag: the card follows the finger via the direct DOM write in
    // handleTouchMove. Keeping this constant while dragging stops React from
    // committing a stale (throttled) offset on top of it, which made the card jitter.
    return CARD_REST_TRANSFORM;
  })();

  // Bottom corners stay rounded at all times for a clean, finished edge against the nav below;
  // the top stays flush with the header while resting, and the moment the card is picked up
  // (dragging) or flung away, all four corners round in like a card lifting off the stack.
  const cardIsLifted = swipeUI.isDragging || exitingCard;
  const cardCornerRadius = cardIsLifted ? '26px' : '0px 0px 22px 22px';



  return (
    <>
      <div className={`discover-container h-full w-full relative overflow-hidden${(freshReveal || sawSkeletonRef.current) ? ' dl-first-card-in' : ''}`}
           style={{
             touchAction: 'pan-y', // allow vertical scrolling, prevent horizontal scroll-from-browser during horizontal swipes
             overscrollBehavior: 'contain',
             userSelect: 'none',
             WebkitUserSelect: 'none',
             WebkitTouchCallout: 'none'
           }}>

      {/* For You / Double Date / Astrology + filters - portaled, see
          DiscoverTopBar for why. Pushes MatchCard's own slide dots down to
          clear it (see the top offset on those dots in MatchCard.tsx). */}
      <DiscoverTopBar
        isActiveTab={isActiveTab}
        activeCategory={discoverCategory}
        onCategoryChange={setDiscoverCategory}
        onFilterClick={() => setShowFiltersModal(true)}
      />
      {currentUser && filtersModalMounted && (
        <React.Suspense fallback={null}>
          <DiscoverFiltersModal
            isOpen={showFiltersModal}
            onClose={() => setShowFiltersModal(false)}
            currentUser={currentUser}
            isPremium={premiumActive}
            onUpgradeClick={() => openPremiumUpgrade()}
            onNavigateToProfileSection={onNavigateToProfileSection}
          />
        </React.Suspense>
      )}

      {/* Double Date / Astrology are placeholders for now - a "coming soon"
          cover instead of the real deck, rather than the tap silently doing
          nothing. Plain overlay (not portaled): only needs to sit above the
          card within discover-container, not above the global header. */}
      {/* Only Double Date is still a placeholder - Sign Match is a real,
          working filter on the same deck (see narrowForCategory),
          so it must NOT be covered by this "coming soon" overlay. This used
          to read `discoverCategory !== 'mine'`, which caught signMatch too
          and silently hid the real filtered deck behind this screen
          whenever it had any results. */}
      {discoverCategory === 'doubleDate' && (
        <div className="absolute inset-0 z-[400] flex flex-col items-center justify-center gap-3 bg-black px-8 text-center">
          <span className="text-4xl">👯</span>
          <h3 className="text-lg font-bold text-white">Double Date</h3>
          <p className="text-sm text-gray-400 max-w-xs">Coming soon.</p>
          <Button variant="primary" size="sm" className="mt-2"
            type="button"
            onClick={() => setDiscoverCategory('mine')}
           
          >
            Back to For Me
          </Button>
        </div>
      )}

      {/* --- Swipe Guide Popup for New Users --- */}
      {swipeGuideOverlay}

  <div className="flex-1 relative overflow-hidden" style={{
    height: '100%',
    // Match the parent's real height exactly - never a vh-based calc here. On mobile,
    // discover-container switches to 100dvh (the dynamic viewport, which shrinks when
    // the browser's URL bar is showing), but a static `100vh` calc on this child does
    // NOT track that - it stays pinned to the larger static viewport. That mismatch
    // (which can be much more than the ~33px it was on desktop, depending on how much
    // of the screen the URL bar takes) forced this div taller than its own parent, and
    // with justify-content: flex-end below, silently shoved the swipe card down and
    // clipped its bottom edge against this div's own overflow-hidden. The old separate
    // info-area masked this by transform-shifting itself up 160px regardless of where
    // it actually landed; the caption now lives pinned inside the photo box itself, so
    // it's directly exposed to this and needs to never exceed its parent, full stop.
    minHeight: '100%',
    display: 'flex',
    flexDirection: 'column',
    justifyContent: 'flex-end',
    paddingBottom: 0
  }}>
        {/* The card waiting behind: same photo layout as the front card, resting smaller + blurred, growing and
            sharpening as the front card flies away (see NextCardPreview). */}
        {nextMatch && !isAd(nextMatch) && (
          <NextCardPreview
            key={nextMatch.id}
            name={{ first: nextMatch.first_name || '', last: nextMatch.last_name || '' }}
            imageUrl={nextMatchImages[0]}
            heroSlide={nextMatch && Array.isArray(userImages[nextMatch.id]) && userImages[nextMatch.id].length === 0 ? heroPreviewFor(nextMatch as { id: string }) : undefined}
            blobUrls={preloadedBlobImages[nextMatch.id]}
            getOptimizedUrl={getOptimizedUrl}
            userBackgroundColor="#000"
            revealed={exitingCard}
            dragging={swipeUI.isDragging}
            blurPx={nextCardBlurPx}
            darkOpacity={nextCardDarkOpacity}
            durationMs={CARD_EXIT_MS}
          />
        )}

        {/* ...existing code... */}
        <div
          ref={cardElRef}
          className={`profile-info-layout ${showMoreInfo ? 'is-expanded' : ''} h-full w-full relative z-10`}
          style={{
            // Only `transform` is ever animated here. Corner radius and shadow
            // still change when the card is picked up/released, but instantly:
            // animating them forced the full-screen card (photo included) to be
            // re-drawn on every frame of the fly-off/spring-back, which on
            // Android measured as 16% janky frames with 130ms hitches, vs ~5%
            // and a steady 60fps once only the transform animated.
            transform: cardTransform,
            transformOrigin: 'center center',
            transition: exitingCard
              ? `transform ${CARD_EXIT_MS}ms ${CARD_EXIT_EASE}` // Same curve as the imperative fly-off
              : swipeUI.isDragging
                ? 'none' // transform tracks the finger instantly
                : 'transform 0.45s cubic-bezier(0.22, 1, 0.36, 1)', // Springy snap-back
            willChange: 'transform',
            borderRadius: cardCornerRadius,
            overflow: 'hidden',
            // No box-shadow: it was painted into this full-screen layer, so every
            // change inside the card mid-drag (heart/X overlay, outline) re-drew
            // the shadow and the whole photo with it - measured as the main
            // source of drag jank on Android. On the black background it was
            // barely visible anyway.
          }}
        >
          {/* Outline — a soft pink hairline at rest (light brand tint, keeps the card calm),
              turning full pink only while dragging. */}
          <div
            aria-hidden="true"
            className="absolute inset-0 pointer-events-none transition-opacity duration-200"
            style={{
              border: swipeUI.isDragging
                ? '1.5px solid rgba(236,72,153,0.95)'
                : '1px solid rgba(244,114,182,0.3)',
              borderRadius: cardCornerRadius,
              zIndex: 30,
              // Own GPU layer: changing this outline mid-drag must not repaint the photo.
              willChange: 'transform',
            }}
          />
          {/* Image area - flexible height that fills remaining space */}
          <div
            className="profile-info-photo discover-image-area cursor-pointer select-none relative overflow-hidden"
            style={{
              // Collapsed: absolutely positioned to the parent's exact box (inset 0),
              // not a flex-grow child. flex-basis/flex-grow still ultimately depend on
              // the browser resolving this element's own intrinsic/content size at some
              // point in the algorithm - on iOS Safari a tall photo could still win that
              // fight and force this box (and the parent) taller than intended, no matter
              // how many flex-basis/min-height overrides are stacked on top. Absolute
              // positioning removes that possibility entirely: this box is always exactly
              // the size of its (already real-height) `relative` parent, full stop,
              // regardless of what's rendered inside it.
              // Expanded: the shared grid owns the exact 58/42 split. Do not add a
              // percentage max-height here: that percentage would be applied again
              // inside the already-58% grid row, shrinking the photo a second time and
              // leaving the large empty band that previously appeared above details.
              // The outer discover-container above is 'pan-y' so the expanded info
              // panel further down can still scroll natively, but THIS specific element
              // fully drives its own dragging in both axes via JS (handleTouchMove sets
              // both dragOffset and dragOffsetY off a transform - see getCardTransform).
              // Left at 'pan-y' (inherited), the browser's own native vertical pan
              // gesture recognizer can engage on the same touch at the same time as the
              // JS handlers, fighting the manual transform for any touch with even a
              // slight vertical component (i.e. nearly every real swipe) - this is what
              // shows up as swipe jank/glitching, especially on Android Chrome, which is
              // more aggressive about honoring touch-action for native scroll
              // optimization. 'none' hands full control to the JS handlers with nothing
              // to fight.
              touchAction: 'none',
            }}
            {...cardSwipeHandlers}
            onClick={handleImageAreaClick}
          >
            {/* Like (heart, right swipe) and Pass (X, left swipe) stamps. Always mounted and
                driven straight on the DOM by useCardSwipe (opacity + scale + tilt follow the
                finger every frame), so they grow smoothly with the drag instead of stepping. */}
            <div aria-hidden="true" className="absolute inset-0 z-20 flex items-start justify-start pl-10 pointer-events-none" style={{ paddingTop: '35%' }}>
              <div ref={likeStampRef} className="relative" style={{ opacity: 0, willChange: 'transform, opacity', transition: 'none' }}>
                {/* Second, softer heart offset behind for a fuller "double love" burst */}
                <Heart
                  className="w-20 h-20 absolute -top-2 -left-2 opacity-50"
                  style={{ color: '#ef4444', fill: '#ef4444', filter: 'drop-shadow(0 6px 16px rgba(0,0,0,0.3))' }}
                />
                <Heart
                  className="w-20 h-20 relative"
                  style={{ color: '#dc2626', fill: '#dc2626', filter: 'drop-shadow(0 6px 16px rgba(0,0,0,0.35))' }}
                />
              </div>
            </div>
            <div aria-hidden="true" className="absolute inset-0 z-20 flex items-start justify-end pr-10 pointer-events-none" style={{ paddingTop: '35%' }}>
              <div ref={passStampRef} style={{ opacity: 0, willChange: 'transform, opacity', transition: 'none' }}>
                <X
                  className="w-28 h-28"
                  strokeWidth={3}
                  style={{ color: '#ffffff', filter: 'drop-shadow(0 6px 16px rgba(0,0,0,0.35))' }}
                />
              </div>
            </div>
            {/* Render MatchCard for image/swipe area */}
            {currentMatch && !isAd(currentMatch) && (
              <MatchCard
                match={currentMatchWithCaptions || currentMatch}
                imageIndex={imageIndex}
                showMoreInfo={showMoreInfo}
                isPremium={premiumActive}
                userImages={currentMatchImages}
                preloadedBlobImages={preloadedBlobImages[currentMatch.id]} // ⭐ Instant image rendering
                preferredLanguageName={userLanguages[currentMatch.id]} // ⭐ No DB call needed
                currentUserLatitude={currentUser.latitude}
                currentUserLongitude={currentUser.longitude}
                onImageClick={handleImageAreaClick}
                onToggleInfo={() => setShowMoreInfo(!showMoreInfo)}
                onImageIndexChange={(currentIdx: number, totalImages: number) => {
                  // ⭐ SMART PROGRESSIVE LOADING: Load more images as user slides through them
                  if (!currentMatch || isAd(currentMatch)) return;
                  
                  const allImages = userImagesRef.current[currentMatch.id] || [];
                  const hasMoreImages = allImages.length > totalImages;
                  
                  // If user is at image 2 or later, and there are more images to load, preload them
                  if (currentIdx >= 1 && hasMoreImages) {
                    const remainingImages = allImages.slice(totalImages);
                    if (remainingImages.length > 0) {
                      // Load next batch of images with medium priority
                      preloadImages(remainingImages.slice(0, 3), 'medium');
                    }
                  }
                }}
                calculateAge={calculateAge}
                calculateDistance={calculateDistance}
                swipeDirection={swipeUI.swipeDirection}
                swipeDistance={swipeUI.swipeDistance}
                isVerified={!!currentMatch.is_verified}
                isSwipeAreaOnly={true} // Render only swipeable image area
                isDetailsAreaOnly={false}
                getOptimizedUrl={getOptimizedUrl}
                preCalculatedDistance={userDistances[currentMatch.id]}
                isActiveTab={isActiveTab}
                onReportModalOpenChange={(isOpen) => { isReportModalOpenRef.current = isOpen; }}
                onUserBlocked={(blockedId) => {
                  // Defensive: prefer looking the blocked profile up fresh in
                  // the deck rather than assuming currentMatch is still the
                  // same one (the report modal pauses swiping while open, so
                  // in practice it always is, but this doesn't depend on it).
                  const blockedMatch = potentialMatches.find((m) => !isAd(m) && m.id === blockedId) as PotentialMatch | undefined;
                  moveToNext(blockedMatch || currentMatch);
                }}
              />
            )}
          </div>

          {/* Expanded details - plain black panel below the photo, same relationship
              (and the same simple flex-1 sizing) as Liked Me's and the profile
              preview's own expanded panel: the photo is a fixed 58% (see
              discover-image-area above), this is just the ordinary flex-1
              sibling taking the remaining space - no vh caps, no nested
              wrapper/filler divs fighting each other, so all three screens
              now open to the exact same proportion. */}
            <div
              className="profile-info-panel discover-info-area relative z-20 overflow-y-auto bg-black scrollbar-hide"
              aria-hidden={!showMoreInfo}
              style={{
                minHeight: 0,
                // Overlaps the photo by a hair as extra insurance against subpixel
                // rounding - same fix as the profile preview's expanded panel.
                marginTop: '-2px',
                WebkitOverflowScrolling: 'touch',
              }}
              ref={contentRef}
            >
              <div>
                {/* Render MatchCard details area */}
                {currentMatch && !isAd(currentMatch) && (
                  <MatchCard
                    match={currentMatchWithCaptions || currentMatch}
                    imageIndex={imageIndex}
                    showMoreInfo={showMoreInfo}
                    isPremium={premiumActive}
                    userImages={currentMatchImages}
                    preloadedBlobImages={preloadedBlobImages[currentMatch.id]}
                    preferredLanguageName={userLanguages[currentMatch.id]}
                    currentUserLatitude={currentUser.latitude}
                    currentUserLongitude={currentUser.longitude}
                    onImageClick={handleImageAreaClick}
                    onToggleInfo={() => setShowMoreInfo(!showMoreInfo)}
                    calculateAge={calculateAge}
                    calculateDistance={calculateDistance}
                    swipeDirection={swipeUI.swipeDirection}
                    swipeDistance={swipeUI.swipeDistance}
                    isDragging={swipeUI.isDragging}
                    isVerified={!!currentMatch.is_verified}
                    isSwipeAreaOnly={false}
                    isDetailsAreaOnly={true} // Render only details/info area
                    getOptimizedUrl={getOptimizedUrl}
                    preCalculatedDistance={userDistances[currentMatch.id]}
                    currentUserAdinkraSymbols={oneSign(currentUser.adinkra_symbols)}
                  />
                )}
              </div>
            </div>
        </div>
        {/* Loading more indicator */}
  {/* Loading more indicator removed for professional background loading */}
        {/* ...existing code... */}
        <SwipeButtons
          onReverse={handleReverse}
          canReverse={dailyUndoLimit === Number.POSITIVE_INFINITY ? true : passedUsers.length > 0}
          reversesLeft={dailyUndoLimit === Number.POSITIVE_INFINITY ? undefined : Math.max(0, dailyUndoLimit - reverseUsageToday)}
          isPremium={premiumActive}
          hidden={showMoreInfo}
        />
      </div>
      </div>

      {/* The free-trial pitch is a coordinator popup (src/popups/registry.tsx), never an inline banner here,
          so users never see two different trial prompts at once. */}
    </>
  );
}

export default React.memo(DiscoverPage);
 
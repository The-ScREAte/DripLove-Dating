import { supabase } from '@/integrations/supabase/client';
import { PushNotifications, Token, PushNotificationSchema, ActionPerformed } from '@capacitor/push-notifications';
import { FirebaseMessaging } from '@capacitor-firebase/messaging';
import { Capacitor, PluginListenerHandle } from '@capacitor/core';
import { RealtimeChannel } from '@supabase/supabase-js';

import { uniqueTopic } from '@/utils/realtime';
import { thumbnailUrlFor } from '@/utils/photoThumbnails';
import { CHAT_ONLINE_WINDOW_MS, isRecentlyOnline } from '@/utils/onlineStatus';
import { haptic, playSfx } from '@/lib/feel';
import { areOffersEnabled, bannerGroupFor, ensureNotificationPrefs, isNotificationGroupEnabled, isOfferNotification } from '@/services/notificationPrefs';
import { readPushStatus } from '@/services/pushPermission';
export interface NotificationPayload {
  title: string;
  body: string;
  data?: Record<string, string | number | boolean>;
  userId?: string;
  type?: 'match' | 'message' | 'like' | 'system' | 'admin' | 'image_rejected';
  /** Optional - send-push-notification infers it from `type` when absent. (A stored row can carry any server category.) */
  category?: string;
  kind?: string;
}

interface RealtimeNotification {
  id: string;
  user_id: string;
  title: string;
  message: string;
  type: string;
  /** What the server filed it under (the same two fields the member's notification choices are decided by). */
  category?: string | null;
  kind?: string | null;
  is_read: boolean;
  created_at: string;
  related_user_id?: string | null;
  data?: unknown;
}

// Push data values are strings, so a missing id used to arrive as the text "null" (a Break the ice push once
// carried chatId "null" and opened a conversation that doesn't exist). Those count as absent.
const ID_KEYS = ['chatId', 'matchId', 'profileId', 'suggestionId', 'senderId'];
const dropEmptyIds = (input: Record<string, unknown>): Record<string, unknown> => {
  let out = input;
  for (const k of ID_KEYS) {
    const v = input[k];
    if (v === null || v === '' || v === 'null' || v === 'undefined') {
      if (out === input) out = { ...input };
      delete out[k];
    }
  }
  return out;
};

const normalizeNotificationData = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== 'object') return {};
  const input = value as Record<string, unknown>;
  const nested = input.data;
  if (typeof nested === 'string') {
    try {
      const parsed = JSON.parse(nested);
      if (parsed && typeof parsed === 'object') return dropEmptyIds({ ...input, ...(parsed as Record<string, unknown>) });
    } catch {
      // Keep the original native payload when a provider sends a plain string.
    }
  }
  return dropEmptyIds(input);
};

// Where every notification tap/click goes - ONE table, used by the OS
// notification tap, the in-app toast click and (when the app is already
// running) MainApp's in-app navigation, so the three can never disagree.
//   message -> that exact conversation in Chat (the Chat list if it isn't known)
//   match   -> that new conversation (the Chat list if the push didn't say which)
//   like    -> Liked Me
//   image_rejected -> Profile
//   action open_circle_profile -> that person's profile inside Circle
//   action open_chat / open_liked / open_profile / open_circle -> that tab
//     (scheduled messages choose where a tap goes - see scheduled_broadcasts.tap_action)
//   action open_boost -> Discover (+ the boost sheet when a boost can be started)
//   action open_games -> the Games hub (/games is its own top-level route,
//     not a tab on "/" like everything else here - see navigateFromNotification
//     and MainApp's nav handler for how a plain URL change alone isn't enough
//     to move a mounted app there)
//   anything else -> Discover, never Chat by default
export const resolveNotificationRoute = (
  type: string | undefined,
  rawData: Record<string, unknown> | undefined
): string => {
  const data = rawData ? dropEmptyIds(rawData) : rawData;
  // showStreakBanner (set only by the streak-reminder push, never the
  // streak-broken one - current_streak is 0 by then, nothing to celebrate)
  // needs to survive as a query param, same as circle/chat's ids below, so a
  // cold start can still show the progress banner instead of just landing
  // silently on Discover.
  if (data?.action === 'open_discover' && data?.showStreakBanner) return '/?tab=dripcheck&showStreak=1';
  if (data?.action === 'open_discover') return '/';
  if (data?.action === 'open_boost') return '/?tab=dripcheck&boost=1';
  // A smart suggestion: Premium -> that profile (sent as open_circle_profile); free -> the locked teaser
  if (data?.action === 'open_suggestion' && data?.suggestionId) return `/?tab=dripcheck&suggestion=${data.suggestionId}`;
  if (data?.action === 'open_games') return '/games';
  // Offer pushes: the Premium page / the invite card (lives on the Profile tab) instead of dropping on Discover
  if (data?.action === 'open_premium') return '/?tab=dripcheck&premium_offer=1';
  if (data?.action === 'open_invite') return '/?tab=profile';
  if (data?.action === 'open_circle_profile' && data?.profileId) {
    return `/?tab=circle&circleUserId=${data.profileId}`;
  }
  // A nudge about ONE match ("Say hi to Kayla") carries that conversation's id: open exactly that chat. Pushes that name
  // no conversation (scheduled campaigns, the grouped "3 new matches" nudge) still open the chat list.
  if (data?.action === 'open_chat') {
    const chatId = data?.chatId ?? data?.matchId;
    return chatId ? `/?tab=chat&matchId=${chatId}` : '/?tab=chat';
  }
  if (data?.action === 'open_icebreakers') return '/?tab=chat';
  if (data?.action === 'open_liked' || data?.action === 'open_liked_me') return '/?tab=liked';
  if (data?.action === 'open_profile') return '/?tab=profile';
  if (data?.action === 'open_circle') return '/?tab=circle';
  if (type === 'message') return data?.chatId ? `/?tab=chat&matchId=${data.chatId}` : '/?tab=chat';
  if (type === 'match') return data?.matchId ? `/?tab=chat&matchId=${data.matchId}` : '/?tab=chat';
  if (type === 'like') return '/?tab=liked';
  if (type === 'image_rejected') return '/?tab=profile';
  return '/';
};

// When the app is already running, MainApp registers a handler here so a tap
// switches tabs in place instead of hard-reloading the whole SPA (the reload
// was slow and raced with MainApp's own duplicate tap listener, which is why
// "Recommended for you" taps kept landing on Chat). Falls back to a real
// navigation when nothing is mounted to handle it.
export type NotificationNavHandler = (
  type: string | undefined,
  data: Record<string, unknown> | undefined
) => void;

let inAppNavHandler: NotificationNavHandler | null = null;
let pendingNavigation: { type?: string; data: Record<string, unknown> } | null = null;

export const setNotificationNavHandler = (handler: NotificationNavHandler | null): void => {
  inAppNavHandler = handler;
  if (handler && pendingNavigation) {
    const pending = pendingNavigation;
    pendingNavigation = null;
    handler(pending.type, pending.data);
  }
};

const navigateFromNotification = (
  type: string | undefined,
  data: Record<string, unknown> | undefined
): void => {
  const normalized = normalizeNotificationData(data);
  const resolvedType = type || (typeof normalized.type === 'string' ? normalized.type : undefined);

  // Write the destination into the URL FIRST, always - not just when no
  // handler is mounted. The handler applies navigation as React state only
  // (active tab + deep-link id), and on a cold start that state does not
  // survive: Index flips `loading` immediately after MainApp's first mount,
  // which unmounts and remounts MainApp, throwing away whatever the handler
  // just set. The remounted instance then falls back to its default tab,
  // which is why every deep-linked notification was landing on Discover.
  // The URL is the one thing that does survive that remount - MainApp reads
  // tab/matchId/circleUserId back out of it on mount - so setting it here
  // makes the destination durable no matter when the remount lands.
  const route = resolveNotificationRoute(resolvedType, normalized);

  // The same tap can arrive more than once - from either push plugin's tap
  // event and, on Android, from MainActivity, which routes the intent itself
  // (it has to, for notifications it builds while the app is open). If a
  // second copy lands after the screen already used the first, it would open
  // the same chat or profile again. Every path stamps the route it applied; a
  // repeat of the same route within 2.5 seconds is the same tap and is
  // skipped (kept short so a real second tap by the person still works).
  const marker = (window as unknown as { __dlNotificationRoute?: { route: string; at: number } }).__dlNotificationRoute;
  if (marker && marker.route === route && Date.now() - marker.at < 2500) return;
  (window as unknown as { __dlNotificationRoute?: { route: string; at: number } }).__dlNotificationRoute = {
    route,
    at: Date.now(),
  };

  // Another top-level screen may be showing - Games, a policy page - where
  // the main app isn't mounted at all, so neither the in-app handler nor a
  // quiet address change reaches anything: the tap used to leave you on
  // Games. Tell the router the address changed (popstate) and it renders the
  // destination; MainApp, when that's "/", reads the tab and ids from the
  // address as it mounts.
  const destinationPath = route.split('?')[0] || '/';
  const leavingScreen = window.location.pathname !== destinationPath;
  if (route !== '/' || leavingScreen) window.history.replaceState({}, '', route);

  if (leavingScreen) {
    window.dispatchEvent(new PopStateEvent('popstate'));
    pendingNavigation = destinationPath === '/' ? { type: resolvedType, data: normalized } : null;
    return;
  }

  if (inAppNavHandler) {
    inAppNavHandler(resolvedType, normalized);
    return;
  }
  pendingNavigation = { type: resolvedType, data: normalized };
};

// The conversation on screen right now (set by ChatPage). A banner for a message in it would only cover the chat.
let openConversationId: string | null = null;
export const setOpenConversation = (matchId: string | null): void => {
  openConversationId = matchId;
};

// The same event can reach the app twice while it's open - the push itself (foreground) and the in-app row
// written for it (realtime), or the push's row plus the chat trigger's "New message" row. One banner per event:
// keyed by the notification id, and for messages by the conversation, for a few seconds.
const recentBanners = new Map<string, number>();
const BANNER_DEDUPE_MS = 15_000;
export const isRepeatBanner = (type: string | undefined, data: Record<string, unknown> | undefined): boolean => {
  const now = Date.now();
  for (const [k, at] of recentBanners) if (now - at > BANNER_DEDUPE_MS) recentBanners.delete(k);
  const keys: string[] = [];
  if (typeof data?.notificationId === 'string' && data.notificationId) keys.push(`id:${data.notificationId}`);
  if (type === 'message' && typeof data?.chatId === 'string' && data.chatId) keys.push(`chat:${data.chatId}`);
  if (keys.length === 0) return false;
  const repeat = keys.some((k) => recentBanners.has(k));
  keys.forEach((k) => recentBanners.set(k, now));
  return repeat;
};

// ---- The in-app banner -------------------------------------------------------------------------------
// One small dark card at the top (below the notch / status bar): the person's photo when the notification
// is about someone, otherwise a brand icon; a title line and a short body. It slides in, stays 5 seconds
// (longer while a finger is on it), and can be flicked up or to either side. Only one is on screen at a
// time - a newer one replaces it. transform/opacity only; no blur (cheap on low-end Android).

const PLAIN_MESSAGE_WAIT_MS = 1800;
const BANNER_VISIBLE_MS = 5000;

/** The chat trigger's generic row ("New message" / "Kayly sent you a message"), as opposed to the push's own. */
const isPlainMessageRow = (title: string | undefined, data: Record<string, unknown>): boolean =>
  title === 'New message' && !data.imageUrl;

type BannerIcon = 'chat' | 'heart' | 'bolt' | 'game' | 'photo' | 'spark';

const bannerIconFor = (type: string | undefined, data: Record<string, unknown>): BannerIcon => {
  const action = String(data.action ?? '');
  if (action === 'open_boost') return 'bolt';
  if (action === 'open_games') return 'game';
  if (action === 'open_liked' || action === 'open_liked_me' || type === 'like' || type === 'match') return 'heart';
  if (action === 'open_chat' || type === 'message') return 'chat';
  if (type === 'image_rejected') return 'photo';
  return 'spark';
};

// 24x24 outline icons (constant markup - never built from notification text).
const BANNER_ICON_PATHS: Record<BannerIcon, string> = {
  chat: 'M21 11.5a8.4 8.4 0 0 1-9 8.4 9.4 9.4 0 0 1-3.6-.7L3 21l1.6-4.4A8 8 0 0 1 3 11.5 8.6 8.6 0 0 1 12 3a8.6 8.6 0 0 1 9 8.5z',
  heart: 'M12 20.5s-7.5-4.6-9.3-9.1C1.5 8.3 3.4 4.5 7 4.5c2.1 0 3.6 1.2 5 3 1.4-1.8 2.9-3 5-3 3.6 0 5.5 3.8 4.3 6.9-1.8 4.5-9.3 9.1-9.3 9.1z',
  bolt: 'M13 2 4 14h7l-1 8 9-12h-7l1-8z',
  game: 'M6 11h4M8 9v4M15 12h.01M18 10h.01M17.3 5H6.7a4 4 0 0 0-3.9 3.2l-1 5.3A3 3 0 0 0 6.6 16l2.4-2.5h6l2.4 2.5a3 3 0 0 0 4.8-2.5l-1-5.3A4 4 0 0 0 17.3 5z',
  photo: 'M4 5h16a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1zm4.5 5.5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3zM21 15l-5-5-11 9',
  spark: 'M12 3l1.9 5.6L19.5 10l-5.6 1.9L12 17.5l-1.9-5.6L4.5 10l5.6-1.4L12 3z',
};

const reducedMotion = (): boolean => {
  try {
    return document.documentElement.getAttribute('data-motion') === 'reduced'
      || window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
};

let activeBanner: { el: HTMLElement; dismiss: (how?: 'up' | 'left' | 'right' | 'fade') => void } | null = null;

const BRAND_HEART = '/driplove-heart.png';
const RING = 2;

/**
 * The banner's picture: the person's photo in a pink-to-purple ring (with a green dot when they are active right now), or
 * the DripLove heart when the notification is not about a person. `setActive` is called when presence is known.
 */
const bannerLeading = (type: string | undefined, data: Record<string, unknown>): { el: HTMLElement; setActive: (on: boolean) => void } => {
  const size = 52;
  const wrap = document.createElement('div');
  Object.assign(wrap.style, { position: 'relative', width: `${size}px`, height: `${size}px`, flex: '0 0 auto' });

  const ring = document.createElement('div');
  Object.assign(ring.style, {
    width: '100%', height: '100%', borderRadius: '50%', boxSizing: 'border-box', padding: `${RING}px`,
    background: 'linear-gradient(135deg, #f472b6 0%, #ec4899 45%, #a855f7 100%)',
  });
  const face = document.createElement('div');
  Object.assign(face.style, {
    width: '100%', height: '100%', borderRadius: '50%', overflow: 'hidden', boxSizing: 'border-box',
    border: '2px solid #14111a', background: '#241a2e', display: 'flex', alignItems: 'center', justifyContent: 'center',
  });
  ring.appendChild(face);
  wrap.appendChild(ring);

  // green "active now" dot: top-left, on the photo's ring
  const dot = document.createElement('span');
  Object.assign(dot.style, {
    position: 'absolute', left: '-1px', top: '-1px', width: '15px', height: '15px', borderRadius: '50%',
    background: '#22c55e', border: '3px solid #14111a', boxSizing: 'border-box', display: 'none',
    boxShadow: '0 0 8px rgba(34, 197, 94, 0.6)',
  });
  dot.setAttribute('aria-hidden', 'true');
  wrap.appendChild(dot);
  const setActive = (on: boolean) => { dot.style.display = on ? 'block' : 'none'; };

  // the DripLove heart, small, attached to the photo's bottom-right corner (a person's photo only; the heart itself is the
  // picture when the notification is not about a person)
  const addLogoBadge = () => {
    const badge = document.createElement('span');
    Object.assign(badge.style, {
      position: 'absolute', right: '-3px', bottom: '-3px', width: '22px', height: '22px', borderRadius: '50%',
      background: '#14111a', border: '2px solid #14111a', boxSizing: 'border-box',
      display: 'flex', alignItems: 'center', justifyContent: 'center',
      boxShadow: '0 1px 4px rgba(0, 0, 0, 0.5)',
    });
    const heart = document.createElement('img');
    heart.alt = '';
    heart.src = BRAND_HEART;
    Object.assign(heart.style, { width: '14px', height: 'auto', display: 'block' });
    badge.appendChild(heart);
    wrap.appendChild(badge);
    return badge;
  };

  const brand = () => {
    face.replaceChildren();
    const img = document.createElement('img');
    img.alt = '';
    img.decoding = 'async';
    img.src = BRAND_HEART;
    Object.assign(img.style, { width: '30px', height: 'auto', display: 'block', filter: 'drop-shadow(0 1px 3px rgba(0,0,0,0.4))' });
    face.appendChild(img);
  };
  const glyph = (kind: BannerIcon) => {
    face.replaceChildren();
    face.style.background = 'linear-gradient(135deg, #ec4899 0%, #a855f7 100%)';
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', '22');
    svg.setAttribute('height', '22');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', '#fff');
    svg.setAttribute('stroke-width', '1.9');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', BANNER_ICON_PATHS[kind]);
    svg.appendChild(path);
    face.appendChild(svg);
  };
  const photo = typeof data.imageUrl === 'string' && /^https:\/\//.test(data.imageUrl) ? data.imageUrl : '';
  if (!photo) {
    const kind = bannerIconFor(type, data);
    // a boost, a game or a rejected photo keeps its own symbol; everything else wears the DripLove heart
    if (kind === 'bolt' || kind === 'game' || kind === 'photo') glyph(kind); else brand();
    return { el: wrap, setActive };
  }
  // The small copy of the photo first (a 52px circle never needs the full ~1024px photo), then the photo
  // itself (older uploads have no small copy), then the DripLove heart.
  const sources = [thumbnailUrlFor(photo), photo].filter(Boolean);
  const img = document.createElement('img');
  img.alt = '';
  img.decoding = 'async';
  Object.assign(img.style, {
    width: '100%', height: '100%', objectFit: 'cover', display: 'block', opacity: '0', transition: 'opacity 180ms ease-out',
  });
  img.onload = () => { img.style.opacity = '1'; }; // never a blank circle: the dark disc, then the photo fades in
  let i = 0;
  const badge = addLogoBadge();
  img.onerror = () => {
    i += 1;
    if (i < sources.length) img.src = sources[i];
    else { badge.remove(); brand(); }
  };
  img.src = sources[0];
  face.appendChild(img);
  return { el: wrap, setActive };
};

/** Who the notification is from (for the "active now" dot), when it is about a person. */
const personIdOf = (data: Record<string, unknown>): string | null => {
  for (const k of ['senderId', 'relatedUserId', 'profileId', 'userId']) {
    const v = data[k];
    if (typeof v === 'string' && /^[0-9a-f-]{36}$/i.test(v)) return v;
  }
  return null;
};

/** A Boost push ("Your Boost is on", "Boost ended"): it is for when the app is closed - in the app, the Boost's launch
 *  animation and the timer at the top already say it, and a banner would sit on top of that timer. */
export const isBoostNotification = (data: Record<string, unknown> | undefined): boolean =>
  data?.action === 'open_boost' || /^boost/.test(String(data?.kind ?? ''));

/**
 * Only a message or a match is "from a person" in a way that shows their face. A like never does: who liked you is a
 * Premium feature, so no like-flavoured notification may reveal the liker's photo (the banner skips likes altogether,
 * and this is the second lock on the same door).
 */
export const wantsPersonPhoto = (type: string | undefined, data: Record<string, unknown>): boolean => {
  const action = String(data.action ?? '');
  if (action === 'open_liked' || action === 'open_liked_me' || type === 'like') return false;
  if (type === 'message' || type === 'match') return true;
  // The "say hi to Kayla" nudge about one match is a system notification that opens that exact chat: it is about a person
  // too. (Campaigns that merely open the chat list name nobody, so there is no photo to look up for them.)
  return action === 'open_chat' && Boolean(data.chatId ?? data.matchId);
};

const personPhotoCache = new Map<string, string>();
const PERSON_PHOTO_WAIT_MS = 700;

/**
 * The photo the banner should wear when the notification is about a person but its row did not carry one (the chat
 * trigger's own "New message" row, a match row, an older server): their approved main photo, same query as a chat
 * avatar. '' when it does not apply, when they have none, or when it takes longer than a moment - the banner then
 * shows the DripLove heart instead of making someone wait for it. Remembered per person for the session.
 */
export const bannerPersonPhoto = async (
  type: string | undefined,
  data: Record<string, unknown>,
  waitMs: number = PERSON_PHOTO_WAIT_MS,
): Promise<string> => {
  if (typeof data.imageUrl === 'string' && data.imageUrl) return '';
  if (!wantsPersonPhoto(type, data)) return '';
  const id = personIdOf(data);
  if (!id) return '';
  const known = personPhotoCache.get(id);
  if (known !== undefined) return known;
  const lookup = (async () => {
    try {
      const { data: row } = await supabase
        .from('user_images')
        .select('image_url')
        .eq('user_id', id)
        .eq('is_approved', true)
        .neq('image_order', -1)
        .order('image_order', { ascending: true })
        .limit(1)
        .maybeSingle();
      const url = (row as { image_url?: string | null } | null)?.image_url;
      const photo = typeof url === 'string' && /^https:\/\//.test(url) ? url : '';
      personPhotoCache.set(id, photo);
      return photo;
    } catch {
      return '';
    }
  })();
  const timeout = new Promise<string>((resolve) => window.setTimeout(() => resolve(''), waitMs));
  return Promise.race([lookup, timeout]);
};

/** Has the banner's small photo in the browser's cache before the banner appears, so it shows with its face on. Never
 *  waits longer than `waitMs`: a slow photo fades in after the banner instead of holding it back. */
const preloadBannerPhoto = (photo: string, waitMs = 500): Promise<void> =>
  new Promise((resolve) => {
    try {
      const img = new Image();
      img.onload = () => resolve();
      img.onerror = () => resolve();
      window.setTimeout(resolve, waitMs);
      img.src = thumbnailUrlFor(photo) || photo;
    } catch {
      resolve();
    }
  });

/** Shows the in-app banner. Exported for tests; the app calls it through showInAppNotification. */
export const showNotificationBanner = (
  payload: { title?: string; body?: string; type?: string; data?: Record<string, unknown> },
  onTap: () => void,
): HTMLElement | null => {
  if (typeof document === 'undefined' || !document.body) return null;
  const data = payload.data ?? {};
  const title = String(payload.title ?? '').trim();
  const body = String(payload.body ?? '').trim();
  if (!title && !body) return null;
  activeBanner?.dismiss('fade');

  const still = reducedMotion();
  const wrap = document.createElement('div');
  wrap.setAttribute('role', 'status');
  wrap.setAttribute('aria-live', 'polite');
  wrap.dataset.dlBanner = '1';
  Object.assign(wrap.style, {
    position: 'fixed', left: '0', right: '0', top: '0', zIndex: '2147483000', pointerEvents: 'none',
    display: 'flex', justifyContent: 'center',
    padding: 'calc(env(safe-area-inset-top, 0px) + 8px) 10px 0',
  });

  const card = document.createElement('div');
  card.tabIndex = 0;
  Object.assign(card.style, {
    pointerEvents: 'auto', touchAction: 'none', userSelect: 'none', WebkitUserSelect: 'none', cursor: 'pointer',
    width: '100%', maxWidth: '440px', boxSizing: 'border-box',
    display: 'flex', alignItems: 'center', gap: '13px', padding: '11px 16px 11px 11px',
    borderRadius: '24px', background: 'linear-gradient(135deg, #1d1425 0%, #14111a 100%)', color: '#fff',
    border: '1px solid rgba(236, 72, 153, 0.32)',
    boxShadow: '0 16px 40px rgba(0, 0, 0, 0.55), 0 6px 26px rgba(236, 72, 153, 0.20), inset 0 1px 0 rgba(255, 255, 255, 0.05)',
    transform: still ? 'none' : 'translateY(calc(-100% - 24px))', opacity: '0',
    transition: still ? 'opacity 160ms linear' : 'transform 340ms cubic-bezier(0.2, 0.9, 0.25, 1), opacity 220ms ease-out',
    willChange: 'transform, opacity',
    fontFamily: 'inherit',
  });

  const text = document.createElement('div');
  Object.assign(text.style, { minWidth: '0', flex: '1 1 auto' });

  const titleEl = document.createElement('div');
  titleEl.textContent = title || body;
  Object.assign(titleEl.style, {
    fontSize: '15.5px', fontWeight: '700', lineHeight: '20px', letterSpacing: '-0.01em',
    whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
  });
  text.appendChild(titleEl);
  if (title && body) {
    const bodyEl = document.createElement('div');
    bodyEl.textContent = body;
    Object.assign(bodyEl.style, {
      fontSize: '13.5px', lineHeight: '18px', color: 'rgba(255, 255, 255, 0.78)', marginTop: '2px',
      display: '-webkit-box', WebkitLineClamp: '2', WebkitBoxOrient: 'vertical', overflow: 'hidden', whiteSpace: 'normal',
    });
    text.appendChild(bodyEl);
  }
  const leading = bannerLeading(payload.type, data);
  card.append(leading.el, text);

  // The green dot: only for notifications about a person, and only when their last activity was in the last few minutes.
  const personId = personIdOf(data);
  if (personId) {
    void (async () => {
      try {
        const { data: row } = await supabase.from('profiles').select('last_login_at').eq('id', personId).maybeSingle();
        const last = (row as { last_login_at?: string | null } | null)?.last_login_at;
        if (isRecentlyOnline(last, CHAT_ONLINE_WINDOW_MS)) leading.setActive(true);
      } catch {
        // presence is a nicety: the banner is complete without it
      }
    })();
  }
  wrap.appendChild(card);
  document.body.appendChild(wrap);

  let gone = false;
  let timer = 0;
  const remove = () => wrap.remove();
  const dismiss = (how: 'up' | 'left' | 'right' | 'fade' = 'up') => {
    if (gone) return;
    gone = true;
    window.clearTimeout(timer);
    if (activeBanner?.el === wrap) activeBanner = null;
    card.style.transition = still ? 'opacity 140ms linear' : 'transform 220ms ease-in, opacity 200ms ease-in';
    if (!still) {
      card.style.transform = how === 'left' ? 'translateX(-110%)' : how === 'right' ? 'translateX(110%)'
        : how === 'fade' ? 'translateY(-8px) scale(0.98)' : 'translateY(calc(-100% - 24px))';
    }
    card.style.opacity = '0';
    window.setTimeout(remove, 240);
  };
  const arm = (ms: number) => {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => dismiss('up'), ms);
  };
  activeBanner = { el: wrap, dismiss };

  requestAnimationFrame(() => requestAnimationFrame(() => {
    if (gone) return;
    card.style.transform = still ? 'none' : 'translateY(0)';
    card.style.opacity = '1';
  }));
  // a soft sound and a light tap as it lands (both respect the member's sound / haptics settings)
  playSfx(payload.type === 'match' ? 'pop' : 'receive');
  haptic('light');
  arm(BANNER_VISIBLE_MS);

  // Drag: up to put it away, sideways to flick it off; a still tap opens it.
  let startX = 0;
  let startY = 0;
  let dx = 0;
  let dy = 0;
  let pressed = false;
  let moved = false;
  card.addEventListener('pointerdown', (e) => {
    pressed = true;
    moved = false;
    startX = e.clientX;
    startY = e.clientY;
    dx = 0;
    dy = 0;
    window.clearTimeout(timer);
    card.style.transition = 'none';
    try { card.setPointerCapture(e.pointerId); } catch { /* not supported */ }
  });
  card.addEventListener('pointermove', (e) => {
    if (!pressed || gone) return;
    dx = e.clientX - startX;
    dy = e.clientY - startY;
    if (Math.abs(dx) > 6 || Math.abs(dy) > 6) moved = true;
    if (!moved || still) return;
    const horizontal = Math.abs(dx) > Math.abs(dy);
    // Downwards it only gives a little (rubber band); up and sideways it follows the finger.
    const x = horizontal ? dx : 0;
    const y = horizontal ? 0 : dy < 0 ? dy : dy / 4;
    card.style.transform = `translate(${x}px, ${y}px)`;
    card.style.opacity = String(Math.max(0.2, 1 - (horizontal ? Math.abs(dx) / 260 : Math.max(0, -dy) / 120)));
  });
  const release = () => {
    if (!pressed || gone) return;
    pressed = false;
    if (!moved) {
      dismiss('fade');
      onTap();
      return;
    }
    if (dy < -28 && Math.abs(dy) >= Math.abs(dx)) return dismiss('up');
    if (Math.abs(dx) > 80) return dismiss(dx < 0 ? 'left' : 'right');
    card.style.transition = 'transform 260ms cubic-bezier(0.2, 0.9, 0.25, 1), opacity 200ms ease-out';
    card.style.transform = still ? 'none' : 'translate(0, 0)';
    card.style.opacity = '1';
    arm(2500);
  };
  card.addEventListener('pointerup', release);
  card.addEventListener('pointercancel', () => {
    moved = true;
    release();
  });
  card.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      dismiss('fade');
      onTap();
    } else if (e.key === 'Escape') {
      dismiss('up');
    }
  });
  return wrap;
};

/** Route a tap on something that is not a push but should land in the same place as one (e.g. the Boost Live
 *  Activity on iOS -> { action: 'open_boost' }). Same table, same duplicate-tap guard. */
export const openFromNotificationTap = (type: string | undefined, data: Record<string, unknown>): void =>
  navigateFromNotification(type, data);

// Registers the native OS-tap listener exactly once, permanently, for the
// life of the app - call this at boot (see main.tsx), before React even
// renders. Deliberately NOT owned by SupabasePushNotificationService's own
// initialize()/cleanup() lifecycle, which used to register this same
// listener inside initializeNativePushNotifications and tear it down via
// cleanup()'s PushNotifications.removeAllListeners().
//
// That was a real, currently-reachable race on the cold-start remount: every
// push consumer (MainApp + its initial tab) unmounts when Index flips
// `loading` right after MainApp's first mount, which - once the last
// consumer drops to zero - calls cleanup(). initializeNativePushNotifications
// has a mandatory 1-2s delay before it even requests permission, so on any
// reasonably fast connection cleanup() runs WHILE that first call is still
// suspended mid-await. cleanup() has no way to know about or cancel it, so
// when that stale call finishes later it unconditionally sets
// isInitialized = true again with no listener actually present - and the
// remount's own initialize() call sees isInitialized already true and
// returns immediately without ever re-registering anything. Net effect: no
// tap listener for the rest of the session, so a tap just resumed whatever
// tab happened to already be on screen instead of navigating anywhere.
// Decoupling this one listener from that whole state machine removes it from
// the blast radius of that race entirely, rather than trying to patch the
// race itself.
let notificationTapListenerRegistered = false;
export const ensureNotificationTapListener = (): void => {
  if (notificationTapListenerRegistered || !Capacitor.isNativePlatform()) return;
  notificationTapListenerRegistered = true;
  const handleTap = (rawData: unknown) => {
    const data = normalizeNotificationData(rawData);
    // send-push-notification puts the inbox row's id in every push; record
    // the open (and clear its unread dot) so we can see which pushes work.
    // .then() is what actually fires the request - a bare rpc() call is lazy.
    if (typeof data.notificationId === 'string') {
      supabase
        .rpc('mark_notification_opened', { p_notification_id: data.notificationId })
        .then(() => undefined, () => undefined);
    }
    navigateFromNotification(data?.type as string | undefined, data);
  };

  // Two push plugins are installed (@capacitor/push-notifications and
  // @capacitor-firebase/messaging) and on iOS both claim Capacitor's single
  // notification-tap slot (NotificationRouter.pushNotificationHandler) when
  // they load. Capacitor loads plugins from a Set, so which one loads last -
  // and gets every tap - can change from one app launch to the next. Taps
  // that went to the Firebase plugin fired only ITS event, which nothing
  // listened to, so the app opened without going anywhere. Listening to both
  // covers either plugin; navigateFromNotification's same-route check keeps a
  // tap delivered by both from being applied twice.
  PushNotifications.addListener('pushNotificationActionPerformed', (notification: ActionPerformed) => {
    handleTap(notification.notification.data);
  });
  FirebaseMessaging.addListener('notificationActionPerformed', (event) => {
    handleTap(event.notification?.data);
  }).catch(() => undefined);
};

// Dismiss only the notifications belonging to ONE conversation/thread, called
// when the user actually opens that conversation. Opening the app itself must
// never wipe the shade - unread notifications stay until they're tapped or
// cleared by the user.
export const clearThreadNotifications = async (threadKey: string): Promise<void> => {
  if (!threadKey || !Capacitor.isNativePlatform()) return;
  try {
    const delivered = await PushNotifications.getDeliveredNotifications();
    const matching = (delivered?.notifications || []).filter((n) => {
      const data = normalizeNotificationData(n.data);
      if (data.threadKey === threadKey) return true;
      const chatId = typeof data.chatId === 'string' ? data.chatId : undefined;
      return !!chatId && `chat-${chatId}` === threadKey;
    });
    if (matching.length > 0) {
      await PushNotifications.removeDeliveredNotifications({ notifications: matching });
    }
  } catch {
    // A failure here just leaves the notification in the shade - never fatal.
  }
};


class SupabasePushNotificationService {
  private isInitialized = false;
  // MainApp and whichever tab mounts alongside it (DiscoverPage, ChatPage,
  // etc - all six call usePushNotifications independently) call initialize()
  // in the same render. Without caching the in-flight promise, each call saw
  // isInitialized still false and independently ran
  // initializeNativePushNotifications, which registers native listeners with
  // no dedup of its own - so a single real push fired
  // handleForegroundNotification once per concurrent caller (duplicate
  // in-app toast on a foreground push).
  private initPromise: Promise<boolean> | null = null;
  private deviceToken: string | null = null;
  private realtimeChannel: RealtimeChannel | null = null;
  private currentUserId: string | null = null;
  // Own lifecycle, unlike the tap listener - see ensureNotificationTapListener
  // above for why that one is registered separately and permanently instead
  // of through this class at all. cleanup() removes exactly these three and
  // nothing else, so the permanent tap listener can never be touched by it.
  private receivedListenerHandle: PluginListenerHandle | null = null;
  /** Bumped by cleanup(); see doInitialize. */
  private generation = 0;
  private registrationListenerHandle: PluginListenerHandle | null = null;
  private registrationErrorListenerHandle: PluginListenerHandle | null = null;
  private static readonly PERMISSION_DENIAL_KEY = 'notification_permission_last_denied';
  private static readonly RETRY_DELAY_DAYS = 3;

  private shouldRequestPermission(): boolean {
    // Check if permission was denied recently
    const lastDeniedStr = localStorage.getItem(SupabasePushNotificationService.PERMISSION_DENIAL_KEY);
    if (!lastDeniedStr) {
      return true; // First time, should request
    }

    try {
      const lastDenied = new Date(lastDeniedStr);
      const daysSinceDenial = (Date.now() - lastDenied.getTime()) / (1000 * 60 * 60 * 24);

      // Request again if it's been more than 3 days
      return daysSinceDenial >= SupabasePushNotificationService.RETRY_DELAY_DAYS;
    } catch (e) {
      // If there's an error parsing the date, request permission
      return true;
    }
  }

  private recordPermissionDenial(): void {
    localStorage.setItem(
      SupabasePushNotificationService.PERMISSION_DENIAL_KEY,
      new Date().toISOString()
    );
  }

  private clearPermissionDenial(): void {
    localStorage.removeItem(SupabasePushNotificationService.PERMISSION_DENIAL_KEY);
  }

  async initialize(userId: string): Promise<boolean> {
    if (this.isInitialized && this.realtimeChannel) return true;
    // Marked initialized but the in-app notification channel is gone (it used to end up like this after the
    // cold-start remount): rebuild just the channel, so in-app banners work for the rest of the session.
    if (this.isInitialized && !this.realtimeChannel && !this.initPromise) {
      await this.initializeRealtimeNotifications(userId);
      return true;
    }
    // See initPromise's declaration above: this makes concurrent callers
    // within the same render await the one real initialization instead of
    // each independently registering their own native listeners.
    if (this.initPromise) return this.initPromise;

    this.initPromise = this.doInitialize(userId);
    try {
      return await this.initPromise;
    } finally {
      this.initPromise = null;
    }
  }

  private async doInitialize(userId: string): Promise<boolean> {
    // cleanup() bumps the generation. A run that was still awaiting when cleanup() ran must not finish setting
    // things up afterwards - that left "initialized" with no realtime channel, so in-app banners never came.
    const generation = this.generation;
    try {
      this.currentUserId = userId;

      // Prevent Firebase messaging initialization in Capacitor WebView
      if (typeof window !== 'undefined') {
        // Block Firebase messaging APIs in WebView environments
        if ((window as any).firebase && !Capacitor.isNativePlatform()) {
          return true;
        }
      }

      // Initialize native push notifications if on mobile
      if (Capacitor.isNativePlatform()) {
        await this.initializeNativePushNotifications(userId);
      }
      if (generation !== this.generation) return false; // cleaned up meanwhile: the next initialize() starts fresh

      // Initialize Supabase Realtime for web notifications
      await this.initializeRealtimeNotifications(userId);
      if (generation !== this.generation) {
        if (this.realtimeChannel) {
          supabase.removeChannel(this.realtimeChannel);
          this.realtimeChannel = null;
        }
        return false;
      }

      this.isInitialized = true;
      return true;

    } catch (error) {
      // Silent error handling
      return false;
    }
  }

  private async initializeNativePushNotifications(userId: string): Promise<void> {
    try {
      // Ensure we're on a native platform and push notifications are available
      if (!Capacitor.isNativePlatform() || typeof PushNotifications === 'undefined') {
        return;
      }

      // The tap listener (pushNotificationActionPerformed) is NOT registered
      // here - see ensureNotificationTapListener in this file for why it's
      // permanent and registered once at boot instead. This foreground
      // listener stays tied to this instance's own lifecycle; it's fine for
      // it to reset on cleanup()/re-initialize, unlike the tap listener.
      this.receivedListenerHandle = await PushNotifications.addListener('pushNotificationReceived', (notification: PushNotificationSchema) => {
        this.handleForegroundNotification(notification);
      });

      // No permission prompt at launch: the app works with notifications off, and the ask comes after the member's first
      // like or match (src/services/pushPermission.ts). A phone that already allowed them registers this device now.
      const permissionStatus = { receive: (await readPushStatus()) ?? 'prompt' };

      if (permissionStatus.receive === 'granted') {
        // Permission granted! Clear any denial record
        this.clearPermissionDenial();

        // Add delay to ensure Firebase is fully initialized on Android
        if (Capacitor.getPlatform() === 'android') {
          await new Promise(resolve => setTimeout(resolve, 2000));
        }
        
        // Register for push notifications with error handling
        try {
          await PushNotifications.register();
        } catch (registerError) {
          console.error('❌ Failed to register for push notifications:', registerError);
          // Continue without push notifications rather than failing completely
          return;
        }
        
        // Set up event listeners
        this.registrationListenerHandle = await PushNotifications.addListener('registration', async (token: Token) => {
          // For iOS, get FCM token from Firebase Messaging plugin
          if (Capacitor.getPlatform() === 'ios') {
            try {
              const { token: fcmToken } = await FirebaseMessaging.getToken();
              this.deviceToken = fcmToken;
              await this.saveTokenToDatabase(userId, fcmToken, 'ios');
            } catch (error) {
              console.error('❌ Failed to get FCM token for iOS:', error);
              // Fallback to APNs token (won't work with FCM but better than nothing)
              this.deviceToken = token.value;
              await this.saveTokenToDatabase(userId, token.value, 'ios');
            }
          } else {
            // Android uses token.value directly (it's already an FCM token)
            this.deviceToken = token.value;
            await this.saveTokenToDatabase(userId, token.value, Capacitor.getPlatform());
          }
        });

        this.registrationErrorListenerHandle = await PushNotifications.addListener('registrationError', (error: unknown) => {
          console.error('❌ Push notification registration error:', error);
          // Don't throw - let the app continue without push notifications
        });

      } else if (permissionStatus.receive === 'denied') {
        // Permission denied, record timestamp for 3-day retry
        this.recordPermissionDenial();
      }
      // If permission is 'prompt', don't record as denied
    } catch (error) {
      console.error('❌ Error in initializeNativePushNotifications:', error);
      // Continue silently if push notifications fail
    }
  }

  private async initializeRealtimeNotifications(userId: string): Promise<void> {
    // Never two channels for the same person
    if (this.realtimeChannel) {
      supabase.removeChannel(this.realtimeChannel);
      this.realtimeChannel = null;
    }
    // Subscribe to real-time notifications for this user
    this.realtimeChannel = supabase
      .channel(uniqueTopic(`notifications:${userId}`))
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'notifications',
          filter: `user_id=eq.${userId}`,
        },
        (payload) => {
          this.handleRealtimeNotification(payload.new as RealtimeNotification);
        }
      )
      .subscribe();
  }

  private async saveTokenToDatabase(userId: string, token: string, platform?: string): Promise<void> {
    try {
      const { error } = await supabase
        .from('push_tokens')
        .upsert({
          user_id: userId,
          token,
          platform: platform || Capacitor.getPlatform(),
          updated_at: new Date().toISOString()
        }, {
          onConflict: 'user_id,platform'
        });

      if (error) {
        // Silent error handling
      }
    } catch (error) {
      // Silent error handling
    }
  }

  private handleRealtimeNotification(notification: RealtimeNotification): void {
    // Likes already get the real push notification (sendLikeNotification /
    // sendMultipleLikesNotification) - skip the extra custom in-app popup
    // banner for them so a like doesn't show up twice.
    // Boost pushes are for when the app is closed: in the app the launch animation and the top timer already say it,
    // and an in-app banner would sit on top of that timer.
    const nData = normalizeNotificationData(notification.data) as Record<string, unknown>;
    if (notification.type !== 'like' && !isBoostNotification(nData)) {
      this.showInAppNotification({
        title: notification.title,
        body: notification.message,
        data: { notificationId: notification.id, ...(notification.related_user_id ? { relatedUserId: notification.related_user_id } : {}), ...normalizeNotificationData(notification.data) },
        type: notification.type as 'match' | 'message' | 'like' | 'system' | 'admin',
        ...(notification.category ? { category: notification.category } : {}),
        ...(notification.kind ? { kind: notification.kind } : {}),
      });
    }

    // If on web and browser supports notifications, show browser notification
    // (this is the actual push-equivalent on web, so likes still surface here).
    // Only while the page is in the background - in front, the in-app banner already shows it.
    const inOpenChat = notification.type === 'message' && typeof nData.chatId === 'string' && nData.chatId === openConversationId;
    if (!Capacitor.isNativePlatform() && 'Notification' in window && Notification.permission === 'granted'
        && document.visibilityState === 'hidden' && !inOpenChat) {
      new Notification(notification.title, {
        body: notification.message,
        icon: '/favicon.ico',
        data: { notificationId: notification.id, type: notification.type }
      });
    }
  }

  private handleForegroundNotification(notification: PushNotificationSchema): void {
    // Same rule as the realtime path: a like already arrived as the real push
    // notification, so don't also pop the custom in-app banner for it.
    if (notification.data?.type === 'like') return;
    // Same for a Boost push: the app is open, so the Boost's own launch animation and top timer already say it.
    if (isBoostNotification(normalizeNotificationData(notification.data))) return;
    this.showInAppNotification({
      title: notification.title,
      body: notification.body,
      data: notification.data
    });
  }

  // Where a tap on the banner goes is the same table as an OS notification tap
  // (resolveNotificationRoute / navigateFromNotification, top of this file).
  private showInAppNotification(payload: NotificationPayload): void {
    const bannerType = payload.type || (payload.data?.type as string | undefined);
    const bannerData = normalizeNotificationData(payload.data);
    const chatId = typeof bannerData.chatId === 'string' ? bannerData.chatId : null;
    // Already reading this conversation: no banner over it.
    if (bannerType === 'message' && chatId && chatId === openConversationId) return;
    const show = async () => {
      if (bannerType === 'message' && chatId && chatId === openConversationId) return; // opened meanwhile
      // The member's own choices (Profile > Account > Notifications): a kind they switched off never pops a banner.
      // The choices are normally warm already; if not, wait a moment at most - and show it if they cannot be had.
      await ensureNotificationPrefs();
      const group = bannerGroupFor({
        category: payload.category,
        kind: payload.kind,
        type: bannerType,
        action: typeof bannerData.action === 'string' ? bannerData.action : null,
        hasCampaign: typeof bannerData.campaignId === 'string' && bannerData.campaignId !== '',
      });
      if (group && !isNotificationGroupEnabled(group)) return;
      // Premium offers are promotional: only for members who switched on Offers and news (Apple 4.5.4).
      if (isOfferNotification({ category: payload.category, kind: payload.kind, type: bannerType }) && !areOffersEnabled()) return;
      if (isRepeatBanner(bannerType, bannerData)) return;
      // A notification about a person wears that person's photo, not the logo, even when its row carried none.
      const photo = await bannerPersonPhoto(bannerType, bannerData);
      const face = photo || (typeof bannerData.imageUrl === 'string' && /^https:\/\//.test(bannerData.imageUrl) ? bannerData.imageUrl : '');
      if (face) await preloadBannerPhoto(face);
      if (bannerType === 'message' && chatId && chatId === openConversationId) return; // opened while it loaded
      showNotificationBanner(
        { title: payload.title, body: payload.body, type: bannerType, data: photo ? { ...bannerData, imageUrl: photo } : bannerData },
        () => {
          // Counts as opening it, same as tapping the OS notification.
          if (typeof bannerData.notificationId === 'string') {
            supabase
              .rpc('mark_notification_opened', { p_notification_id: bannerData.notificationId })
              .then(() => undefined, () => undefined);
          }
          navigateFromNotification(bannerType, bannerData);
        },
      );
    };
    // The chat trigger's plain "New message" row lands a moment before the push's own row, which has the
    // sender's name, photo and the message itself. Give that one a moment to arrive and show it instead.
    if (bannerType === 'message' && chatId && isPlainMessageRow(payload.title, bannerData)) {
      window.setTimeout(() => void show(), PLAIN_MESSAGE_WAIT_MS);
      return;
    }
    void show();
  }

  async sendNotification(payload: NotificationPayload): Promise<boolean> {
    try {
      // Call Supabase Edge Function to send push notification
      const { data, error } = await supabase.functions.invoke('send-push-notification', {
        body: {
          title: payload.title,
          body: payload.body,
          userId: payload.userId,
          type: payload.type || 'system',
          ...(payload.category ? { category: payload.category } : {}),
          ...(payload.kind ? { kind: payload.kind } : {}),
          data: payload.data || {}
        }
      });

      if (error) {
        console.error('📤 Notification error:', error);
        // Don't return false immediately - the notification might still be stored for real-time
      }

      // Check if notification was processed successfully (either via push or real-time)
      const success = data?.success || data?.realTimeStored;
      
      if (success) {
        return true;
      } else {
        console.error('❌ Notification failed:', data);
        return false;
      }

    } catch (error) {
      console.error('📤 Notification exception:', error);
      // Silent error handling
      // Even if push fails, real-time notifications should still work
      return false;
    }
  }

  async requestWebNotificationPermission(): Promise<boolean> {
    if (!('Notification' in window)) {
      return false;
    }

    if (Notification.permission === 'granted') {
      this.clearPermissionDenial();
      return true;
    }

    if (Notification.permission === 'denied') {
      // Already denied, don't retry
      return false;
    }

    // Check if we should request (respects 3-day delay)
    if (!this.shouldRequestPermission()) {
      return false;
    }

    // Permission is 'default', request it
    const permission = await Notification.requestPermission();
    
    if (permission === 'granted') {
      this.clearPermissionDenial();
      return true;
    } else if (permission === 'denied') {
      this.recordPermissionDenial();
      return false;
    }

    return false;
  }

  async markNotificationAsRead(notificationId: string): Promise<boolean> {
    try {
      const { error } = await supabase
        .from('notifications')
        .update({ is_read: true })
        .eq('id', notificationId);

      if (error) {
        // Silent error handling
        return false;
      }

      return true;
    } catch (error) {
      // Silent error handling
      return false;
    }
  }

  async getUnreadNotifications(userId: string): Promise<RealtimeNotification[]> {
    try {
      const { data, error } = await supabase
        .from('notifications')
        .select('*')
        .eq('user_id', userId)
        .eq('is_read', false)
        .order('created_at', { ascending: false })
        .limit(50);

      if (error) {
        // Silent error handling
        return [];
      }

      return data || [];
    } catch (error) {
      // Silent error handling
      return [];
    }
  }

  /** How many unread notifications - the number only, no rows downloaded (index notifications_user_created_idx). */
  async getUnreadNotificationCount(userId: string): Promise<number> {
    try {
      const { count, error } = await supabase
        .from('notifications')
        .select('id', { count: 'exact', head: true })
        .eq('user_id', userId)
        .eq('is_read', false);
      if (error) return 0;
      return count ?? 0;
    } catch {
      return 0;
    }
  }

  async removeToken(userId: string): Promise<void> {
    if (!userId) {
      console.warn('⚠️ Cannot remove push token: userId is missing');
      return;
    }

    const platform = Capacitor.getPlatform();

    // Retry once on failure instead of silently giving up - a logout that
    // "succeeds" on screen but leaves the token in the DB means this device
    // keeps getting push notifications for an account nobody's using here
    // anymore. .select() forces Postgrest to return the deleted rows so a
    // false-positive "no error, but nothing actually matched" case (RLS
    // silently filtering, wrong platform value, etc.) is also caught.
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        const { data, error } = await supabase
          .from('push_tokens')
          .delete()
          .eq('user_id', userId)
          .eq('platform', platform)
          .select('id');

        if (!error) {
          if (!data || data.length === 0) {
            console.warn(`⚠️ removeToken: delete matched 0 rows for user ${userId} (${platform}) on attempt ${attempt} - token may already be gone, or was never saved under this platform`);
          }
          this.deviceToken = null;
          return;
        }

        console.error(`❌ removeToken: delete failed on attempt ${attempt} for user ${userId} (${platform}):`, error);
      } catch (error) {
        console.error(`❌ removeToken: unexpected error on attempt ${attempt} for user ${userId} (${platform}):`, error);
      }
    }

    // Still failed after a retry - the caller (logout flow) doesn't block on
    // this, but it needs to be visible somewhere instead of vanishing.
    console.error(`❌ removeToken: giving up after 2 attempts - push_tokens row for user ${userId} (${platform}) was NOT removed. This device will keep receiving push notifications for this account.`);
    this.deviceToken = null;
  }

  cleanup(): void {
    this.generation += 1;
    if (this.realtimeChannel) {
      supabase.removeChannel(this.realtimeChannel);
      this.realtimeChannel = null;
    }

    // Removes exactly the listeners this instance registered - NOT
    // removeAllListeners(), which used to also strip the OS-tap listener
    // every time this ran. That listener is now registered once, separately,
    // and permanently by ensureNotificationTapListener (see its own comment
    // for the cold-start remount race this fixes) and must never be touched
    // here.
    this.receivedListenerHandle?.remove();
    this.receivedListenerHandle = null;
    this.registrationListenerHandle?.remove();
    this.registrationListenerHandle = null;
    this.registrationErrorListenerHandle?.remove();
    this.registrationErrorListenerHandle = null;

    this.isInitialized = false;
    this.currentUserId = null;
  }
}

// Create singleton instance
const pushNotificationService = new SupabasePushNotificationService();

// Export convenience functions
export const initializePushNotifications = (userId: string) => pushNotificationService.initialize(userId);
export const sendPushNotification = (payload: NotificationPayload) => pushNotificationService.sendNotification(payload);
export const requestNotificationPermission = () => pushNotificationService.requestWebNotificationPermission();
export const markNotificationRead = (notificationId: string) => pushNotificationService.markNotificationAsRead(notificationId);
export const getUnreadNotifications = (userId: string) => pushNotificationService.getUnreadNotifications(userId);
export const getUnreadNotificationCount = (userId: string) => pushNotificationService.getUnreadNotificationCount(userId);
export const removePushToken = (userId: string) => pushNotificationService.removeToken(userId);
export const cleanupPushNotifications = () => pushNotificationService.cleanup();

import { NAV_BOTTOM_MARGIN } from '@/components/navInset';
import React, { useState, useEffect, useCallback, useRef, lazy, Suspense } from 'react';
import { hideLaunchSplash } from '@/utils/launchSplash';
import { isCountriesPickerRequested, requestCountriesPicker } from '@/utils/countriesPickerRequest';
import { setViewerVibe } from '@/utils/viewerVibe';
import { Button } from '@/components/ui/button';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { MessageCircle, Users, User, Circle } from 'lucide-react';
// ⭐ ANDROID FIX: Use platform utils instead of synchronous Capacitor import
import { isAndroidPlatform } from '@/utils/platformUtils';
import DripCoupleIcon from '@/components/DripCoupleIcon';
import { useAppUpdateCheck } from '@/components/AppUpdatePopup';
import PopupHost from '@/popups/PopupHost';
import IcebreakerHost from '@/components/icebreaker/IcebreakerHost';
import BoostHost from '@/components/boost/BoostHost';
import BoostButton from '@/components/boost/BoostButton';
import { loadBoost, requestBoostFocus } from '@/services/boost';
import TabErrorBoundary from '@/components/TabErrorBoundary';
import { usePopupEnvSync, usePopupBusy, requestPopup, cancelPopup, closePopup } from '@/popups';
import { useUpgradeReminderRequests, useFestivePopupRequest } from '@/popups/auto';
import { App } from '@capacitor/app';
import { maybeRequestFollowUp } from '@/components/followUp/request';
import { supabase } from '@/integrations/supabase/client';
import { PUBLIC_PROFILE_COLUMNS } from '@/utils/profileColumns';
import { fetchMyProfile } from '@/utils/myProfile';
import { fetchOwnImages, fetchSubscriptionStatus, takeLaunchPrefetch } from '@/utils/launchPrefetch';
import type { Database } from '@/integrations/supabase/types';
import { useToast } from '@/hooks/use-toast';
import { usePushNotifications } from '@/hooks/usePushNotifications';
import { loadUserLanguage } from '@/utils/languageSync';
import { setDistanceUnitCountry } from '@/utils/distanceUnits';
import { useActivityTracker } from '@/hooks/useActivityTracker';
import { useDailyStreak } from '@/hooks/useDailyStreak';
import { bindNotificationPrefsUser, scheduleNotificationPrefsLoad } from '@/services/notificationPrefs';
import { launchAction, readPushStatus } from '@/services/pushPermission';
import { usePushPermissionMoments } from '@/hooks/usePushPermissionMoments';
import { redeemPendingInvite } from '@/services/invite';
import type { ChatMatchesCacheValue, CircleCacheValue, CircleRowsCacheValue, LikedMeCacheValue } from '@/types/cacheTypes';
import { fetchCirclePool, CIRCLE_CACHE_TTL_MS, writeCirclePoolCache } from '@/utils/circlePoolFetch';
import { calculateProfileCompletion } from '@/utils/profileCompletion';
import { readCachedPremiumStatus, writeCachedPremiumStatus } from '@/utils/premiumStatusCache';
import { reconcileStuckPendingImages } from '@/utils/invokeImageModeration';
import { enablePrivacyScreen } from '@/utils/privacyScreenBridge';
import { useBackClose } from '@/utils/backStack';
import { haptic } from '@/lib/feel';
import { setNotificationNavHandler } from '@/services/pushNotifications';
import { onSubscriptionUpdate } from '@/utils/subscriptionUpdates';

type ProfileRow = Database['public']['Tables']['profiles']['Row'];
type UserImageRow = Database['public']['Tables']['user_images']['Row'];

import { BrandLoader } from '@/components/ui/LoadingStates';
import RatingHost from '@/rating/RatingHost';
import { isEntitledToPremium } from '@/utils/subscriptionEntitlement';

import { uniqueTopic } from '@/utils/realtime';
import HeaderLogo from '@/components/common/HeaderLogo';
// Lazy load tab components - reduces initial bundle by ~700KB

// Lazy load tab components - reduces initial bundle by ~700KB
// Each component only loads when user navigates to that tab
const DiscoverPage = lazy(() => import('@/components/DiscoverPage'));
const CirclePage = lazy(() => import('@/components/CirclePage'));
const ChatPage = lazy(() => import('@/components/ChatPage'));
const LikedMePage = lazy(() => import('@/components/LikedMePage'));
const TermsOfService = lazy(() => import('@/components/TermsOfService'));
const PrivacyPolicy = lazy(() => import('@/components/PrivacyPolicy'));
// Was statically imported (forcing it, plus ImageManagement and
// ProfilePreviewModal, into the main startup bundle for every user even if
// they never open Profile) despite the "warm secondary tab bundles" effect
// below already treating it as a separate lazy chunk to prefetch - that
// prefetch was a no-op the whole time since the static import already
// pulled it in. Now it's a real lazy chunk like the others.
const ProfilePage = lazy(() => import('@/components/ProfilePage'));

// Tab loading fallback: branded, and only visible if the wait is > ~150ms (no flash on fast loads)
const TabLoader = () => <BrandLoader transparent />;

// No SafeArea helpers here; header/nav will be fixed to viewport

interface MainAppProps {
  user: { id: string } | null;
  onLogout: () => void;
}

// Strips notification deep-link params once the destination screen has
// actually consumed them. Deliberately NOT done on mount: on a cold start
// MainApp mounts, unmounts (Index flips `loading` while it resolves the
// profile) and remounts, and the remounted instance re-reads these params to
// restore the destination - clearing them any earlier is what would send the
// tap back to the default tab. Once the target screen has opened, they've
// served their purpose and are removed so they can't re-apply later.
const clearNotificationParams = (keys: string[]): void => {
  try {
    const params = new URLSearchParams(window.location.search);
    if (!keys.some((key) => params.has(key))) return;
    keys.forEach((key) => params.delete(key));
    const query = params.toString();
    window.history.replaceState({}, '', `${window.location.pathname}${query ? `?${query}` : ''}`);
  } catch {
    // A failed URL tidy-up must never break navigation itself.
  }
};

const MainApp = ({ user, onLogout }: MainAppProps) => {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const userId = user?.id;

  // Keyed per-user (not a single global key) - otherwise a second account
  // logging in during the same app session would inherit whatever tab the
  // previous account last had open.
  const getInitialTab = (): string => {
    try {
      // A tapped/foreground-clicked notification (see pushNotifications.ts'
      // handleNotificationAction / showInAppNotification) navigates here via
      // window.location.href = '/?tab=<tab>[&matchId=...]', which reloads
      // the whole SPA fresh. Without reading it here, that reload always
      // landed on whatever tab sessionStorage/default said instead - which
      // is why every notification tap appeared to just open Discover.
      // "Explore overseas" after upgrading (see profileSectionSignal below) - also survives MainApp's cold-start remount.
      if (isCountriesPickerRequested()) return 'profile';
      const tabFromUrl = new URLSearchParams(window.location.search).get('tab');
      if (tabFromUrl === 'chat' || tabFromUrl === 'liked' || tabFromUrl === 'profile' || tabFromUrl === 'dripcheck' || tabFromUrl === 'circle') {
        return tabFromUrl;
      }

      const savedUserId = sessionStorage.getItem('mainapp_active_tab_user');
      if (savedUserId !== userId) return 'dripcheck';
      const saved = sessionStorage.getItem('mainapp_active_tab');
      return saved || 'dripcheck';
    } catch {
      return 'dripcheck';
    }
  };
  
  // ⭐ CRITICAL FIX: Move ALL hooks BEFORE any conditional returns
  // ⭐ STATE PRESERVATION: Restore active tab from sessionStorage when returning from games
  const [activeTab, setActiveTab] = useState(getInitialTab);
  const [visitedTabs, setVisitedTabs] = useState<Set<string>>(() => {
    // Only pre-mount Discover when it's actually the tab being opened on.
    // Unconditionally including 'dripcheck' here meant every notification
    // deep link (message/match/like/circle) ALSO force-mounted DiscoverPage,
    // which immediately kicks off its own deck fetch + image preload
    // pipeline in the background - competing with the actually-requested
    // tab's own fetch for the network/main thread and making that tab feel
    // slow to open. Discover still mounts fine the instant it's tapped,
    // exactly like every other non-default tab already does.
    const initialTab = getInitialTab();
    return new Set([initialTab]);
  });
  // "Launch settled": the first DripCheck photo is on screen (DiscoverPage fires 'dl:first-photo' when it arrives,
  // or on the first swipe / when there is no photo). The other tabs' code, data and the hidden Circle start only
  // then - they used to start ~1.5s after the profile loaded and shared a slow connection with that one photo.
  // Fallbacks: 12s when opening on DripCheck, 1.5s when the app opens on another tab (nothing to wait for there).
  const [launchSettled, setLaunchSettled] = useState(false);
  // Launch splash: opening on DripCheck, its first photo dismisses it ('dl:first-photo'); opening on any other
  // tab (a notification, a deep link) there is nothing to wait for.
  useEffect(() => {
    if (activeTab !== 'dripcheck') hideLaunchSplash();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const opensOnDripCheckRef = useRef(activeTab === 'dripcheck');
  useEffect(() => {
    if (launchSettled) return undefined;
    const settle = () => setLaunchSettled(true);
    window.addEventListener('dl:first-photo', settle);
    const fallback = window.setTimeout(settle, opensOnDripCheckRef.current ? 12000 : 1500);
    return () => {
      window.removeEventListener('dl:first-photo', settle);
      window.clearTimeout(fallback);
    };
  }, [launchSettled]);
  const [profileTabSignal, setProfileTabSignal] = useState(0);
  const [advertiseSignal, setAdvertiseSignal] = useState(0);
  // (Declared up here so the navigation callbacks below can be stable useCallbacks: DripCheck, Chat, Circle and
  // Profile are React.memo pages, and a new function prop on every MainApp render re-rendered them all.)
  const handleTabChange = useCallback((tab: string) => {
    setVisitedTabs((prev) => {
      if (prev.has(tab)) return prev;
      const next = new Set(prev);
      next.add(tab);
      return next;
    });
    setActiveTab(tab);
    // Bump a signal every time Profile is (re-)selected, including taps while it's
    // already the active tab, so ProfilePage always drops its preview screen and
    // shows the real profile instead of leaving the preview stuck open.
    if (tab === 'profile') {
      setProfileTabSignal((s) => s + 1);
    }
  }, []);
  const handleNavigateToAdvertise = useCallback(() => {
    setActiveTab('profile');
    setAdvertiseSignal(prev => prev + 1);
  }, []);
  // Jump to Profile with the Photos section expanded (revealing the "Verify
  // Identity" card) - used by DiscoverPage's swipe-triggered verify prompt.
  const [verifySignal, setVerifySignal] = useState(0);
  const handleNavigateToVerify = useCallback(() => {
    setActiveTab('profile');
    setVerifySignal(prev => prev + 1);
  }, []);
  // Jump to Profile with a specific section expanded and scrolled into view -
  // used by the profile summary chips in Discover's filter sheet, so tapping
  // e.g. "male" or "Artist" there takes you straight to the field that sets
  // it instead of just opening Profile at the top.
  // After upgrading, "Explore overseas" on the payment success page lands here with ?open=countries: open Profile on
  // the location preferences with the Unlock countries picker up. Read during the first render (before DripCheck's
  // own effect strips ?premium=activated from the URL), then the one-off params are removed.
  // (MainApp mounts, unmounts and remounts on a cold start - see clearNotificationParams - so `tab` is left for the
  // usual delayed clean-up below, and the request itself lives in a module store that survives the remount.)
  const [profileSectionSignal, setProfileSectionSignal] = useState<{ section: string; nonce: number } | null>(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      if (params.get('open') === 'countries') {
        requestCountriesPicker();
        params.delete('open');
        params.delete('premium');
        const qs = params.toString();
        window.history.replaceState(window.history.state, '', `${window.location.pathname}${qs ? `?${qs}` : ''}`);
      }
      return isCountriesPickerRequested() ? { section: 'location', nonce: Date.now() } : null;
    } catch {
      return null;
    }
  });
  const handleNavigateToProfileSection = useCallback((section: string) => {
    handleTabChange('profile');
    setProfileSectionSignal({ section, nonce: Date.now() });
  }, [handleTabChange]);
  const handleNavigateToProfile = useCallback(() => handleTabChange('profile'), [handleTabChange]);
  const handleNavigateToDiscover = useCallback(() => handleTabChange('dripcheck'), [handleTabChange]);
  const handleCircleDeepLinkConsumed = useCallback(() => {
    setCircleDeepLinkProfileId(null);
    clearNotificationParams(['tab', 'circleUserId']);
  }, []);
  const handleChatDeepLinkConsumed = useCallback(() => {
    setChatDeepLinkMatchId(null);
    clearNotificationParams(['tab', 'matchId']);
  }, []);
  // A tapped notification, handled while the app is already running: these
  // carry the exact thing to open (a conversation, a person in Circle) into
  // the tab that owns it, which then clears them once consumed.
  //
  // Also read directly from the URL on first mount, same as getInitialTab()
  // above and for the same reason: on Android cold start, MainActivity
  // injects history.replaceState + a manually-dispatched 'popstate' event
  // into the WebView as soon as document.documentElement exists - which is
  // far earlier than React mounting and this component's own popstate
  // listener (below) attaching. That dispatched event fires into a page
  // with no listener yet and is lost, but replaceState's URL change isn't
  // transient - it's still sitting in window.location.search whenever this
  // component's first render actually happens. Without reading it here too,
  // a cold-started message/circle-profile tap landed on the right TAB (via
  // getInitialTab's own URL read) but never opened the specific conversation
  // or profile it pointed at.
  const [chatDeepLinkMatchId, setChatDeepLinkMatchId] = useState<string | null>(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      return params.get('tab') === 'chat' ? params.get('matchId') : null;
    } catch {
      return null;
    }
  });
  // A smart-suggestion push (action open_suggestion): revealed for Premium, a locked teaser on the Premium page for free.
  const [suggestionToOpen, setSuggestionToOpen] = useState<string | null>(() => {
    try {
      return new URLSearchParams(window.location.search).get('suggestion');
    } catch {
      return null;
    }
  });
  const [circleDeepLinkProfileId, setCircleDeepLinkProfileId] = useState<string | null>(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      return params.get('tab') === 'circle' ? params.get('circleUserId') : null;
    } catch {
      return null;
    }
  });
  // Tapping a streak-reminder push (send_streak_reminder_notifications sets
  // data.showStreakBanner) should show the same StreakFlash progress banner
  // the app already shows automatically once a day - not just silently land
  // on Discover with nothing to show for the tap. Same URL-read-on-mount
  // pattern as the two deep-link ids above, for the same cold-start reason.
  // Deliberately not offered for the "streak broken" push - current_streak
  // is reset to 0 by then, and the banner has nothing meaningful to
  // celebrate at that point.
  const [showStreakBannerFromTap, setShowStreakBannerFromTap] = useState<boolean>(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      return params.get('tab') === 'dripcheck' && params.get('showStreak') === '1';
    } catch {
      return false;
    }
  });
  const [isChatDetailOpen, setIsChatDetailOpen] = useState(false);
  // Bumped when a notification should show the Chat LIST (a new match, "say
  // hello"): ChatPage closes whatever conversation is open.
  const [chatListSignal, setChatListSignal] = useState(0);
  const [isKeyboardOpen, setIsKeyboardOpen] = useState(false);
  const [showTerms, setShowTerms] = useState(false);
  const [showPrivacy, setShowPrivacy] = useState(false);
  const [profile, setProfile] = useState<ProfileRow | null>(null);
  // Publish the viewer's interests/favorites so profile cards can show what you share.
  useEffect(() => {
    if (!profile) return;
    const p = profile as unknown as { id?: string; interests?: unknown; favorites?: unknown };
    setViewerVibe({ id: p.id ?? null, interests: p.interests, favorites: p.favorites });
  }, [profile]);
  // undefined = premium status not yet resolved. DiscoverPage (and others)
  // key off `isPremium !== undefined` to know whether it's safe to enforce
  // the free-tier swipe limit - defaulting this to `false` made every app
  // load/resume briefly look like a free user to that check, which could
  // wrongly trigger the "out of swipes" block for an actual premium user
  // who already had >=29 swipes that day.
  // Seed optimistically from the last *confirmed* premium answer for this
  // device so a paying user never sees the free/upsell UI flash while the
  // subscription RPC is still in flight. We only ever seed `true` - a
  // cached `false` stays `undefined` so nothing is enforced prematurely.
  const [isPremium, setIsPremium] = useState<boolean | undefined>(
    () => (readCachedPremiumStatus(userId) === true ? true : undefined)
  );
  const [unreadCount, setUnreadCount] = useState(0);
  useEffect(() => onSubscriptionUpdate(({ userId: purchaser, subscription }) => {
    if (purchaser === userId) setIsPremium(isEntitledToPremium(subscription));
  }), [userId]);
  const [profileCompletion, setProfileCompletion] = useState(0);
  // Only the columns actually selected below are stored here.
  const [userImages, setUserImages] = useState<Pick<UserImageRow, 'image_url' | 'is_approved' | 'moderation_status'>[]>([]);
  const { toast } = useToast();

  // Strip the one-time `?tab=` deep-link param once it's safe to, so it
  // doesn't linger in the address bar or get treated as "the last tab" again
  // on a later reload. `matchId`/`circleUserId` are left alone here -
  // ChatPage/CirclePage's own deep-link effects clear those (and `tab` with
  // them) once actually consumed, via clearNotificationParams.
  //
  // Deliberately delayed rather than run immediately on mount: on a cold
  // start with an existing session, MainApp mounts, gets unmounted when
  // Index flips `loading` while it resolves the user's profile, then
  // remounts fresh (see getInitialTab's own comment and the
  // chatDeepLinkMatchId/circleDeepLinkProfileId initializers above, which
  // exist specifically to survive that remount by re-reading the URL). This
  // effect used to run with no delay, so it fired on the FIRST, throwaway
  // mount and stripped `tab` before the second, actually-rendered mount ever
  // got to read it - every deep-linked notification (circle, chat, liked,
  // profile) landed on the default tab instead, silently. The remount is
  // bounded by a single DB round trip that normally resolves in well under a
  // second; this waits several times that before cleaning up, so it can
  // still land after a slow connection without racing the remount again.
  useEffect(() => {
    const timer = window.setTimeout(() => {
      const url = new URL(window.location.href);
      if (url.searchParams.has('tab') || url.searchParams.has('showStreak') || url.searchParams.has('boost') || url.searchParams.has('suggestion')) {
        url.searchParams.delete('tab');
        url.searchParams.delete('showStreak');
        url.searchParams.delete('boost');
        url.searchParams.delete('suggestion');
        window.history.replaceState({}, '', url.pathname + url.search + url.hash);
      }
    }, 3000);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ⭐ STATE PRESERVATION: Save active tab to sessionStorage whenever it changes
  useEffect(() => {
    try {
      sessionStorage.setItem('mainapp_active_tab', activeTab);
      if (userId) {
        sessionStorage.setItem('mainapp_active_tab_user', userId);
      }
    } catch {
      // Ignore storage errors
    }
  }, [activeTab, userId]);

  // Screenshot/screen-recording protection for the whole logged-in app -
  // OFF everywhere before this (landing, auth, registration, profile
  // completion), ON for as long as MainApp is mounted. Individual screens
  // that should still be exempt (Profile, the mini-games) locally call
  // .disable() while they're showing and restore this baseline on their own
  // unmount - see useAllowScreenshots.ts. No-op on web (no such API there).
  //
  // Index.tsx already fires this the instant isAuthenticated flips true -
  // faster, since it doesn't wait on MainApp's own lazy-chunk load. This is
  // now just a defensive backup (calling enable()/disable() again is a
  // harmless no-op if already in that state).
  //
  // No disable on unmount: MainApp also unmounts when a logged-in user opens
  // another route (Circle Up call, face verification, safety tips...), and
  // turning protection off there left those screens capturable. Logout is
  // handled by the auth-state effects (Index.tsx, ScreenCaptureBlockedOverlay).
  useEffect(() => {
    void enablePrivacyScreen();
  }, []);

  // Measure the real rendered height of the fixed header and bottom nav (both
  // grow/shrink with env(safe-area-inset-*) - see their own styles below) and
  // publish them as CSS custom properties. Screens like DiscoverPage that need
  // to reserve exactly this much space read these vars instead of hardcoding a
  // guessed pixel number that silently goes stale the moment either bar's real
  // height changes on some device.
  useEffect(() => {
    const header = document.querySelector<HTMLElement>('[data-driplove-global-header]');
    const bottomNav = document.querySelector<HTMLElement>('[data-driplove-bottom-nav]');
    const root = document.documentElement;

    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const height = Math.round(entry.borderBoxSize?.[0]?.blockSize ?? entry.contentRect.height);
        if (entry.target === header) {
          root.style.setProperty('--app-header-height', `${height}px`);
        } else if (entry.target === bottomNav) {
          // borderBoxSize excludes margin, but the nav's marginBottom (safe-area
          // inset + gap) is real visual space below it that callers reserving
          // "the bottom nav's height" need included too - otherwise this var
          // undercounts by exactly that margin, which is 0 on web/Android but
          // ~34px on iOS devices with a home indicator, causing anything
          // positioned via this var to overlap the nav only on those devices.
          const marginBottom = parseFloat(getComputedStyle(entry.target).marginBottom) || 0;
          root.style.setProperty('--app-bottom-nav-height', `${height + marginBottom}px`);
        }
      }
    });

    if (header) observer.observe(header);
    if (bottomNav) observer.observe(bottomNav);

    return () => observer.disconnect();
  }, [activeTab, showTerms, showPrivacy, isKeyboardOpen, isChatDetailOpen]);

  // Keep visited tabs in sync even when activeTab changes outside handleTabChange.
  useEffect(() => {
    setVisitedTabs((prev) => {
      if (prev.has(activeTab)) return prev;
      const next = new Set(prev);
      next.add(activeTab);
      return next;
    });
  }, [activeTab]);

  // Cached set of match IDs for this user (used to cheaply filter realtime chat events)
  const userMatchIdSetRef = useRef<Set<string>>(new Set());
  
  // Track user activity for accurate "Active Users" stats
  useActivityTracker(userId);

  // Notifications are asked for after the member's first like or match, never at launch (src/services/pushPermission.ts).
  usePushPermissionMoments(userId);

  // Opened from a friend's invite link: now that the account is set up, hand the code to the server (it decides whether it
  // counts and when the Boosts are given). A little after launch, so it never competes with the first screens.
  useEffect(() => {
    if (!userId) return undefined;
    const timer = window.setTimeout(() => void redeemPendingInvite(), 6000);
    return () => window.clearTimeout(timer);
  }, [userId]);

  // Daily login streak - records today's login once, surfaces the flash
  // overlay the first time each calendar day it comes back is_new_day.
  const { streak: dailyStreak } = useDailyStreak(userId);

  // The member's notification choices (Profile > Account): bound to this member and read from the phone at once (a
  // synchronous, instant read), so the first in-app banner already knows what they switched off. The ONE thing done about
  // them at start is a single server sync, deferred to idle time. Never throws, never blocks; where the server cannot
  // answer yet, the choices on the phone apply and the server is not asked again for 15 minutes.
  useEffect(() => {
    if (!userId) return;
    bindNotificationPrefsUser(userId);
    scheduleNotificationPrefsLoad();
  }, [userId]);

  // ---- Popups: ONE coordinator decides what shows when (see src/popups/README.md) ----
  // Keep it informed of where the user is and what they're doing; MainApp never opens popups itself.
  usePopupEnvSync(userId, {
    authed: !!userId,
    onboardingDone: true, // MainApp only mounts after sign-up / profile completion / terms
    screen: activeTab,
    isPremium: isPremium === undefined ? null : isPremium,
    dataReady: !!profile && isPremium !== undefined,
  });
  usePopupBusy('chat-detail', isChatDetailOpen && activeTab === 'chat');
  usePopupBusy('keyboard', isKeyboardOpen);
  useAppUpdateCheck();
  // Switching tab (e.g. from a push tap) never leaves a stale upgrade page open.
  useEffect(() => {
    closePopup('premium-upgrade');
  }, [activeTab]);
  useUpgradeReminderRequests(userId);
  useFestivePopupRequest(userId);

  // Daily streak: once per calendar day, from day 2 on (day 1 has nothing to celebrate yet).
  const streakToCelebrate = dailyStreak?.isNewDay && dailyStreak.currentStreak >= 2 ? dailyStreak.currentStreak : 0;
  // A day-3 / 7 / 30 reward (a free Boost) is the whole point of that day's card: give it a longer wait than the usual
  // 3 minutes so a busy moment (a swipe, typing) does not make it miss its day.
  const streakReward = dailyStreak?.reward ?? null;
  const streakRewardEligible = dailyStreak?.rewardEligible ?? false;
  useEffect(() => {
    if (!streakToCelebrate) return;
    requestPopup(
      'streak-flash',
      { currentStreak: streakToCelebrate, reward: streakReward, rewardEligible: streakRewardEligible },
      streakReward ? { ttlMs: 30 * 60_000 } : undefined
    );
  }, [streakToCelebrate, streakReward, streakRewardEligible]);

  // Tapping the streak-reminder push shows the same banner with the real current progress.
  const streakFromTap = !dailyStreak?.isNewDay && showStreakBannerFromTap ? (profile?.current_streak ?? 0) : 0;
  useEffect(() => {
    if (streakFromTap >= 1) {
      requestPopup('streak-tap', {
        currentStreak: streakFromTap,
        onClosed: () => {
          setShowStreakBannerFromTap(false);
          clearNotificationParams(['tab', 'showStreak']);
        },
      });
    } else {
      cancelPopup('streak-tap');
    }
  }, [streakFromTap]);

  const fetchUserProfile = useCallback(async () => {
    if (!userId) {
      console.warn('[MainApp] No user ID provided');
      return;
    }

    try {
      // Bounded so a stalled request fails fast into the catch block below
      // instead of hanging indefinitely. This left ChatPage's full-screen
      // "Loading chats..." gate (it renders nothing else while currentUser
      // is null) stuck forever with no feedback - most visible right after a
      // notification tap wakes the app from the background, when the
      // network/session needs a moment to reconnect and this request could
      // just sit pending the whole time.
      const PROFILE_FETCH_TIMEOUT_MS = 10000;
      // The member's photos and plan only need the account id, so they are asked for together with the profile
      // instead of one after the other (three round trips became one) - and on a cold start all three are already
      // on their way from src/main.tsx (see utils/launchPrefetch.ts), so the first DripCheck fetch can begin sooner.
      const head = takeLaunchPrefetch(userId);
      const imagesPromise = head?.images ?? fetchOwnImages(userId);
      const subscriptionPromise = head?.subscription ?? fetchSubscriptionStatus(userId);
      const { data, error } = await Promise.race([
        head?.profile ?? fetchMyProfile(userId),
        new Promise<never>((_, reject) =>
          window.setTimeout(() => reject(new Error('Profile fetch timed out')), PROFILE_FETCH_TIMEOUT_MS)
        ),
      ]);

      if (error) {
        console.error('[MainApp] Profile fetch error:', error);
        toast({
          title: "Couldn't load your profile",
          description: 'Check your connection and try again.',
          variant: 'destructive',
        });
        return;
      }

      if (!data) {
        console.warn('[MainApp] No profile found for user:', userId);
        toast({
          title: 'Profile not found',
          description: "We couldn't find your profile. Please sign in again.",
          variant: 'destructive',
        });
        return;
      }

      setProfile(data as unknown as ProfileRow);

      // Distances are displayed in km or miles depending on the viewer's own
      // country - one unit app-wide, never both at once.
      setDistanceUnitCountry((data as any)?.country_code, (data as any)?.country);

      // Fetch user images for profile completion calculation
      try {
        // (image_order = -1 marks a rejected/superseded row kept only for the admin audit trail - left out by
        // fetchOwnImages, same as ProfilePage/ImageManagement, so completion here matches what the user sees.)
        const { data: images, error: imagesError } = await imagesPromise;

        if (!imagesError && images) {
          setUserImages(images);
          // Calculate profile completion using the same method as ProfilePage
          const completionResult = calculateProfileCompletion(data, images);
          setProfileCompletion(completionResult.completion);
        }
      } catch (imgErr) {
        console.error('[MainApp] Failed to fetch images for profile completion:', imgErr);
      }

      // Best-effort: silently retry moderation for any of this user's own
      // photos still stuck at 'pending' from an earlier failed attempt (see
      // invokeImageModeration.ts). Fire-and-forget - never blocks profile
      // load, and failures here are logged, not surfaced.
      if (data?.id) {
        void reconcileStuckPendingImages(data.id);
      }

      // Check premium status (must respect cancelled-but-not-expired grace period)
      if (data?.id) {
        try {
          const { data: subData, error: subError } = await subscriptionPromise;

          if (subError) {
            console.error('[MainApp] Subscription RPC failed, falling back:', subError);
            // Fallback: keep conservative behavior if RPC fails
            const { data: fallback, error: fallbackError } = await supabase
              .from('user_subscriptions')
              .select('plan_name, status, expires_at')
              .eq('user_id', data.id)
              .order('created_at', { ascending: false })
              .limit(1)
              .maybeSingle();

            if (fallbackError) {
              console.error('[MainApp] Subscription fallback failed:', fallbackError);
              // Both the RPC and the direct query failed - a transient lookup
              // failure, not a confirmed downgrade. Trust the last confirmed
              // status for this device instead of demoting a paying user to
              // the free swipe cap.
              const cachedPremium = readCachedPremiumStatus(data.id);
              setIsPremium(cachedPremium === true);
            } else {
              const entitled = isEntitledToPremium(fallback);
              setIsPremium(entitled);
              writeCachedPremiumStatus(data.id, entitled);
            }
          } else {
            const statusRaw = Array.isArray(subData) ? subData[0] : subData;
            const status = (statusRaw && typeof statusRaw === 'object')
              ? (statusRaw as { plan_name?: unknown; is_active?: unknown })
              : null;
            const entitled = Boolean(status && status.plan_name === 'premium' && status.is_active === true);
            setIsPremium(entitled);
            writeCachedPremiumStatus(data.id, entitled);
          }
        } catch (subErr) {
          console.error('[MainApp] Subscription check failed:', subErr);
          // Transient failure (network blip, thrown exception) - not a
          // confirmed status change. Fall back to the last confirmed answer.
          const cachedPremium = readCachedPremiumStatus(data.id);
          setIsPremium(cachedPremium === true);
        }
      }
    } catch (err) {
      console.error('[MainApp] Fatal error in fetchUserProfile:', err);
      toast({
        title: 'Something went wrong',
        description: "We couldn't load your account. Please close and reopen the app.",
        variant: 'destructive',
      });
    }
  }, [toast, userId]);

  const fetchUnreadCount = useCallback(async () => {
    if (!userId) return;
    try {
      // Fetch matches where current user is user1 or user2.
      // Include minimal partner fields so unread badge can match ChatPage
      // visibility - the last-message data comes from the separate,
      // properly bounded query below (unread counts themselves come from
      // the user1_unread_count/user2_unread_count columns, not from
      // inspecting individual chat rows here).
      const { data: matchesData, error: matchesError } = await supabase
        .from('matches')
        .select(`
          id,
          user1_id,
          user2_id,
          user1_unread_count,
          user2_unread_count,
          user1:profiles!matches_user1_id_fkey(id, is_archived),
          user2:profiles!matches_user2_id_fkey(id, is_archived)
        `)
        .or(`user1_id.eq.${userId},user2_id.eq.${userId}`);

      const { data: matchesWithLatestChat, error: latestChatError } = await supabase
        .from('matches')
        .select('id, chats(id, message, created_at)')
        .or(`user1_id.eq.${userId},user2_id.eq.${userId}`)
        .limit(1, { foreignTable: 'chats' })
        .order('created_at', { foreignTable: 'chats', ascending: false });

      if (matchesError) throw matchesError;
      if (latestChatError) throw latestChatError;

      type NavMatchRow = {
        id: string;
        user1_id: string;
        user2_id: string;
        user1_unread_count?: unknown;
        user2_unread_count?: unknown;
        user1?: { id?: string; is_archived?: boolean } | null;
        user2?: { id?: string; is_archived?: boolean } | null;
        chats?: Array<{ id?: string; message?: string | null; created_at?: string | null }> | null;
      };

      const latestChatByMatchId = new Map<string, { message: string; created_at: string }>();
      for (const row of ((matchesWithLatestChat || []) as NavMatchRow[])) {
        const lastChat = Array.isArray(row.chats) ? row.chats[0] : undefined;
        if (!lastChat?.created_at) continue;
        latestChatByMatchId.set(row.id, {
          message: String(lastChat.message || ''),
          created_at: String(lastChat.created_at),
        });
      }

      const rows = (matchesData || []) as NavMatchRow[];
      userMatchIdSetRef.current = new Set(rows.map((r) => r.id));

      const DORMANT_DAYS = 30;
      const DORMANT_DELETE_AFTER_DAYS_IN_EARLIER = 15;
      const MS_PER_DAY = 24 * 60 * 60 * 1000;

      // Count unread ONLY for chats visible on Chat page:
      // - include Active + Earlier conversations
      // - exclude archived partners
      // - exclude auto-deletable dormant chats (already removed from list)
      let total = 0;
      for (const row of rows) {
        const isUser1 = row.user1_id === userId;
        const partner = isUser1 ? row.user2 : row.user1;

        // ChatPage excludes archived partner chats entirely.
        if (partner?.is_archived === true) continue;

        const latest = latestChatByMatchId.get(row.id);
        const hasLastMessage = Boolean(latest?.message);
        const lastMessageTime = latest?.created_at;

        // ChatPage list includes only conversations with a last message in Active/Earlier sections.
        // New matches (no message yet) are not part of those sections.
        if (!hasLastMessage || !lastMessageTime) continue;

        // Match ChatPage auto-delete exclusion: hide chats dormant for 45+ days.
        const lastActivityMs = new Date(lastMessageTime).getTime();
        const autoDeleteThresholdMs = (DORMANT_DAYS + DORMANT_DELETE_AFTER_DAYS_IN_EARLIER) * MS_PER_DAY;
        if (Number.isFinite(lastActivityMs) && (Date.now() - lastActivityMs > autoDeleteThresholdMs)) {
          continue;
        }

        // If user is user1, count user1_unread_count (messages user1 hasn't read)
        // If user is user2, count user2_unread_count (messages user2 hasn't read)
        const unreadForUser = isUser1 ? row.user1_unread_count : row.user2_unread_count;
        const n = Number(unreadForUser) || 0;
        if (n > 0) {
          total += n;
        }
      }

      setUnreadCount(total);
    } catch (err) {
      const message =
        typeof err === 'object' && err && 'message' in err
          ? String((err as { message?: unknown }).message)
          : undefined;
      console.error('[MainApp] ❌ Error fetching unread count:', message || err);
    }
  }, [userId]);

  // Throttled unread count refresh to prevent excessive calls from realtime events
  const lastUnreadRefreshRef = useRef<number>(0);
  const throttledFetchUnreadCount = useCallback(() => {
    const now = Date.now();
    if (now - lastUnreadRefreshRef.current >= 1500) {
      lastUnreadRefreshRef.current = now;
      void fetchUnreadCount();
    }
  }, [fetchUnreadCount]);

  // Force immediate refresh (bypasses throttle) - used after explicit user actions
  const forceRefreshUnreadCount = useCallback(() => {
    lastUnreadRefreshRef.current = Date.now();
    void fetchUnreadCount();
  }, [fetchUnreadCount]);

  // Simple keyboard detection for mobile
  useEffect(() => {
    const handleViewportChange = () => {
      const visualViewport = window.visualViewport;
      if (visualViewport) {
        const heightDifference = window.innerHeight - visualViewport.height;
        setIsKeyboardOpen(heightDifference > 150);
      }
    };

    if (window.visualViewport) {
      window.visualViewport.addEventListener('resize', handleViewportChange);
      return () => {
        window.visualViewport?.removeEventListener('resize', handleViewportChange);
      };
    }
  }, []);

  // The app's actual visible height, tracked live - not assumed from 100vh/100dvh.
  // `position: fixed; inset: 0` (or 100dvh) sizes against the browser's LAYOUT
  // viewport, which on a real mobile browser (Chrome/Safari's own address bar +
  // nav buttons, not a device notch/home-indicator env() covers) can be taller
  // than what's actually visible on screen - the bottom nav then renders "correctly"
  // by CSS, but ends up sitting underneath the browser's own UI chrome, invisible.
  // window.visualViewport.height is the one number that always reflects the real,
  // currently-visible area (shrinks when the browser chrome or keyboard is showing,
  // grows back the instant either is dismissed) - driving the app's own height from
  // it directly, in JS, sidesteps any CSS viewport-unit ambiguity entirely.
  const [appViewportHeight, setAppViewportHeight] = useState<number | null>(
    () => (typeof window !== 'undefined' ? (window.visualViewport?.height ?? window.innerHeight) : null)
  );
  useEffect(() => {
    const sync = () => {
      setAppViewportHeight(window.visualViewport?.height ?? window.innerHeight);
    };
    sync();
    window.addEventListener('resize', sync);
    window.addEventListener('orientationchange', sync);
    if (window.visualViewport) {
      window.visualViewport.addEventListener('resize', sync);
      window.visualViewport.addEventListener('scroll', sync);
    }
    return () => {
      window.removeEventListener('resize', sync);
      window.removeEventListener('orientationchange', sync);
      if (window.visualViewport) {
        window.visualViewport.removeEventListener('resize', sync);
        window.visualViewport.removeEventListener('scroll', sync);
      }
    };
  }, []);
  // Register device token for push notifications (mobile only) - with error handling
  useEffect(() => {
    const registerDeviceToken = async () => {
      try {
        const { Capacitor } = await import('@capacitor/core');
        if (!Capacitor.isNativePlatform() || !userId) {
          // Silent notification handling
          return;
        }

        const { PushNotifications } = await import('@capacitor/push-notifications');
        const { FirebaseMessaging } = await import('@capacitor-firebase/messaging');
        
        // Add ALL listeners FIRST before calling register()
        PushNotifications.addListener('registrationError', (error) => {
          console.error('[MainApp] Push registration error:', error);
        });
        
        // Notification taps are handled in ONE place only: the push service's
        // own listener, which calls the nav handler registered below. A second
        // listener used to live here with its own (different) routing and both
        // fired on every tap, so taps landed unpredictably - do not re-add it.
        
        
        // Add foreground notification listener
        PushNotifications.addListener('pushNotificationReceived', (notification) => {
          // Notification will be handled by the in-app toast
        });
        
        // Add token listener for APNS token (iOS needs this to trigger FCM)
        PushNotifications.addListener('registration', async (token) => {
          
          // For iOS, we need to get the FCM token from Firebase Messaging
          if (Capacitor.getPlatform() === 'ios') {
            try {
              const { token: fcmToken } = await FirebaseMessaging.getToken();
              
              // Save FCM token to database
              await savePushToken(fcmToken);
            } catch (error) {
              console.error('[MainApp] ❌ Failed to get FCM token:', error);
              // Fallback to APNS token (won't work with FCM but better than nothing)
              await savePushToken(token.value);
            }
          } else {
            // Android token is already FCM token
            await savePushToken(token.value);
          }
        });
        
        // Helper function to save token
        const savePushToken = async (tokenValue: string) => {
          // Verify user is authenticated before saving
          const { data: { user: currentUser } } = await supabase.auth.getUser();
          
          if (!currentUser) {
            console.error('[MainApp] Cannot save push token - user not authenticated');
            return;
          }
          
          try {
            const { data, error } = await supabase.from('push_tokens').upsert({
              user_id: currentUser.id,
              token: tokenValue,
              platform: Capacitor.getPlatform(),
              updated_at: new Date().toISOString()
            }, {
              onConflict: 'user_id,platform' // Match the unique constraint
            }).select();
            
            if (error) {
              console.error('[MainApp] ❌ Failed to save push token:', error);
              console.error('[MainApp] Error code:', error.code);
              console.error('[MainApp] Error details:', error.details);
              console.error('[MainApp] Error hint:', error.hint);
            }
          } catch (error) {
            console.error('[MainApp] 💥 Exception saving push token:', error);
          }
        };
        
        // Launch never asks for permission (the app works with notifications off; the ask comes after the member's first like or
        // match - src/services/pushPermission.ts). A phone that already allowed them just registers this device again.
        const status = await readPushStatus();

        // Report the answer straight away (useActivityTracker also reports it
        // on every open) so a "no" stops pushes being attempted at once.
        if (status) {
          supabase
            .rpc('record_app_open', { p_notification_permission: status })
            .then(() => undefined, () => undefined);
        }

        if (launchAction(status) === 'register') {
          try {
            await PushNotifications.register();
          } catch (regError) {
            console.error('[MainApp] Push registration failed:', regError);
          }
        }
      } catch (err) {
        console.error('[MainApp] Push notification setup error:', err);
        // Don't throw error to prevent app crash
      }
    };
    
    // Add a small delay to prevent race conditions
    setTimeout(registerDeviceToken, 1000);
  }, [userId]);

  const ensureWindowCaches = useCallback(() => {
    if (typeof window === 'undefined') return;
    if (!window.likedMeCache) {
      window.likedMeCache = new Map<string, LikedMeCacheValue>();
    }
    if (!window.chatMatchesCache) {
      window.chatMatchesCache = new Map<string, ChatMatchesCacheValue>();
    }
    if (!window.circleCache) {
      window.circleCache = new Map<string, CircleCacheValue>();
    }
    if (!window.circleRowsCache) {
      window.circleRowsCache = new Map<string, CircleRowsCacheValue>();
    }
  }, []);

  // Global Circle preloader - mirrors preloadChatMatches/preloadLikedMeData
  // below so Circle gets the same "already warm by the time you tap the tab"
  // treatment instead of always starting from a blank loading spinner.
  // Skips the fetch entirely when the cache is still fresh - this ran
  // unconditionally on every single switch to the Circle tab (it's called
  // from the activeTab effect below), re-fetching and overwriting
  // window.circleCache even seconds after it was already populated, which
  // is what made Circle look like it reloaded on every visit despite
  // CirclePage's own cache-first read.
  // Reads profile/plan through a ref so this callback stays stable: when it changed with them, every profile or
  // plan update re-ran the preload effect below (language lookup x3, Circle pool fetched twice at launch).
  const circleInputsRef = useRef<{ profile: ProfileRow | null; isPremium: boolean | undefined }>({ profile: null, isPremium: undefined });
  useEffect(() => {
    circleInputsRef.current = { profile, isPremium };
  }, [profile, isPremium]);
  const preloadCircleData = useCallback(async (targetUserId: string) => {
    ensureWindowCaches();
    const { profile: viewer, isPremium: viewerPremium } = circleInputsRef.current;
    if (!viewer) return;
    const cached = window.circleCache?.get(targetUserId);
    if (cached && Date.now() - cached.timestamp < CIRCLE_CACHE_TTL_MS) return;
    try {
      const pool = await fetchCirclePool(viewer, viewerPremium);
      window.circleCache?.set(targetUserId, { pool, timestamp: Date.now() });
      writeCirclePoolCache(targetUserId, pool);
    } catch {
      // Silently handle preload errors - CirclePage falls back to its own
      // live fetch if no cache ends up populated.
    }
  }, [ensureWindowCaches]);

  // One request per tab preload at a time, and none again within a few seconds of the last one finishing (tab
  // switches and the launch timers used to start the same chat / Liked Me / Circle reads side by side).
  const preloadRunsRef = useRef(new Map<string, { running: Promise<void> | null; doneAt: number }>());
  const preloadOnce = useCallback((key: string, run: () => Promise<void>): Promise<void> => {
    const runs = preloadRunsRef.current;
    const prev = runs.get(key);
    if (prev?.running) return prev.running;
    if (prev && Date.now() - prev.doneAt < 3000) return Promise.resolve();
    const running = run().catch(() => {}).finally(() => {
      runs.set(key, { running: null, doneAt: Date.now() });
    });
    runs.set(key, { running, doneAt: 0 });
    return running;
  }, []);

  // Global liked me preloader function
  const preloadLikedMeData = useCallback(async (targetUserId: string) => {
    // Who liked you is Premium; LikedMePage shows free members the teaser and never reads this cache. (Plan read
    // through circleInputsRef - same value as isPremium - so this callback stays stable and the warm-up effect
    // does not re-run when the plan answer arrives.)
    if (circleInputsRef.current.isPremium !== true) return;
    ensureWindowCaches();
    try {
      // 1. Get all likes for this user
      const { data: likes, error: likesError } = await supabase
        .from('likes')
        .select('liker_id, created_at')
        .eq('liked_id', targetUserId);
      
      if (likesError) throw likesError;
      if (!likes || likes.length === 0) {
        // Cache empty result
        window.likedMeCache?.set(targetUserId, {
          likers: [],
          userImages: {},
          timestamp: Date.now(),
        });
        return;
      }

      // 2. Get all matches and blocks in one go
      const [matchesRes, blocksRes] = await Promise.all([
        supabase
          .from('matches')
          .select('user1_id, user2_id')
          .or(`user1_id.eq.${targetUserId},user2_id.eq.${targetUserId}`),
        supabase
          .from('blocks')
          .select('blocked_id, blocker_id')
          .or(`blocker_id.eq.${targetUserId},blocked_id.eq.${targetUserId}`)
      ]);

      if (matchesRes.error) throw matchesRes.error;
      if (blocksRes.error) throw blocksRes.error;

      const matches = matchesRes.data || [];
      const blockedUsers = blocksRes.data || [];
      const matchedIds = matches.map(match =>
        match.user1_id === targetUserId ? match.user2_id : match.user1_id
      );
      const blockedIds = blockedUsers.map(block =>
        block.blocker_id === targetUserId ? block.blocked_id : block.blocker_id
      );

      // 3. Filter likerIds
      const likerIds = likes
        .map(like => like.liker_id)
        .filter(id => !matchedIds.includes(id) && !blockedIds.includes(id));

      if (likerIds.length === 0) {
        // Cache empty result
        window.likedMeCache?.set(targetUserId, {
          likers: [],
          userImages: {},
          timestamp: Date.now(),
        });
        return;
      }

      // 4. Fetch all profiles in one go
      const { data: profiles, error: profileError } = await supabase
        .from('profiles')
        .select(PUBLIC_PROFILE_COLUMNS)
        .in('id', likerIds)
        .neq('is_admin', true);

      if (profileError) throw profileError;

      const likers = (profiles || []) as unknown as LikedMeCacheValue['likers'];

      // 5. Fetch first images for these profiles
      let imagesData = null;
      if (likerIds.length > 0) {
        const { data: approvedImages, error: imagesError } = await supabase
          .from('user_images')
          .select('user_id, image_url, image_order')
          .in('user_id', likerIds)
          .eq('is_approved', true)
          .neq('image_order', -1)
          .order('image_order', { ascending: true });

        if (imagesError && imagesError.message.includes('does not exist')) {
          const { data: fallbackImages, error: fallbackError } = await supabase
            .from('user_images')
            .select('user_id, image_url, image_order')
            .in('user_id', likerIds)
            .order('image_order', { ascending: true });

          if (fallbackError) throw fallbackError;
          imagesData = fallbackImages;
        } else if (imagesError) {
          throw imagesError;
        } else {
          imagesData = approvedImages;
        }
      }

        // Progressive Image Loading for LikedMe
        const imageMap: { [key: string]: string[] } = {};
        if (imagesData) {
          for (const img of imagesData) {
            if (!imageMap[img.user_id]) {
              // Only store 1 image per user for maximum speed initially
              imageMap[img.user_id] = [img.image_url];
            }
          }
        }
        
        window.likedMeCache?.set(targetUserId, {
          likers,
          userImages: imageMap,
          timestamp: Date.now(),
          fullyLoaded: false,
        });

        // Progressive loading: Load remaining images in background
        setTimeout(async () => {
          if (likerIds.length > 0) {
            try {
              const { data: allImages } = await supabase
                .from('user_images')
                .select('user_id, image_url, image_order')
                .in('user_id', likerIds)
                .eq('is_approved', true)
          .neq('image_order', -1)
                .order('image_order', { ascending: true });

              if (allImages) {
                const fullImageMap: { [key: string]: string[] } = {};
                for (const img of allImages) {
                  if (!fullImageMap[img.user_id]) {
                    fullImageMap[img.user_id] = [];
                  }
                  fullImageMap[img.user_id].push(img.image_url);
                }

                // Update cache with all images
                const existingCache = window.likedMeCache?.get(targetUserId);
                if (existingCache) {
                  existingCache.userImages = fullImageMap;
                  existingCache.fullyLoaded = true;
                }
              }
            } catch (error) {
              // Silently handle errors
            }
          }
        }, 1000); // Load additional images after 1 second
    } catch (error) {
      // Silently handle preload errors
    }
  }, [ensureWindowCaches]);

  // Global chat preloader function - needs to match ChatPage cache
  const preloadChatMatches = useCallback(async (targetUserId: string) => {
    ensureWindowCaches();
    try {
      const { data: matches, error } = await supabase
        .from('matches')
        .select(`
          *,
          user1:profiles!matches_user1_id_fkey(id, first_name, last_name, is_admin),
          user2:profiles!matches_user2_id_fkey(id, first_name, last_name, is_admin),
          chats(id, message, created_at, sender_id)
        `)
        .or(`user1_id.eq.${targetUserId},user2_id.eq.${targetUserId}`)
        .order('created_at', { ascending: false })
        .limit(1, { foreignTable: 'chats' })
        .order('created_at', { foreignTable: 'chats', ascending: false });

      if (error) throw error;

      const processedMatches = (matches?.map(match => {
        const partner = match.user1_id === targetUserId ? match.user2 : match.user1;
        const lastMessage = match.chats?.[0];
        let unreadCount = 0;
        if ('user1_unread_count' in match && 'user2_unread_count' in match) {
          unreadCount = match.user1_id === targetUserId ? Number(match.user1_unread_count) : Number(match.user2_unread_count);
        }
        if (!Number.isFinite(unreadCount) || unreadCount < 0) unreadCount = 0;
        return {
          ...match,
          partner,
          last_message_obj: lastMessage,
          unread_messages: unreadCount,
          id: match.id,
          first_name: partner?.first_name || '',
          last_name: partner?.last_name || '',
          last_message: lastMessage?.message || '',
          last_message_time: lastMessage?.created_at || match.created_at
        };
      }) || [])
        .sort((a, b) => {
          const aTime = new Date(a.last_message_time || a.created_at).getTime();
          const bTime = new Date(b.last_message_time || b.created_at).getTime();
          return bTime - aTime;
        });

      // Store in cache for ChatPage to use
      window.chatMatchesCache?.set(targetUserId, {
        matches: processedMatches,
        timestamp: Date.now(),
      });
    } catch (error) {
      // Silently handle preload errors
    }
  }, [ensureWindowCaches]);

  // Initialize push notifications silently in background
  const {
    isInitialized: pushInitialized,
    isSupported: pushSupported,
    deviceToken,
    error: pushError,
    recordUserActivity
  } = usePushNotifications(userId);
  
  

  // Record activity on tab changes and meaningful interactions
  useEffect(() => {
    recordUserActivity();
  }, [activeTab, recordUserActivity]);

  // The push icon badge (iOS aps.badge / Android setNumber, both driven by
  // profiles.badge_count - see send-push-notification) only ever goes UP,
  // incremented by 1 per push sent server-side. Resetting it back to 0 is
  // this app's job, whenever the user actually opens/returns to it - both
  // on cold start and every time the app comes back to the foreground.
  useEffect(() => {
    if (!userId) return;

    const resetBadge = () => {
      supabase.rpc('reset_badge_count').then(({ error }) => {
        if (error) console.error('Failed to reset badge count:', error);
      });
    };

    resetBadge();
    const listenerPromise = App.addListener('resume', resetBadge);
    return () => {
      listenerPromise.then((listener) => listener.remove()).catch(() => {});
    };
  }, [userId]);

  // If the initial profile load never completed (see the timeout in
  // fetchUserProfile above), retry it the moment the app comes back to the
  // foreground - the exact point the network/session has usually recovered.
  // Without this, a stalled first attempt left the user stuck on whichever
  // tab's loading gate depends on profile (e.g. ChatPage's full-screen
  // "Loading chats...") with nothing to ever trigger a second try.
  useEffect(() => {
    if (!userId) return;
    const retryIfStillMissing = () => {
      if (!profile) void fetchUserProfile();
    };
    const listenerPromise = App.addListener('resume', retryIfStillMissing);
    return () => {
      listenerPromise.then((listener) => listener.remove()).catch(() => {});
    };
  }, [userId, profile, fetchUserProfile]);

  // Keep premium state and the unread badge fresh while the app stays open. isPremium used to be
  // read once at start-up (and after a profile edit), so a purchase confirmed by the server, an
  // admin grant or an expiry never reached Liked Me / Circle / Break the ice until the app was
  // restarted. Now: a realtime change to this member's subscription row re-checks it straight away,
  // and coming back to the app (after any time in the background) re-checks premium + unread,
  // because realtime events are lost while the socket is asleep.
  useEffect(() => {
    if (!userId) return undefined;
    let lastRun = 0;
    const refreshPremium = async () => {
      try {
        // Always a fresh answer here (a realtime change to the subscription row, or coming back to the app).
        const { data: subData, error: subError } = await fetchSubscriptionStatus(userId, { fresh: true });
        if (subError) return; // transient failure: keep the last known state
        const statusRaw = Array.isArray(subData) ? subData[0] : subData;
        const status = (statusRaw && typeof statusRaw === 'object')
          ? (statusRaw as { plan_name?: unknown; is_active?: unknown })
          : null;
        const entitled = Boolean(status && status.plan_name === 'premium' && status.is_active === true);
        setIsPremium(entitled);
        writeCachedPremiumStatus(userId, entitled);
      } catch {
        // keep the last known state
      }
    };
    const onResume = () => {
      if (typeof document !== 'undefined' && document.hidden) return;
      const now = Date.now();
      if (now - lastRun < 20_000) return;
      lastRun = now;
      void refreshPremium();
      void fetchUnreadCount();
    };
    document.addEventListener('visibilitychange', onResume);
    window.addEventListener('online', onResume);
    const listenerPromise = App.addListener('resume', onResume);
    const channel = supabase
      .channel(uniqueTopic(`premium-live-${userId}`))
      .on('postgres_changes', { event: '*', schema: 'public', table: 'user_subscriptions', filter: `user_id=eq.${userId}` }, () => {
        void refreshPremium();
      })
      .subscribe();
    return () => {
      document.removeEventListener('visibilitychange', onResume);
      window.removeEventListener('online', onResume);
      listenerPromise.then((listener) => listener.remove()).catch(() => {});
      void supabase.removeChannel(channel);
    };
  }, [userId, fetchUnreadCount]);

  // Match follow-ups: a card the server has due ("Did you go on a date with Ama?") on launch and on resume.
  useEffect(() => {
    if (!userId) return;
    const ask = () => {
      if (typeof document !== 'undefined' && document.hidden) return;
      void maybeRequestFollowUp(userId);
    };
    const first = window.setTimeout(ask, 4000);
    document.addEventListener('visibilitychange', ask);
    const listenerPromise = App.addListener('resume', ask);
    return () => {
      window.clearTimeout(first);
      document.removeEventListener('visibilitychange', ask);
      listenerPromise.then((listener) => listener.remove()).catch(() => {});
    };
  }, [userId]);

    // Silent push notification initialization - no user notifications
  useEffect(() => {
    if (pushSupported && !pushError) {
      // Silently initialize notifications
    }
  }, [pushSupported, pushError]);

  // The member's chosen app language: once per account (it used to be re-read on every profile/plan update).
  useEffect(() => {
    if (!userId) return;
    loadUserLanguage(userId).catch(() => {});
  }, [userId]);

  // Tab data warm-up: the open tab's data straight away, the other tabs' once the launch has settled (see
  // launchSettled) and then every minute, so switching tabs shows data at once.
  const profileLoaded = !!profile;
  useEffect(() => {
    if (!userId) return undefined;
    const warmTab = (tab: string) => {
      if (tab === 'chat') void preloadOnce('chat', () => preloadChatMatches(userId));
      else if (tab === 'liked') void preloadOnce('liked', () => preloadLikedMeData(userId));
      else if (tab === 'circle') void preloadOnce('circle', () => preloadCircleData(userId));
    };
    warmTab(activeTab);
    if (!launchSettled) return undefined;
    const others = ['chat', 'liked', 'circle'].filter((tab) => tab !== activeTab);
    const timeout = setTimeout(() => others.forEach(warmTab), 1000);
    const interval = setInterval(() => others.forEach(warmTab), 60000);
    return () => {
      clearTimeout(timeout);
      clearInterval(interval);
    };
    // profileLoaded / isPremium: the Circle preload needs the viewer's profile and Liked Me only preloads for Premium,
    // so this runs again once those answers have arrived.
  }, [activeTab, launchSettled, profileLoaded, isPremium, preloadOnce, preloadChatMatches, preloadLikedMeData, preloadCircleData, userId]);

  // Listen for new match events to refresh chat data
  useEffect(() => {
    if (!userId) return;
    
    const handleNewMatch = (event: CustomEvent) => {
      if (event.detail.userId === userId) {
        // Reload chat matches in background
        void preloadChatMatches(userId);
        // Update unread count
        void fetchUnreadCount();
      }
    };
    
    window.addEventListener('newMatch', handleNewMatch as EventListener);
    
    return () => {
      window.removeEventListener('newMatch', handleNewMatch as EventListener);
    };
  }, [fetchUnreadCount, preloadChatMatches, userId]);

  // Initial load / user change: fetch profile + unread once.
  // Do not refetch unread purely on tab switch; it should only change due to realtime events or reading a thread.
  useEffect(() => {
    if (!userId) return;
    void fetchUserProfile();

    // Same delay everywhere so the unread badge appears at the same moment on Android and iOS
    // (it is one small count query, cheap enough not to need extra deferral on Android).
    const unreadDelayMs = 700;
    const unreadTimer = window.setTimeout(() => {
      void fetchUnreadCount();
    }, unreadDelayMs);

    return () => {
      window.clearTimeout(unreadTimer);
    };
  }, [fetchUnreadCount, fetchUserProfile, userId]);

  // Warm secondary tab bundles after startup so first tab switch feels instant.
  useEffect(() => {
    if (!profile || !launchSettled) return;

    const warm = () => {
      void import('@/components/ChatPage');
      void import('@/components/LikedMePage');
      void import('@/components/ProfilePage');
      void import('@/components/CirclePage');
    };

    const warmDelayMs = 300;
    const timer = window.setTimeout(() => {
      const w = window as Window & {
        requestIdleCallback?: (callback: () => void) => number;
      };

      if (typeof w.requestIdleCallback === 'function') {
        w.requestIdleCallback(() => warm());
      } else {
        warm();
      }
    }, warmDelayMs);

    return () => window.clearTimeout(timer);
  }, [profile, launchSettled]);

  // Circle builds its Recommended/Similar rows and loads their photos when it
  // first mounts - only its people list was preloaded - so opening it the
  // first time took a moment, while Chat and Profile opened instantly. Mount
  // it hidden once the app has settled after launch (after Discover's first
  // cards, when the phone is idle), so it's ready before it's opened.
  const circleVisited = visitedTabs.has('circle');
  // A boolean, so these realtime channels aren't torn down and re-made whenever another tab is first visited.
  const chatVisited = visitedTabs.has('chat');
  // The hidden mount waits for the Circle pool preload (shared with the tab warm-up above), so CirclePage finds it
  // cached instead of fetching the same pool again side by side.
  useEffect(() => {
    if (!userId || !launchSettled || circleVisited || !profileLoaded) return undefined;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void preloadOnce('circle', () => preloadCircleData(userId)).then(() => {
        if (cancelled) return;
        const mount = () => setVisitedTabs((prev) => (prev.has('circle') ? prev : new Set(prev).add('circle')));
        const w = window as Window & { requestIdleCallback?: (callback: () => void) => number };
        if (typeof w.requestIdleCallback === 'function') w.requestIdleCallback(mount);
        else mount();
      });
    }, isAndroidPlatform() ? 2000 : 1200);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [userId, launchSettled, circleVisited, profileLoaded, preloadOnce, preloadCircleData]);

  useEffect(() => {
    if (!userId) return;
    // Once the Chat tab has been visited, it stays mounted (hidden, not
    // unmounted - see the visitedTabs render logic below) and keeps its own
    // equivalent matches subscriptions alive for the rest of the session,
    // already forwarding every relevant change to forceRefreshUnreadCount
    // via its onUnreadChange prop. Without this bail, both this component
    // and ChatPage would run near-duplicate matches subscriptions
    // indefinitely once Chat has ever been opened once - real, unnecessary
    // realtime connection overhead that only grows with concurrent users.
    if (chatVisited) return;

    // Use two filtered subscriptions for better performance (matches user1 or user2)
    const channel1 = supabase
      .channel(uniqueTopic(`nav-matches-user1-${userId}`))
      .on('postgres_changes', {
        event: '*',
        schema: 'public',
        table: 'matches',
        filter: `user1_id=eq.${userId}`
      }, () => {
        throttledFetchUnreadCount();
      })
      .subscribe();

    const channel2 = supabase
      .channel(uniqueTopic(`nav-matches-user2-${userId}`))
      .on('postgres_changes', {
        event: '*',
        schema: 'public',
        table: 'matches',
        filter: `user2_id=eq.${userId}`
      }, () => {
        throttledFetchUnreadCount();
      })
      .subscribe();

    return () => {
      supabase.removeChannel(channel1);
      supabase.removeChannel(channel2);
    };
  }, [throttledFetchUnreadCount, userId, chatVisited]);

  // Refresh unread badge based on chat events addressed to the user - see
  // the identical visitedTabs('chat') bail above; ChatPage's own copy of
  // this subscription already forwards every event here via onUnreadChange
  // once it's mounted.
  useEffect(() => {
    if (!userId) return;
    if (chatVisited) return;

    // Filtered server-side by recipient_id (see the chats.recipient_id
    // migration) instead of subscribing to every INSERT/UPDATE on the whole
    // table and filtering client-side after receiving it - that old pattern
    // broadcasts every message any user sends to every connected client.
    const channel = supabase
      .channel(uniqueTopic(`nav-chats-${userId}`))
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'chats',
          filter: `recipient_id=eq.${userId}`,
        },
        (payload) => {
          const row = payload.new as { match_id?: string; sender_id?: string; is_read?: boolean | null };
          if (!row?.match_id) return;
          if (row.sender_id === userId) return;
          if (row.is_read === true) return;
          throttledFetchUnreadCount();
        }
      )
      .on(
        'postgres_changes',
        {
          event: 'UPDATE',
          schema: 'public',
          table: 'chats',
          filter: `recipient_id=eq.${userId}`,
        },
        () => {
          // Read receipts will come through as UPDATEs; refresh either way.
          throttledFetchUnreadCount();
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [throttledFetchUnreadCount, userId, chatVisited]);

  const handleNavigateToChat = useCallback(() => {
    setActiveTab('chat');
  }, []);

  // Break the ice: open the conversation a hello created (or just the Chat tab).
  const openChatForIcebreaker = useCallback((matchId?: string | null) => {
    if (matchId) setChatDeepLinkMatchId(matchId);
    else setChatListSignal((n) => n + 1);
    setActiveTab('chat');
  }, []);
  const openPremiumForIcebreaker = useCallback(() => {
    requestPopup('premium-upgrade', {});
  }, []);

  const handleShowTerms = useCallback(() => {
    setShowTerms(true);
  }, []);

  const handleShowPrivacy = useCallback(() => {
    setShowPrivacy(true);
  }, []);

  const handleBackFromTerms = useCallback(() => {
    setShowTerms(false);
  }, []);

  const handleBackFromPrivacy = useCallback(() => {
    setShowPrivacy(false);
  }, []);

  // Memoize tab change handler to prevent re-creating function on every render

  // Android hardware back: from any other tab go back to Discover first instead
  // of dropping straight out of the app (the platform convention). Overlays and
  // the open chat conversation register their own handlers later in the stack,
  // so they still close first; on Discover itself back keeps its default.
  useBackClose(activeTab !== 'dripcheck', () => handleTabChange('dripcheck'), { escape: false });

  // The single in-app destination for a tapped notification while the app is
  // running. Mirrors resolveNotificationRoute (used for cold starts), but
  // switches tabs in place - no page reload - and hands the exact conversation
  // or Circle profile to the tab that opens it.
  useEffect(() => {
    setNotificationNavHandler((type, data) => {
      const action = data?.action as string | undefined;
      const profileId = data?.profileId as string | undefined;
      const chatId = data?.chatId as string | undefined;
      const showStreakBanner = data?.showStreakBanner === true || data?.showStreakBanner === 'true';

      // action wins over type (a broadcast can carry both - type there only
      // picks the notification's channel/sound) - matches
      // resolveNotificationRoute, which this handler had drifted out of sync
      // with: an explicit open_discover tap was falling through to whatever
      // `type` happened to be instead of landing on Discover.
      if (action === 'open_discover') {
        handleTabChange('dripcheck');
        if (showStreakBanner) setShowStreakBannerFromTap(true);
        return;
      }
      // Boost pushes ("Boost is on", "Your boost has ended", "Good time to boost"): Discover, plus the boost sheet
      // when a boost can be started (a running one shows in the header timer).
      if (action === 'open_boost') {
        handleTabChange('dripcheck');
        void loadBoost(true);
        requestBoostFocus();
        return;
      }
      if (action === 'open_suggestion' && typeof data?.suggestionId === 'string') {
        setSuggestionToOpen(data.suggestionId);
        handleTabChange('dripcheck');
        return;
      }
      if (action === 'open_premium') {
        handleTabChange('dripcheck');
        requestPopup('premium-upgrade', {});
        return;
      }
      if (action === 'open_invite') {
        handleTabChange('profile');
        return;
      }
      if (action === 'open_games') {
        // /games is its own top-level route, not a tab on "/" - a tab switch
        // here would do nothing, since the app isn't even on "/" once this
        // fires. Matches resolveNotificationRoute's '/games' for the
        // cold-start/no-handler path (see navigateFromNotification).
        navigate('/games');
        return;
      }
      if (action === 'open_circle_profile' && profileId) {
        setCircleDeepLinkProfileId(profileId);
        handleTabChange('circle');
        return;
      }
      if (action === 'open_chat') {
        // The "say hi to Kayla" nudge about one match names that conversation: open exactly it (as resolveNotificationRoute
        // does on a cold start). Pushes that name none - campaigns, the grouped nudge - open the Chat list.
        const nudgedMatchId = chatId || (typeof data?.matchId === 'string' ? (data.matchId as string) : undefined);
        if (nudgedMatchId && nudgedMatchId !== 'null') {
          setChatDeepLinkMatchId(nudgedMatchId);
        } else {
          setChatListSignal((n) => n + 1);
        }
        handleTabChange('chat');
        return;
      }
      // Older pushes for a hello: hellos are normal chats now, so this just opens the Chat list.
      if (action === 'open_icebreakers') {
        setChatListSignal((n) => n + 1);
        handleTabChange('chat');
        return;
      }
      // Scheduled messages pick the screen a tap opens (tap_action).
      const actionTabs: Record<string, string> = {
        open_liked: 'liked',
        open_liked_me: 'liked',
        open_profile: 'profile',
        open_circle: 'circle',
      };
      if (action && actionTabs[action]) {
        handleTabChange(actionTabs[action]);
        return;
      }
      // A message opens its conversation (switching from any other open
      // one). A new match - or a message that doesn't say which conversation
      // - shows the Chat list, closing whatever conversation is open.
      if (type === 'message' && chatId) {
        setChatDeepLinkMatchId(chatId);
        handleTabChange('chat');
        return;
      }
      // A new match opens that conversation too, so "Say hello" is one tap away.
      const newMatchId = data?.matchId as string | undefined;
      if (type === 'match' && newMatchId) {
        setChatDeepLinkMatchId(newMatchId);
        handleTabChange('chat');
        return;
      }
      if (type === 'message' || type === 'match') {
        setChatListSignal((n) => n + 1);
        handleTabChange('chat');
        return;
      }
      if (type === 'like') {
        handleTabChange('liked');
        return;
      }
      if (type === 'image_rejected') {
        handleTabChange('profile');
        return;
      }
      handleTabChange('dripcheck');
    });
    return () => setNotificationNavHandler(null);
  }, [handleTabChange, navigate]);

  // A Premium-offer push opened cold: the route carries ?premium_offer=1 (the in-app tap is handled by the nav handler above).
  useEffect(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      if (params.get('premium_offer') !== '1') return;
      params.delete('premium_offer');
      const qs = params.toString();
      window.history.replaceState(window.history.state, '', `${window.location.pathname}${qs ? `?${qs}` : ''}`);
      requestPopup('premium-upgrade', {});
    } catch {
      // ignore
    }
  }, []);

  // Open a smart suggestion: Premium -> that person's profile in Circle; free -> the Premium page with a teaser
  // (what they have in common, never who). The server decides which (get_smart_suggestion).
  useEffect(() => {
    if (!suggestionToOpen || !userId) return undefined;
    let cancelled = false;
    (async () => {
      const { data } = await (supabase as unknown as {
        rpc: (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>;
      }).rpc('get_smart_suggestion', { p_id: suggestionToOpen });
      if (cancelled) return;
      setSuggestionToOpen(null);
      const s = (data ?? {}) as { ok?: boolean; locked?: boolean; available?: boolean; profile_id?: string; tease?: string | null; reason?: string | null; age?: number | null; city?: string | null };
      if (!s.ok) return;
      if (!s.locked && s.profile_id && s.available !== false) {
        setCircleDeepLinkProfileId(s.profile_id);
        handleTabChange('circle');
        return;
      }
      if (s.locked) {
        const where = [s.age, s.city].filter(Boolean).join(', ');
        requestPopup('premium-upgrade', {
          teaser: {
            title: s.tease ? `${s.tease} could be your type` : 'Someone could be your type',
            detail: [s.reason, where].filter(Boolean).join(' · ') || null,
          },
        });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [suggestionToOpen, userId, handleTabChange]);

  // Android's custom notification service updates the URL without reloading
  // the app. Consume that route immediately when the WebView is already open.
  useEffect(() => {
    const handleNativeRoute = () => {
      const params = new URLSearchParams(window.location.search);
      const tab = params.get('tab');
      if (tab === 'circle') {
        const profileId = params.get('circleUserId');
        if (profileId) setCircleDeepLinkProfileId(profileId);
        handleTabChange('circle');
      } else if (tab === 'chat') {
        const matchId = params.get('matchId');
        if (matchId) setChatDeepLinkMatchId(matchId);
        else setChatListSignal((n) => n + 1);
        handleTabChange('chat');
      } else if (tab === 'liked' || tab === 'profile' || tab === 'dripcheck') {
        handleTabChange(tab);
        if (tab === 'dripcheck' && params.get('suggestion')) setSuggestionToOpen(params.get('suggestion'));
        // Streak-reminder tap (route /?tab=dripcheck&showStreak=1).
        if (tab === 'dripcheck' && params.get('showStreak') === '1') setShowStreakBannerFromTap(true);
      }
    };
    window.addEventListener('popstate', handleNativeRoute);
    return () => window.removeEventListener('popstate', handleNativeRoute);
  }, [handleTabChange]);

  if (!userId) {
    return (
      <div className="min-h-fill flex items-center justify-center bg-gradient-to-br from-pink-50 to-purple-50 p-4">
        <div className="text-center bg-white rounded-lg p-8 shadow-lg max-w-md w-full">
          <h2 className="text-xl font-bold text-gray-800 mb-4">{t('errors.noUserData')}</h2>
          <p className="text-gray-600 mb-6">{t('errors.unableToLoadUser')}</p>
          <Button variant="primary" size="md"
            onClick={onLogout}
           
          >
            {t('auth.backToLogin')}
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div
      className="w-full bg-black"
      style={{
        margin: 0,
        padding: 0,
        position: 'fixed',
        top: 0,
        left: 0,
        right: 0,
        // Prefer the live-tracked visualViewport height (see appViewportHeight above)
        // over any CSS viewport unit - it's the one source of truth for what's
        // actually visible right now, not what the layout viewport claims. Falls
        // back to 100dvh (which itself falls back to 100vh in browsers that don't
        // understand the unit - an unsupported value is simply ignored, leaving the
        // previous declaration in effect) only before the very first measurement.
        height: appViewportHeight != null ? `${appViewportHeight}px` : '100dvh',
        bottom: 'auto',
        overflow: 'hidden',
        // Landscape on a notched/rounded-corner device puts the notch or a rounded
        // corner on the LEFT or RIGHT edge instead of top/bottom - env() reports
        // that as inset-left/right, not inset-top/bottom, so it's a separate pair
        // of insets from the header/nav's own top/bottom handling below.
        paddingLeft: 'env(safe-area-inset-left, 0px)',
        paddingRight: 'env(safe-area-inset-right, 0px)',
        boxSizing: 'border-box',
      }}
    >
      {/* Make this parent the scrolling container so sticky children (header/nav) stick relative to it */}
      <div className="w-full h-full flex flex-col bg-black relative shadow-md" style={{ margin: 0, padding: 0 }}>
        
        {/* Fixed Header - always visible */}
          {/* Fixed Header */}
          {!showTerms && !showPrivacy && (
            <div
              data-driplove-global-header
              // A real flex child (first item in MainApp's own flex column), not
              // position: fixed - its natural rendered height is what pushes the
              // content below it down, guaranteed by the browser's own layout
              // engine. No JS measurement, no CSS var, no timing race: the
              // content area below can never start any higher than this box's
              // real bottom edge, on any device, on the very first frame.
              className="relative w-full z-50 flex-shrink-0"
              style={{
                margin: 0,
                padding: 0,
                // Same compact, fully solid bar sized to its own content on
                // every tab - this box's own size never changes. The pink
                // border is drawn by a dedicated overlay div (last child
                // below), not this element's own `border`, so it always
                // paints on top of the feather tail instead of the two
                // fighting over the exact same shared bottom-edge pixels.
                pointerEvents: 'none',
              }}
            >
              {/* Background - fully solid, no fade, clipped to match the rounded
                  bottom corners of the pink border. */}
              <div
                aria-hidden="true"
                className="absolute inset-0"
                style={{
                  // 95% opaque: a backdrop blur here is invisible but costs GPU
                  // time on every frame on weak devices, so there isn't one.
                  background: 'rgba(0,0,0,0.95)',
                  borderBottomLeftRadius: '18px',
                  borderBottomRightRadius: '18px',
                }}
              />
              <div
                className="relative flex justify-between items-center"
                style={{
                  // env(safe-area-inset-top) is now reliable on Android too (see
                  // @capacitor-community/safe-area setup in src/main.tsx), so this no
                  // longer needs a platform branch with a hardcoded Android guess.
                  // Floor nudged up from 8px to 16px - a bit of breathing room above
                  // the logo/header text even on devices with no safe-area inset.
                  // The extra +8px on top of the safe-area inset itself (and raised
                  // ceiling to match) gives a bit more clearance below the safe area
                  // on notched/Dynamic Island devices, where the header previously
                  // sat right at its edge.
                  paddingTop: 'var(--header-top-pad)',
                  // Scales with viewport width instead of a fixed px-4 py-2, so a
                  // narrow/small-screen Android phone gets a proportionally smaller
                  // header instead of the same absolute padding as a large phone.
                  paddingLeft: 'clamp(10px, 4vw, 16px)',
                  paddingRight: 'clamp(10px, 4vw, 16px)',
                  paddingBottom: 'clamp(6px, 2vw, 8px)',
                }}
              >
                <HeaderLogo />
                <div className="text-right">
                  <div
                    className="font-brush font-bold"
                    style={{
                      color: '#ffffff',
                      // Script fonts read smaller than a sans font at the same
                      // px size, so this clamp runs a bit larger than the
                      // plain-text version did.
                      fontSize: 'clamp(15px, 4.2vw, 19px)',
                      textShadow: '0 1px 3px rgba(0,0,0,0.5), 0 1px 8px rgba(0,0,0,0.35)',
                    }}
                  >
                    <div>{t('common.findYour')}</div>
                    <div>{t('common.perfectMatch')}</div>
                  </div>
                </div>
              </div>

              {/* Discover: black fill behind the header's rounded bottom corners (and 2px past its edge), so the photo
                  never peeks out beside the curve or through a sub-pixel gap. The pink border below is painted on top
                  of it, and DiscoverTopBar's dark feather starts right under that border. */}
              {activeTab === 'dripcheck' && (
                <div aria-hidden="true" className="absolute left-0 right-0" style={{ bottom: -2, height: 22, background: '#000', zIndex: -1 }} />
              )}

              {/* Border overlay - painted last (on top of the background AND
                  the feather tail above), so it's always visible instead of
                  getting covered where the feather starts right at this same
                  bottom edge. On Discover the dark feather starts right under it. */}
              <div
                aria-hidden="true"
                className="absolute inset-0"
                style={{
                  borderLeft: '1px solid rgba(236,72,153,0.22)',
                  borderRight: '1px solid rgba(236,72,153,0.22)',
                  borderBottom: '1px solid rgba(236,72,153,0.22)',
                  borderBottomLeftRadius: '20px',
                  borderBottomRightRadius: '20px',
                }}
              />
            </div>
          )}

        {/* Main Content */}
        <div
          // Discover's own card is a fixed, non-scrolling swipe surface - it never
          // needs this wrapper's scroll. Real mobile browsers (iOS Safari/Chrome
          // especially) rubber-band/overscroll an `overflow-auto` box by a few px on
          // any touch, which - if the card were ever even marginally taller than
          // its reserved space (e.g. the CSS vars below not being populated yet on
          // the very first paint, before MainApp's ResizeObserver has measured the
          // real header/nav) - would momentarily reveal that clipped sliver, making
          // the card look like it slides out from under the nav. overflow-hidden on
          // this one tab removes that possibility outright: there is nothing to
          // scroll to reveal, no matter what. Other tabs keep normal scrolling.
          className={`flex-1 ${activeTab === 'dripcheck' ? 'overflow-hidden' : 'overflow-auto'}`}
          style={{
            // No padding-top/padding-bottom guesswork here anymore: header and nav
            // are now real flex siblings of this box (see above/below), not
            // position: fixed overlays this box had to reserve space for via a
            // JS-measured pixel guess. flex: 1 (from className) + min-height: 0
            // means this box's height is WHATEVER IS LEFT after the browser lays
            // out the header and nav - it structurally cannot start any higher
            // than the header's bottom edge or extend any lower than the nav's
            // top edge, on any device, with no measurement involved at all.
            minHeight: 0,
            position: 'relative',
            // Small breathing room between the discover card's rounded bottom edge and the
            // floating nav pill below it, so they read as two distinct surfaces instead of
            // touching. Other tabs don't need this gap.
            paddingBottom: activeTab === 'dripcheck' ? 'var(--dl-card-nav-gap, clamp(2px, 0.7vw, 4px))' : undefined,
          }}
        >
          {showTerms ? (
            <Suspense fallback={<TabLoader />}>
              <TermsOfService onBack={handleBackFromTerms} />
            </Suspense>
          ) : showPrivacy ? (
            <Suspense fallback={<TabLoader />}>
              <PrivacyPolicy onBack={handleBackFromPrivacy} />
            </Suspense>
          ) : (
          <>
          {/* Lazy load tabs on first access, then keep mounted in background */}
          {/* Use visibility instead of conditional rendering to preserve state */}
          {visitedTabs.has('dripcheck') && (
            <Suspense fallback={<TabLoader />}>
              <div 
                className="w-full h-full dl-tab-panel" 
                style={{ display: activeTab === 'dripcheck' ? 'block' : 'none' }}
              > 
                <TabErrorBoundary tab="dripcheck"><DiscoverPage currentUser={profile} onNavigateToChat={handleNavigateToChat} onNavigateToProfile={handleNavigateToProfile} onNavigateToProfileSection={handleNavigateToProfileSection} onNavigateToAdvertise={handleNavigateToAdvertise} onNavigateToVerify={handleNavigateToVerify} isPremium={isPremium} profileCompletion={profileCompletion} isActiveTab={activeTab === 'dripcheck'} /></TabErrorBoundary>
              </div>
            </Suspense>
          )}

          {visitedTabs.has('circle') && (
            <Suspense fallback={<TabLoader />}>
              <div
                className="w-full h-full dl-tab-panel"
                style={{ display: activeTab === 'circle' ? 'block' : 'none' }}
              >
                <TabErrorBoundary tab="circle">
                  <CirclePage
                    currentUser={profile}
                    isPremium={isPremium}
                    isActiveTab={activeTab === 'circle'}
                    onNavigateToProfileSection={handleNavigateToProfileSection}
                    deepLinkProfileId={circleDeepLinkProfileId}
                    onDeepLinkConsumed={handleCircleDeepLinkConsumed}
                  />
                </TabErrorBoundary>
              </div>
            </Suspense>
          )}

          {visitedTabs.has('chat') && (
            <Suspense fallback={<TabLoader />}>
              <div 
                className="w-full h-full dl-tab-panel" 
                style={{ display: activeTab === 'chat' ? 'block' : 'none' }}
              > 
                <TabErrorBoundary tab="chat">
                  <ChatPage
                    currentUser={profile}
                    onUnreadChange={forceRefreshUnreadCount}
                    onDetailViewChange={setIsChatDetailOpen}
                    deepLinkMatchId={chatDeepLinkMatchId}
                    showListSignal={chatListSignal}
                    onNavigateToDiscover={handleNavigateToDiscover}
                    isActiveTab={activeTab === 'chat'}
                    onDeepLinkConsumed={handleChatDeepLinkConsumed}
                  />
                </TabErrorBoundary>
              </div>
            </Suspense>
          )}

          {visitedTabs.has('liked') && (
            <Suspense fallback={<TabLoader />}>
              <div 
                className="w-full h-full dl-tab-panel" 
                style={{ display: activeTab === 'liked' ? 'block' : 'none' }}
              > 
                <TabErrorBoundary tab="liked"><LikedMePage currentUser={profile} isPremium={isPremium} isActiveTab={activeTab === 'liked'} onNavigateToChat={handleNavigateToChat} onNavigateToTab={handleTabChange} /></TabErrorBoundary>
              </div>
            </Suspense>
          )}

          {visitedTabs.has('profile') && (
            <Suspense fallback={<TabLoader />}>
              <div 
                className="w-full h-full dl-tab-panel" 
                style={{ display: activeTab === 'profile' ? 'block' : 'none' }}
              > 
                <TabErrorBoundary tab="profile">
                  <ProfilePage
                    currentUser={profile}
                    profile={profile}
                    onProfileUpdate={fetchUserProfile}
                    onLogout={onLogout}
                    onShowTerms={handleShowTerms}
                    onShowPrivacy={handleShowPrivacy}
                    isPremium={isPremium}
                    isActiveTab={activeTab === 'profile'}
                    profileTabSignal={profileTabSignal}
                    advertiseSignal={advertiseSignal}
                    verifySignal={verifySignal}
                    openSectionSignal={profileSectionSignal}
                  />
                </TabErrorBoundary>
              </div>
            </Suspense>
          )}
          </>
          )}
        </div>

        {/* Soft edge above the bottom nav on the scrolling tabs: page content used to stop in a hard straight cut
            right where the nav begins. A 28px eased fade into the page's own black (no grey), drawn over the last
            pixels of the content - not on DripCheck, whose card has its own rounded edge there. */}
        {!showTerms && !showPrivacy && !isKeyboardOpen && activeTab !== 'dripcheck' && !(isChatDetailOpen && activeTab === 'chat') && (
          <div aria-hidden="true" className="relative w-full flex-shrink-0 pointer-events-none" style={{ height: 0, zIndex: 40 }}>
            <div className="dl-nav-feather" />
          </div>
        )}

        {/* Fixed Bottom Nav - always visible */}
  {!showTerms && !showPrivacy && !isKeyboardOpen && !(isChatDetailOpen && activeTab === 'chat') && (
          <div
            data-driplove-bottom-nav
            // A real flex child (last item in MainApp's own flex column), not
            // position: fixed - the content area above (flex: 1) can only ever
            // occupy the space this box's presence leaves behind, guaranteed by
            // the browser's layout engine rather than a JS-measured padding
            // guess. The floating-pill inset from the screen edges/bottom (which
            // `left-3 right-3` + a fixed `bottom` used to provide) is now plain
            // margin instead.
            className="z-[99999] flex-shrink-0 dl-nav-in dl-under-popup"
            style={{
              // env(safe-area-inset-bottom) is now reliable on Android too (see
              // @capacitor-community/safe-area setup in src/main.tsx). The fixed
              // 22px gap above it is now a clamp so a small-screen phone gets a
              // proportionally smaller gap instead of the same absolute value as
              // a large phone.
              // On a phone with a home bar / gesture area the pill used to sit a whole inset (+ gap) above the
              // screen edge, so it looked much higher than on the web. Now it hangs low, just clearing the OS
              // home indicator (which lives in the bottom ~14px): inset - 14px, never less than the web gap.
              // (a solid 3-button bar / tablet taskbar lifts the pill clear of it: see navInset.ts)
              marginBottom: NAV_BOTTOM_MARGIN,
              // Bigger side margins than the old flat mx-3 (12px) - that made
              // the bar stretch nearly edge-to-edge, which is what read as
              // "too wide" even after the internal item spacing was tightened.
              // This actually narrows the bar itself, not just what's inside it.
              marginLeft: 'clamp(28px, 9vw, 46px)',
              marginRight: 'clamp(28px, 9vw, 46px)',
              // On tablet/desktop keep the pill a sensible width, centered,
              // instead of stretching with the viewport.
              width: 'min(32rem, calc(100% - 2 * clamp(28px, 9vw, 46px)))',
              alignSelf: 'center',
              // A large flat value, not a clamp tuned to roughly match the bar's
              // height - the browser automatically caps an oversized border-radius
              // at half the box's shorter side, so this always renders as a true
              // full pill/stadium shape, at any screen size, without needing to
              // keep re-tuning it against the bar's actual computed height.
              borderRadius: '9999px',
              // Solid: the nav is the fixed end of the page, same role as the header at
              // the top. Page content stops above it on its own now (a real flex
              // sibling, not an overlay), so there's nothing behind this bar that
              // would ever need to show through it.
              background: 'linear-gradient(180deg, #0a0d16, #05060b)',
              border: '1px solid rgba(236,72,153,0.22)',
              boxShadow: '0 10px 30px -8px rgba(236, 72, 153, 0.35), 0 2px 8px rgba(0,0,0,0.2)',
              // Without this, the border-radius above only paints a rounded
              // background/border - it doesn't clip content. The active tab's
              // own highlight pill can then sit close enough to this
              // container's edge that it visually squares off the corner
              // instead of following its curve. Clipping to the same radius
              // guarantees every corner reads as genuinely rounded, always.
              overflow: 'hidden',
            }}
          >
            <div
              className="flex justify-between items-center"
              style={{
                paddingTop: 'clamp(3px, 1.1vw, 5px)',
                paddingBottom: 'clamp(3px, 1.1vw, 5px)',
                // justify-around reserves a HALF-size gap at each edge on top
                // of a full-size gap between items - with only 4 items in a
                // wide bar that's what made both the item-to-item spacing
                // and the edge-to-DripCheck gap read as too loose. Explicit
                // horizontal padding here + justify-between gives direct
                // control over the edge inset instead, independent of and
                // tighter than the between-items spacing.
                paddingLeft: 'clamp(6px, 2vw, 12px)',
                paddingRight: 'clamp(6px, 2vw, 12px)',
              }}
            >
              {[
                { label: t('discover.title'), value: 'dripcheck', icon: DripCoupleIcon },
                { label: 'Circle', value: 'circle', icon: Circle },
                { label: t('chat.title'), value: 'chat', icon: MessageCircle },
                { label: t('matches.liked'), value: 'liked', icon: Users },
                { label: t('profile.title'), value: 'profile', icon: User }
              ].map(({ label, value, icon: Icon }) => (
                <button
                  key={value}
                  onClick={() => {
                    // A tick for an actual change of tab; tapping the tab you are already on is silent.
                    if (value !== activeTab) haptic('select');
                    handleTabChange(value);
                  }}
                  aria-current={activeTab === value ? 'page' : undefined}
                  // flex-auto + min-w-[44px]: each tab is at least 44px wide (touch
                  // minimum) and shares spare bar width evenly. The invisible ::after
                  // stretches the hit area to the full bar height (the bar clips at its
                  // edge) so the compact bar stays compact but every tab is >=44px tall
                  // to tap. Labels never wrap.
                  className={`flex flex-auto min-w-[44px] flex-col items-center justify-center gap-0.5 whitespace-nowrap transition-[color,background-color] duration-200 ease-out relative active:scale-95 [-webkit-tap-highlight-color:transparent] after:absolute after:inset-x-0 after:-inset-y-2 after:content-[''] ${
                    activeTab === value ? 'text-pink-500' : 'text-gray-400'
                  }`}
                  style={{
                    // Scales down on narrow screens instead of a fixed py-1.5 px-4,
                    // which is what made the whole pill read as oversized on a
                    // small phone.
                    paddingTop: 'clamp(2px, 0.8vw, 4px)',
                    paddingBottom: 'clamp(2px, 0.8vw, 4px)',
                    paddingLeft: 'clamp(6px, 2.5vw, 12px)',
                    paddingRight: 'clamp(6px, 2.5vw, 12px)',
                    ...(activeTab === value ? {
                      // Subtle flat fill, no border/scale - a tight rounded
                      // rectangle that hugs the icon+label, not an oval pill.
                      // Own fixed vertical padding + negative margin (not the
                      // button's own clamp) so the pill stays compact and snug
                      // instead of inheriting the button's taller base padding.
                      background: 'rgba(236,72,153,0.18)',
                      // Now that the box itself is tight (fixed 5px vertical
                      // padding, not the button's taller clamp), a full pill
                      // radius reads as a proper rounded capsule instead of
                      // an oval - the earlier oval came from a big radius on
                      // an oversized box, not the radius value itself.
                      borderRadius: '9999px',
                      marginTop: '-2px',
                      marginBottom: '-2px',
                      // Slightly wider than tall - a touch more horizontal
                      // breathing room around the label than the vertical
                      // gap above/below the icon, so it reads as a proper
                      // pill instead of a perfectly square-ish blob. Top/
                      // bottom trimmed down further and handed straight to
                      // the icon/label below (see their bigger clamp()s) -
                      // same overall pill height, just less empty padding
                      // and a bigger, cleaner icon+text.
                      paddingTop: '3px',
                      paddingBottom: '3px',
                      // Scales down on narrow phones so the active pill never squeezes
                      // the other tabs below the 44px touch minimum.
                      paddingLeft: 'clamp(10px, 3.5vw, 18px)',
                      paddingRight: 'clamp(10px, 3.5vw, 18px)',
                    } : undefined),
                  }}
                >
                  <Icon style={{ width: 'clamp(15px, 4.2vw, 18px)', height: 'clamp(15px, 4.2vw, 18px)' }} className={`shrink-0 ${activeTab === value ? 'dl-nav-pop' : ''}`} />
                  <span className="font-medium" style={{ fontSize: 'clamp(9px, 2.6vw, 10px)' }}>{label}</span>
                   {value === 'chat' && unreadCount > 0 && (
                     <div className="absolute top-0 right-0.5 h-4 w-4 rounded-full bg-red-500 border border-white z-10 flex items-center justify-center">
                       <span className="text-[9px] text-white font-bold leading-none">
                         {unreadCount > 9 ? '9+' : unreadCount}
                       </span>
                     </div>
                   )}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>


      {/* Rating Dialog - Now triggered by matches instead of timer */}

      {/* Every popup (match, upgrade, streak, free trial, verify, app update ...) is drawn here, one at a time,
          at the moment the popup coordinator picks - see src/popups/README.md. */}
      <TabErrorBoundary tab="popup-host" silent><PopupHost
        services={{
          currentUser: profile,
          currentUserName: profile?.first_name || 'You',
          // main photo (first approved one, ordered by image_order) - shown beside theirs on "It's a match"
          currentUserImage: userImages.find((i) => i.is_approved !== false && i.moderation_status !== 'rejected')?.image_url ?? null,
          onNavigateToChat: handleNavigateToChat,
          // the match screen's one-tap openers land in the exact conversation they wrote in
          onOpenChat: openChatForIcebreaker,
          onNavigateToVerify: handleNavigateToVerify,
          onNavigateToProfileSection: handleNavigateToProfileSection,
          onNavigateToDiscover: handleNavigateToDiscover,
        }}
      /></TabErrorBoundary>

      {/* Break the ice: composer sheet, inbox, realtime + popup request. Renders nothing until the backend exists. */}
      <TabErrorBoundary tab="icebreaker" silent><IcebreakerHost userId={userId} openChat={openChatForIcebreaker} openPremium={openPremiumForIcebreaker} isPremium={isPremium === true} /></TabErrorBoundary>

      {/* Boost: header countdown, launch animation, boost sheet and "Boost got you this" toasts. Renders nothing until the backend exists. */}
      <TabErrorBoundary tab="boost" silent><BoostHost userId={userId} openPremium={openPremiumForIcebreaker} openTab={handleTabChange} /></TabErrorBoundary>
      {/* Boost: in Circle's title row (floating low on the right it covered the tiles), floating low on the right of
          the Chat list (DripCheck has its own on the card). */}
      {!showTerms && !showPrivacy && (activeTab === 'circle' || (activeTab === 'chat' && !isChatDetailOpen)) && (
        <TabErrorBoundary tab="boost-float" silent><BoostButton placement={activeTab === 'circle' ? 'circle' : 'float'} /></TabErrorBoundary>
      )}

      {/* Store-review engine (renders nothing): waits for a real happy moment, then calls
          the NATIVE review API - no custom prompt, no reward (store rules). */}
      <RatingHost
        userId={userId}
        accountCreatedAt={profile?.created_at}
        profileCompletion={profileCompletion}
      />
    </div>
  );
};

export default MainApp;

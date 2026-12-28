import { clearPurchaseCompletedFlags } from '@/utils/purchaseFlow';
import { lazy } from 'react';
import { registerPopup } from './instance';
import type { PopupRenderArgs } from './instance';
import MatchAnimation from '@/components/MatchAnimation';
import VerifyIdentityPrompt from '@/components/VerifyIdentityPrompt';
import StreakFlash from '@/components/StreakFlash';
import { getStreakRewardsEligible, openBoostFromStreak } from '@/services/streakRewards';
import type { StreakRewardInfo } from '@/utils/streakRewards';
import { AppUpdateDialog, type AppUpdatePayload } from '@/components/AppUpdatePopup';
import { isRatingAskAllowed } from '@/rating/ratingGate';
import { recordRatingMoment } from '@/rating/ratingMoments';
import NativeReviewAsk from '@/rating/NativeReviewAsk';
import EnjoyingCheckin from '@/rating/EnjoyingCheckin';
import { isCheckinEligibleNow } from '@/rating/checkinGate';
import { maybeRequestCheckinAfterMatch } from '@/rating/checkinSwipe';
import type { CheckinTrigger } from '@/rating/checkin';
import { PaymentIssueDialog, type PaymentIssuePayload } from '@/components/premium/PaymentIssueDialog';
import { isVerifyPromptEligible } from '@/utils/verifyPromptStorage';
import FestiveGreeting from '@/components/FestiveGreeting';
import { festivalDue, markFestivalSeen } from './festive';
import type { PopupRecord } from './types';
import PushPermissionExplainer from '@/components/notifications/PushPermissionExplainer';
import InvitePrompt from '@/components/invite/InvitePrompt';
import { PUSH_ASK_RETRY_MS } from '@/services/pushPermission';
import { markInvitePrompted } from '@/services/invite';
import { maybeRequestInvitePrompt, type InvitePromptPayload } from '@/services/invitePrompt';
import type { FollowUpCard } from '@/services/followUps';

// Heavy content loads only when its popup is actually due.
const PremiumUpgrade = lazy(() => import('@/components/PremiumUpgrade'));
const PremiumUnlockedPopup = lazy(() => import('@/components/premium/PremiumUnlockedPopup'));
const UpgradeReminderPopup = lazy(() => import('@/components/UpgradeReminderPopup'));
const FollowUpSheet = lazy(() => import('@/components/followUp/FollowUpSheet'));

/**
 * EVERY app popup is registered here. To add one: registerPopup(definition, renderer) and call
 * requestPopup(id, payload) where the event happens. See README.md for the rules.
 */

const SCREENS_WITH_CALM = ['dripcheck', 'circle', 'liked', 'profile'] as const;

const readLegacy = (key: string): string | null => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};

// ---- Match celebration (transactional) ---------------------------------------
interface MatchPayload {
  matchedUserId: string;
  matchedUserName: string;
  matchedUserImage?: string;
  /** Made by replying to a hello: the person is already in the chat. */
  afterReply?: boolean;
}
registerPopup<MatchPayload>(
  { id: 'match', tier: 'transactional', userInitiated: true, ignoreDataReady: true, ttlMs: 5 * 60_000 },
  ({ payload, close, services }: PopupRenderArgs<MatchPayload>) => {
    if (!payload) return null;
    // A match screen closing is a happy moment: tell the rating engine, which decides whether
    // (and after an afterglow) to request the 'rating-funnel' slot below.
    const askForRating = () => {
      recordRatingMoment('match_celebrated');
      // ...or, when the system review sheet is not due, the "Are you enjoying DripLove?" check-in (cadence permitting).
      maybeRequestCheckinAfterMatch();
      // A match is a good moment to mention inviting a friend: a quiet card, once per match, never in the first 7 days.
      void maybeRequestInvitePrompt('match', payload.matchedUserId, services.currentUser?.created_at as string | undefined);
    };
    return (
      <MatchAnimation
        currentUserName={services.currentUserName}
        currentUserImage={services.currentUserImage ?? undefined}
        currentUserId={services.currentUser?.id ?? undefined}
        matchedUserName={payload.matchedUserName}
        matchedUserImage={payload.matchedUserImage}
        matchedUserId={payload.matchedUserId}
        afterReply={payload.afterReply}
        onClose={() => {
          close('dismissed');
          askForRating();
        }}
        onStartChat={(userId) => {
          close('converted');
          askForRating();
          services.onNavigateToChat(userId);
        }}
        onOpenChat={
          services.onOpenChat
            ? (matchId) => {
                close('converted');
                askForRating();
                services.onOpenChat?.(matchId);
              }
            : undefined
        }
      />
    );
  }
);

// ---- Premium upgrade page (the user tapped Upgrade / hit a locked feature) ----------
interface PremiumPayload {
  /** Which plan starts selected ('gold' from a Silver member's "Go Gold" nudge). */
  preselectedPlan?: 'silver' | 'gold';
  /** A smart-suggestion teaser shown above the plans (free users tapping a suggestion push). */
  teaser?: { title: string; detail?: string | null };
}
registerPopup<PremiumPayload>(
  { id: 'premium-upgrade', tier: 'transactional', userInitiated: true, ignoreDataReady: true, ttlMs: 30_000 },
  ({ payload, close, services }: PopupRenderArgs<PremiumPayload>) => (
    <div
      className="fixed inset-0 z-[60] overflow-y-auto bg-black dl-view-in"
      style={{ paddingTop: 'env(safe-area-inset-top)', paddingBottom: 'env(safe-area-inset-bottom)' }}
    >
      <PremiumUpgrade
        currentUser={services.currentUser ?? {}}
        onClose={() => close('dismissed')}
        preselectedPlan={payload?.preselectedPlan}
        teaser={payload?.teaser}
      />
    </div>
  )
);

// ---- "What's unlocked": the one page after a store purchase (drawn over the running app, no reload) ---------------
registerPopup<{ tier?: 'silver' | 'gold' }>(
  { id: 'premium-unlocked', tier: 'critical', userInitiated: true, ignoreDataReady: true, ttlMs: 60_000, maxPerSession: 1000 },
  ({ payload, close, services }: PopupRenderArgs<{ tier?: 'silver' | 'gold' }>) => (
    <div
      className="fixed inset-0 z-[70] overflow-y-auto bg-black dl-view-in"
      style={{ paddingTop: 'env(safe-area-inset-top)', paddingBottom: 'env(safe-area-inset-bottom)' }}
    >
      <PremiumUnlockedPopup
        expectedTier={payload?.tier === 'gold' ? 'gold' : 'silver'}
        userId={(services.currentUser?.id as string | undefined) ?? null}
        onDone={() => { clearPurchaseCompletedFlags(); services.onNavigateToDiscover(); close('converted'); }}
        onExplore={() => {
          clearPurchaseCompletedFlags();
          services.onNavigateToProfileSection('location');
          close('converted');
        }}
      />
    </div>
  )
);

// ---- Store-review ask (passive) -----------------------------------------------------
// Draws nothing: at the moment the coordinator decides the user is free, the NATIVE review API
// is called (Apple 5.6.1 / Google Play: no custom prompt, no pre-question, no reward). WHICH
// moments qualify and the cooldowns/yearly cap live in src/rating/ratingEngine.ts.
registerPopup<string>(
  {
    id: 'rating-funnel',
    tier: 'passive',
    screens: ['dripcheck', 'circle', 'liked', 'chat', 'profile'],
    // Re-checked at the moment it would appear, so a stale request never asks someone who already rated.
    eligible: (_env, trigger) => isRatingAskAllowed(trigger as Parameters<typeof isRatingAskAllowed>[0]),
    maxPerSession: 1,
  },
  ({ payload, close }) => <NativeReviewAsk trigger={payload} onDone={() => close('converted')} />
);

// ---- Check-in ("Are you enjoying DripLove?" -> Yes: rate on the store / Not really: private feedback) ----------------
// Asked a few swipes into DripCheck, after a match, or at another happy moment (checkinSwipe.ts, RatingHost), on the
// cadence in src/rating/checkin.ts: native only; never said Yes = up to 3 asks a week (a day apart), resting 30 days after
// every 3rd (90 after the 6th), 12 a year at most, a No comes back at a happy moment; said Yes = two reminders (3 and 10 days
// later) then quiet 120 days. Re-checked the instant it would appear.
// The payload is what asked ('swipes' | 'match' | 'moment').
registerPopup<string>(
  {
    id: 'enjoying-checkin',
    tier: 'passive',
    screens: ['dripcheck', 'circle', 'liked', 'chat', 'profile'],
    maxPerSession: 1,
    eligible: (_env, trigger) => isCheckinEligibleNow(trigger as CheckinTrigger | undefined),
    ttlMs: 3 * 60_000,
  },
  ({ close }) => <EnjoyingCheckin onDone={(outcome) => close(outcome)} />
);

// ---- "Verify your face" nudge (engagement, once ever) -------------------------------
registerPopup(
  {
    id: 'verify-identity',
    tier: 'engagement',
    screens: ['dripcheck'],
    maxTotal: 1,
    ignoreDataReady: true,
    legacy: () => (isVerifyPromptEligible() ? null : { total: 1, lastShownAt: Date.now() }),
  },
  ({ close, services }) => (
    <VerifyIdentityPrompt
      open
      onClose={() => close('dismissed')}
      onVerifyNow={() => {
        close('converted');
        services.onNavigateToVerify();
      }}
    />
  )
);

// ---- Swipe tutorial (inline overlay owned by Discover; once per account) --------------
// 'transactional' on purpose: it is the first thing a new person needs ("Swipe to connect"), so it must not wait behind
// the 8 s launch quiet time or the 75 s gap after another popup (a fresh sign-in on a new device used to see it ~a
// minute late). It still waits for a touch / typing / camera etc. to end, and is shown at most once per account.
registerPopup({
  id: 'swipe-guide',
  tier: 'transactional',
  inline: true,
  screens: ['dripcheck'],
  maxTotal: 1,
  autoCloseMs: 25_000,
  ignoreDataReady: true,
  legacy: (userId) => (readLegacy(`driplove_swipe_guide_shown_${userId}`) ? { total: 1, lastShownAt: Date.now() } : null),
});

// ---- Upgrade reminder (engagement) ---------------------------------------------------
// For members on the free plan. Its id stays 'free-trial' so everyone keeps their place in the repeat cadence (the record is
// stored per id). What it SAYS is decided when it is drawn (src/components/UpgradeReminderPopup.tsx): the free-trial pitch
// while the store really offers a trial, otherwise a plain "get more with Silver" reminder.
interface FreeTrialPayload {
  userId: string;
  /** 'trial': the store is offering a free trial right now; 'plain': it is not (the reminder never mentions a trial). */
  state: 'trial' | 'plain';
}
const FREE_TRIAL_LEGACY_KEY = 'driplove_free_trial_sheet_v2';
registerPopup<FreeTrialPayload>(
  {
    id: 'free-trial',
    tier: 'engagement',
    screens: SCREENS_WITH_CALM,
    eligible: (env) => env.isPremium !== true,
    keepWhenIneligible: false,
    minAppAgeMs: 10 * 60_000,
    cooldownMs: (p) => (p?.state === 'plain' ? 5 : 3) * 24 * 60 * 60_000,
    maxPerSession: 1,
    ttlMs: 30 * 60_000,
    // Existing users keep their place in the 3-day cadence.
    legacy: (userId): Partial<PopupRecord> | null => {
      try {
        const raw = readLegacy(FREE_TRIAL_LEGACY_KEY);
        const rec = raw ? JSON.parse(raw)?.[userId] : null;
        return rec?.lastShownAt ? { lastShownAt: rec.lastShownAt, total: 1 } : null;
      } catch {
        return null;
      }
    },
  },
  ({ payload, close }) => (
    <UpgradeReminderPopup userId={payload?.userId} onClose={() => close('dismissed')} onConvert={() => close('converted')} />
  )
);

// ---- Daily streak (engagement) + the same banner opened from a push tap (transactional) ----
interface StreakPayload {
  currentStreak: number;
  onClosed?: () => void;
  /** A free Boost earned today (day 3 / 7 / 30) - the card announces it and offers "Use it now". */
  reward?: StreakRewardInfo | null;
  /** Rewards apply to this member (not Silver / Gold): the card says how far the next one is. Unknown = last server answer. */
  rewardEligible?: boolean;
}
const streakRenderer = ({ payload, close }: PopupRenderArgs<StreakPayload>) =>
  payload ? (
    <StreakFlash
      currentStreak={payload.currentStreak}
      reward={payload.reward ?? null}
      rewardEligible={payload.rewardEligible ?? getStreakRewardsEligible()}
      onUseReward={() => void openBoostFromStreak()}
      onClose={(converted) => {
        close(converted ? 'converted' : 'dismissed');
        payload.onClosed?.();
      }}
    />
  ) : null;
registerPopup<StreakPayload>(
  { id: 'streak-flash', tier: 'engagement', maxPerDay: 1, maxPerSession: 1, ignoreDataReady: true, ttlMs: 3 * 60_000 },
  streakRenderer
);
registerPopup<StreakPayload>(
  { id: 'streak-tap', tier: 'transactional', userInitiated: true, ignoreDataReady: true, ttlMs: 60_000 },
  streakRenderer
);

// ---- Festive greeting (engagement) ----------------------------------------------------------
// Only on the festival itself, once per person per festival; marked seen the moment it appears (so ignoring it never
// brings it back later). See ./festive.ts.
interface FestivePayload {
  userId: string;
  key: string;
}
registerPopup<FestivePayload>(
  {
    id: 'festive-greeting',
    tier: 'engagement',
    ignoreDataReady: true,
    ttlMs: 20 * 60_000,
    maxPerSession: 1,
    eligible: (_env, payload) => !!payload && festivalDue(payload.userId) === payload.key,
    onShown: (payload) => {
      if (payload && !payload.key.startsWith('preview-')) markFestivalSeen(payload.userId, payload.key);
    },
  },
  ({ close }) => <FestiveGreeting onClose={() => close('dismissed')} />
);

// ---- App update (engagement; native only) -----------------------------------------------
registerPopup<AppUpdatePayload>(
  { id: 'app-update', tier: 'engagement', maxPerSession: 1, ignoreDataReady: true, ttlMs: 30 * 60_000 },
  ({ payload, close }) =>
    payload ? <AppUpdateDialog {...payload} onClose={(converted) => close(converted ? 'converted' : 'dismissed')} /> : null
);

// ---- Payment issue (critical; native only) ----------------------------------------------
// A store renewal failed and the store is retrying (subscription status 'payment_pending'). Premium still works
// until the store's grace period ends, so this is a heads-up with one clear action, at most once a day.
registerPopup<PaymentIssuePayload>(
  { id: 'payment-issue', tier: 'critical', maxPerDay: 1, ignoreDataReady: true, ttlMs: 60_000 },
  ({ payload, close }) =>
    payload ? <PaymentIssueDialog {...payload} onClose={(converted) => close(converted ? 'converted' : 'dismissed')} /> : null
);


// ---- Notification ask (engagement; native only) ------------------------------------------
// The one-line reason before the phone's own notification prompt, shown after the member's first like or match - never at
// launch (src/services/pushPermission.ts decides WHETHER to ask; this decides WHEN). A "Not now" waits a few days.
registerPopup<{ moment?: 'like' | 'match' }>(
  {
    id: 'push-permission',
    tier: 'engagement',
    screens: SCREENS_WITH_CALM,
    maxPerSession: 1,
    cooldownMs: PUSH_ASK_RETRY_MS,
    ignoreDataReady: true,
    ttlMs: 30 * 60_000,
  },
  ({ payload, close }) => <PushPermissionExplainer moment={payload?.moment} onClose={(converted) => close(converted ? 'converted' : 'dismissed')} />
);

// ---- Invite a friend (passive) ------------------------------------------------------------
// A quiet card after a match or a good Boost result: low priority, at most one a day and one every two weeks, and once per
// event (the event is remembered when the card appears). Whether the member may be offered it at all (past their first 7 days,
// rewards left this month) is decided before it is requested - services/invitePrompt.ts.
registerPopup<InvitePromptPayload>(
  {
    id: 'invite-friend',
    tier: 'passive',
    screens: ['dripcheck', 'circle', 'liked', 'chat', 'profile'],
    maxPerDay: 1,
    maxPerSession: 1,
    cooldownMs: 14 * 24 * 60 * 60_000,
    ttlMs: 10 * 60_000,
    eligible: (_env, payload) => !!payload,
    onShown: (payload) => {
      if (payload) markInvitePrompted(payload.eventKey);
    },
  },
  ({ payload, close }) => (payload ? <InvitePrompt payload={payload} onClose={(converted) => close(converted ? 'converted' : 'dismissed')} /> : null)
);

// ---- Match follow-up ("Did you go on a date with Ama?") (engagement) ----------------------------------------------
// The server decides WHICH card is due (about 48 h after a number/handle swap or an agreed call/date, reminders after
// "still planning"); MainApp asks for it on launch and resume (src/components/followUp/request.ts). Here: when. One card
// at a time, never over a chat, typing or a call; closing it counts as "remind me later" on the server (max 2).
registerPopup<FollowUpCard>(
  {
    id: 'match-follow-up',
    tier: 'engagement',
    screens: ['dripcheck', 'circle', 'liked', 'chat', 'profile'],
    maxPerSession: 1,
    ttlMs: 30 * 60_000,
    eligible: (_env, payload) => !!payload?.id,
  },
  ({ payload, close, services }) =>
    payload && services.currentUser?.id ? (
      <FollowUpSheet card={payload} currentUserId={services.currentUser.id} onClose={(outcome) => close(outcome)} />
    ) : null
);

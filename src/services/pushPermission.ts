import type { TFunction } from 'i18next';
import { Capacitor } from '@capacitor/core';
import { PushNotifications } from '@capacitor/push-notifications';
import { supabase } from '@/integrations/supabase/client';
import { requestPopup, setPopupBusy } from '@/popups/instance';

/**
 * WHEN the app asks the phone for permission to send notifications.
 *
 * The app works fine with notifications off (Apple 5.1.2), so it never asks at launch. It asks once the member has
 * had a first taste of what notifications are for - their first like or their first match (Android 13+ asks for the
 * permission in the same way, so one rule serves both phones) - with a one-line reason first, then the phone's own prompt.
 *
 * Members who already allowed notifications are untouched: at launch the app only registers the device (no prompt appears
 * when the permission is already granted).
 */

export type PushStatus = 'granted' | 'denied' | 'prompt';

/** Someone who said "Not now" to our reason, or "Don't allow" to the phone, is asked again no sooner than this. */
export const PUSH_ASK_RETRY_MS = 3 * 24 * 60 * 60_000;

/** What happened the last time the member was asked. */
export interface PushAskMemory {
  /** When the member last declined (our reason or the phone's prompt), ms since epoch. */
  declinedAt?: number;
}

export type PushAskMoment = 'like' | 'match';

/**
 * Should the one-line reason (and then the phone's prompt) be offered now? Pure, so the timing rule is one place:
 * only on a phone that supports it, only if the member has not answered the phone yet ('prompt'), and not again
 * within PUSH_ASK_RETRY_MS of a "no".
 */
export function shouldOfferPushPrompt(input: { native: boolean; status: PushStatus | null; memory?: PushAskMemory | null; now?: number }): boolean {
  if (!input.native || input.status !== 'prompt') return false;
  const declinedAt = input.memory?.declinedAt;
  if (typeof declinedAt === 'number' && (input.now ?? Date.now()) - declinedAt < PUSH_ASK_RETRY_MS) return false;
  return true;
}

/** What to do about notifications at launch: only register a device that is already allowed; never prompt. */
export const launchAction = (status: PushStatus | null): 'register' | 'wait' => (status === 'granted' ? 'register' : 'wait');

// ---- memory (one entry for the phone: the OS permission belongs to the phone, not the member) ----------------------------

const MEMORY_KEY = 'dl_push_ask_v1';

const storage = (): Storage | null => {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
};

export function readPushAskMemory(): PushAskMemory {
  try {
    const parsed = JSON.parse(storage()?.getItem(MEMORY_KEY) ?? 'null') as PushAskMemory | null;
    return parsed && typeof parsed.declinedAt === 'number' ? { declinedAt: parsed.declinedAt } : {};
  } catch {
    return {};
  }
}

export function rememberPushDecline(now = Date.now()): void {
  try {
    storage()?.setItem(MEMORY_KEY, JSON.stringify({ declinedAt: now } satisfies PushAskMemory));
  } catch {
    // blocked storage: the member is simply asked a little more often
  }
}

export function forgetPushDecline(): void {
  try {
    storage()?.removeItem(MEMORY_KEY);
  } catch {
    // nothing to forget
  }
}

// ---- the phone's permission ---------------------------------------------------------------------------------------------

const isNative = (): boolean => {
  try {
    return Capacitor.isNativePlatform();
  } catch {
    return false;
  }
};

/** The phone's current answer, without asking. null on the web or when it cannot be read. */
export async function readPushStatus(): Promise<PushStatus | null> {
  if (!isNative()) return null;
  try {
    const { receive } = await PushNotifications.checkPermissions();
    return receive === 'granted' ? 'granted' : receive === 'denied' ? 'denied' : 'prompt';
  } catch {
    return null;
  }
}

/**
 * Shows the phone's own prompt (the member just said yes to our reason), tells the server the answer straight away and
 * registers the device when allowed. Never throws. While the system prompt is up, no in-app popup may open over it.
 */
export async function askPhoneForPushPermission(): Promise<PushStatus | null> {
  if (!isNative()) return null;
  setPopupBusy('os-permission', true);
  let result: PushStatus = 'prompt';
  try {
    const { receive } = await PushNotifications.requestPermissions();
    result = receive === 'granted' ? 'granted' : receive === 'denied' ? 'denied' : 'prompt';
  } catch {
    return null;
  } finally {
    setPopupBusy('os-permission', false);
  }
  supabase
    .rpc('record_app_open', { p_notification_permission: result })
    .then(() => undefined, () => undefined);
  if (result === 'granted') {
    forgetPushDecline();
    try {
      await PushNotifications.register();
    } catch {
      // the device registers on the next launch instead
    }
  } else if (result === 'denied') {
    rememberPushDecline();
  }
  return result;
}

// ---- the moments: first like, first match -----------------------------------------------------------------------------

let askedThisSession = false;
/** The phone has already answered (allowed or refused): nothing more to check until the app restarts. */
let answered = false;

/**
 * The member just liked someone or matched. If notifications are still undecided on this phone (and they have not just
 * said no), ask the popup coordinator to show the one-line reason; it decides the moment (never mid-swipe, never over
 * another popup). Safe to call on every like and match: it does nothing once answered, and at most once per session.
 */
export async function noteFirstSignal(moment: PushAskMoment): Promise<boolean> {
  if (askedThisSession || answered || !isNative()) return false;
  const status = await readPushStatus();
  if (status === 'granted' || status === 'denied') answered = true;
  if (!shouldOfferPushPrompt({ native: true, status, memory: readPushAskMemory() })) return false;
  askedThisSession = true;
  return requestPopup('push-permission', { moment }, { delayMs: moment === 'match' ? 4000 : 2500 });
}

/** For tests. */
export const resetPushPermissionSession = (): void => {
  askedThisSession = false;
  answered = false;
};

/** What the reason says: a title for the moment, and one sentence on what notifications are for. */
export const pushAskCopy = (t: TFunction, moment?: 'like' | 'match'): { title: string; body: string } => ({
  title: moment === 'match' ? t('pushAsk.titleMatch', 'Hear from your match first') : t('pushAsk.title', 'Know the moment someone likes you'),
  body: t('pushAsk.body', "Turn on notifications and we'll tell you when someone likes you, matches with you or writes to you. You can change this any time."),
});

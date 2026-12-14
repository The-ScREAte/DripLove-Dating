// Pure helpers of the push sender (send-push-notification): what the gatekeeper's answer means for the edge function, the
// Android channel + iOS interruption level of a push, the FCM message itself, and dead-token detection.
// No Deno or network code in here, so it is unit-tested with vitest (see __tests__/notifyPayload.test.ts).

export type GateDecision = 'send' | 'silent' | 'inbox' | 'drop' | 'hold'

/** What public.notify_gate(...) returns (only the keys the sender uses). */
export interface GateResult {
  decision: GateDecision
  reason?: string
  type?: string
  grp?: string
  silent?: boolean
  budgeted?: boolean
  hold_until?: string
  banner?: boolean
  channel?: string
  level?: 'active' | 'passive' | 'time-sensitive'
  group_key?: string | null
  title?: string
  body?: string
  wording_id?: string
  first_word?: string
  count?: number
  live?: boolean
  logged?: boolean
  discreet?: boolean
  force_body?: boolean
}

/** The eight Android channels of the plan (the app creates them; old app builds fall back to their own channels). */
export const ANDROID_CHANNELS = [
  'messages', 'matches', 'likes', 'daily_picks', 'streak', 'reminders', 'offers_news', 'account_safety',
] as const

/** Reasons that mean "the phone cannot be reached": the person is emailed instead (existing behaviour). */
export const HOLD_REASONS = new Set(['no_device', 'notifications_off'])

/** Dropped for these reasons the push still lands in the in-app inbox (existing behaviour for people-events). */
export const STORE_WHEN_DROPPED = new Set(['no_device', 'notifications_off', 'user_opted_out'])

export type Disposition =
  | { kind: 'send'; silent: boolean }
  | { kind: 'inbox'; store: true }
  | { kind: 'hold'; store: false }
  | { kind: 'drop'; store: boolean; emailInstead: boolean }

/** What the edge function does with a LIVE gatekeeper answer. */
export function dispositionFor(gate: GateResult, category: string): Disposition {
  switch (gate.decision) {
    case 'send':
      return { kind: 'send', silent: false }
    case 'silent':
      return { kind: 'send', silent: true }
    case 'inbox':
      // Not a push, but never lost: it stays in the in-app inbox (banner when the member is in the app).
      return { kind: 'inbox', store: true }
    case 'hold':
      // Not now: the sender (or the grouping flush) tries again; nothing is stored yet.
      return { kind: 'hold', store: false }
    default: {
      const reason = gate.reason ?? ''
      return {
        kind: 'drop',
        store: category !== 'engagement' && STORE_WHEN_DROPPED.has(reason),
        emailInstead: HOLD_REASONS.has(reason),
      }
    }
  }
}

/**
 * Context the gatekeeper needs, built from what the caller sent (never trusted to be complete).
 * `trusted` = a server (service role / cron) or an admin. A signed-in member may only supply {name, preview}: the keys that
 * steer the rules (flush, n, due_at, chat_id, reminder ...) come from trusted callers only.
 */
export function buildGateContext(input: {
  kind: string
  data?: Record<string, unknown>
  vars?: Record<string, unknown>
  dedupeKey?: string
  title?: string
  body?: string
  trusted?: boolean
}): Record<string, unknown> {
  const data = input.data ?? {}
  const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined)
  const ctx: Record<string, unknown> = {}
  if (input.trusted) Object.assign(ctx, input.vars ?? {})
  else {
    const v = input.vars ?? {}
    if (str(v.name)) ctx.name = String(v.name).slice(0, 60)
    if (str(v.preview)) ctx.preview = String(v.preview).slice(0, 80)
  }
  // Older app builds send no vars: a message push's title is the sender's name and its body the text.
  if (input.kind === 'message') {
    if (ctx.name === undefined && str(input.title)) ctx.name = input.title
    if (ctx.preview === undefined && str(input.body)) ctx.preview = input.body!.slice(0, 80)
  }
  const chat = str(data.chatId) ?? str(data.matchId)
  const sender = str(data.senderId)
  if (chat && ctx.chat_id === undefined) ctx.chat_id = chat
  if (str(data.matchId) && ctx.match_id === undefined) ctx.match_id = str(data.matchId)
  if (sender && ctx.sender_id === undefined) ctx.sender_id = sender
  if (input.kind === 'like' || input.kind === 'like_group') {
    // The liker: a like push is keyed "like:<liker id>" by the database trigger.
    const fromKey = input.dedupeKey?.startsWith('like:') ? input.dedupeKey.slice(5) : undefined
    const liker = fromKey ?? sender
    if (liker && ctx.liker_id === undefined) ctx.liker_id = liker
  }
  if (str(data.notificationId) && ctx.notification_id === undefined) ctx.notification_id = str(data.notificationId)
  return ctx
}

/** Legacy Android channel ids (old app builds and members the plan is not live for). */
export function legacyChannel(type: string): string {
  switch (type) {
    case 'message': return 'driplove_messages'
    case 'match': return 'driplove_matches'
    case 'like': return 'driplove_likes'
    default: return 'driplove_notifications'
  }
}

export interface BuildMessageInput {
  token: string
  title: string
  body: string
  type: string
  data: Record<string, string>
  threadKey: string
  uniqueKey: string
  badge: number
  /** Present only for members the plan is live for. */
  gate?: Pick<GateResult, 'channel' | 'level' | 'silent'> | null
  sound?: { android: string; ios: string }
}

/** The FCM v1 message. Live members get the plan's channel + interruption level; silent pushes carry no sound. */
export function buildFcmMessage(input: BuildMessageInput) {
  const sound = input.sound ?? { android: 'botificationsound', ios: 'botificationsound.caf' }
  const gate = input.gate ?? null
  const silent = !!gate?.silent
  const channelId = gate?.channel && (ANDROID_CHANNELS as readonly string[]).includes(gate.channel)
    ? gate.channel
    : legacyChannel(input.type)
  // iOS: a silent push is delivered "passive" (no sound, no screen wake); otherwise the plan's level.
  const level = silent ? 'passive' : gate?.level
  const data: Record<string, string> = {
    ...input.data, type: input.type, threadKey: input.threadKey, notificationTag: input.uniqueKey,
    ...(silent ? { silent: 'true' } : {}),
  }
  return {
    message: {
      token: input.token,
      notification: { title: input.title, body: input.body },
      data,
      android: {
        priority: silent ? 'normal' : 'high',
        notification: {
          channel_id: channelId,
          ...(silent ? {} : { sound: sound.android }),
          notification_priority: silent ? 'PRIORITY_LOW' : 'PRIORITY_HIGH',
          visibility: 'PUBLIC',
          color: '#9203FC',
          icon: 'ic_notification',
          tag: input.uniqueKey,
          notification_count: input.badge,
        },
      },
      apns: {
        payload: {
          aps: {
            alert: { title: input.title, body: input.body },
            ...(silent ? {} : { sound: sound.ios }),
            badge: input.badge,
            'thread-id': input.threadKey,
            'mutable-content': 1,
            ...(level ? { 'interruption-level': level } : {}),
          },
          ...input.data,
          type: input.type,
          threadKey: input.threadKey,
        },
        headers: { 'apns-priority': silent ? '5' : '10', 'apns-collapse-id': input.uniqueKey.slice(0, 64) },
      },
    },
  }
}

/** Only these FCM errors mean "this device no longer exists"; everything else must NOT delete the token. */
export function isDeadTokenError(status: number, errorText: string): boolean {
  if (status === 404) return true
  try {
    const parsed = JSON.parse(errorText)
    const err = parsed?.error ?? {}
    const codes: string[] = (err.details ?? []).map((d: { errorCode?: string }) => d?.errorCode).filter(Boolean)
    if (codes.includes('UNREGISTERED')) return true
    if (err.status === 'NOT_FOUND') return true
    const message = String(err.message ?? '')
    if (codes.includes('INVALID_ARGUMENT') || err.status === 'INVALID_ARGUMENT') {
      return /registration token/i.test(message)
    }
  } catch {
    // not JSON
  }
  return false
}

/** A short code for the delivery log: why a send failed ("UNREGISTERED", "QUOTA_EXCEEDED", "http_500" ...). */
export function fcmErrorCode(status: number, errorText: string): string {
  try {
    const parsed = JSON.parse(errorText)
    const err = parsed?.error ?? {}
    const code = (err.details ?? []).map((d: { errorCode?: string }) => d?.errorCode).find(Boolean) ?? err.status
    if (typeof code === 'string' && code) return code.slice(0, 60)
  } catch {
    // not JSON
  }
  return `http_${status}`
}

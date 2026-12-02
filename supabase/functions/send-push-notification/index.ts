import { requireInternalCaller, getAuthedCaller } from '../_shared/caller-auth.ts'
import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

interface PushToken {
  token: string
  platform: string
}

interface NotificationPayload {
  title: string
  body: string
  userId: string
  type?: 'message' | 'match' | 'like' | 'system' | 'admin' | 'image_rejected'
  data?: Record<string, any>
  // Optional - inferred from `type` when absent (older callers / app versions):
  //   transactional  welcome, photo moderation, account notices
  //   event          message, match, like (a real person did something)
  //   engagement     recommendations, comeback, games, streaks, broadcasts
  category?: Category
  kind?: string
  // Same key within 30 minutes = sent once (e.g. a match announced by both
  // the server and an older app version).
  dedupeKey?: string
}

type Category = 'transactional' | 'event' | 'engagement' | 'broadcast'

// Everything is pushed the moment it happens. These are the only reasons a
// push can't reach someone: the person is then emailed instead (straight
// away, max 2 a day) via process-missed-notifications.
const HOLD_REASONS = new Set(['no_device', 'notifications_off'])

// What gets an email when the push can't reach the person: real-person
// events and account notices. Automatic reminders (recommendations, streaks,
// games) stay push-only - emailing those daily to everyone without the app
// would blow through the daily sending limit and land us in spam. The
// welcome notice already has its own signup email. Admin broadcasts get
// their email copy from process-broadcast-queue.
function emailsWhenUnreachable(category: string, kind: string): boolean {
  // A Break the ice hello (kind icebreaker) expires in 24 hours, so it is emailed like a message.
  if (category === 'event') return kind === 'like' || kind === 'match' || kind === 'message' || kind === 'icebreaker'
  if (category === 'transactional') return kind !== 'welcome'
  return false
}

// FCM data values must be strings. Missing values are left out rather than sent as the text "null" - a
// Break the ice push once carried chatId "null", which opens a conversation that doesn't exist.
function toStringData(input: Record<string, unknown> | null | undefined): Record<string, string> {
  return Object.fromEntries(
    Object.entries(input ?? {})
      .filter(([, v]) => v !== null && v !== undefined)
      .map(([k, v]) => [k, String(v)]),
  )
}

function inferCategory(type: string): Category {
  if (type === 'message' || type === 'match' || type === 'like') return 'event'
  if (type === 'image_rejected') return 'transactional'
  return 'engagement' // system, admin
}

// Only these FCM errors mean "this device no longer exists" (app deleted,
// token rotated). Everything else - including a 400 caused by a bad message
// payload - must NOT delete the token, or one broken template would wipe
// every user's device.
function isDeadTokenError(status: number, errorText: string): boolean {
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
    // not JSON - fall through
  }
  return false
}

// Get OAuth2 access token for FCM v1 API
async function getAccessToken(): Promise<string> {
  // Try FCM_CREDENTIALS first (from your Firebase setup), fallback to FIREBASE_SERVICE_ACCOUNT
  const serviceAccountBase64 = Deno.env.get('FCM_CREDENTIALS') || Deno.env.get('FIREBASE_SERVICE_ACCOUNT')
  
  if (!serviceAccountBase64) {
    console.error('❌ No Firebase credentials found. Please set FCM_CREDENTIALS or FIREBASE_SERVICE_ACCOUNT secret.')
    throw new Error('FIREBASE_SERVICE_ACCOUNT not configured')
  }

  console.log('✅ Firebase credentials found, decoding...')
  
  try {
    // Decode the base64 service account
    const serviceAccountJson = atob(serviceAccountBase64)
    const serviceAccount = JSON.parse(serviceAccountJson)
    
    console.log('✅ Service account parsed. Project ID:', serviceAccount.project_id)
    return await generateAccessToken(serviceAccount)
  } catch (error) {
    console.error('❌ Failed to decode FCM credentials:', error)
    console.error('⚠️ Make sure your FCM_CREDENTIALS secret is a valid base64-encoded JSON service account file')
    console.error('⚠️ To create: 1) Download service account JSON from Firebase Console')
    console.error('⚠️            2) Run: cat service-account.json | base64')
    console.error('⚠️            3) Set the result as FCM_CREDENTIALS secret')
    throw new Error('Invalid FCM_CREDENTIALS format - must be base64-encoded JSON')
  }
}

async function generateAccessToken(serviceAccount: any): Promise<string> {
  
  // Create JWT for OAuth2
  const now = Math.floor(Date.now() / 1000)
  const expiry = now + 3600

  const header = {
    alg: 'RS256',
    typ: 'JWT',
  }

  const payload = {
    iss: serviceAccount.client_email,
    sub: serviceAccount.client_email,
    aud: 'https://oauth2.googleapis.com/token',
    iat: now,
    exp: expiry,
    scope: 'https://www.googleapis.com/auth/firebase.messaging',
  }

  // Import the private key
  const privateKey = await crypto.subtle.importKey(
    'pkcs8',
    pemToArrayBuffer(serviceAccount.private_key),
    {
      name: 'RSASSA-PKCS1-v1_5',
      hash: 'SHA-256',
    },
    false,
    ['sign']
  )

  // Create JWT
  const encodedHeader = base64UrlEncode(JSON.stringify(header))
  const encodedPayload = base64UrlEncode(JSON.stringify(payload))
  const signatureInput = `${encodedHeader}.${encodedPayload}`

  const signature = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    privateKey,
    new TextEncoder().encode(signatureInput)
  )

  const encodedSignature = base64UrlEncode(signature)
  const jwt = `${signatureInput}.${encodedSignature}`

  // Exchange JWT for access token
  const tokenResponse = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: `grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer&assertion=${jwt}`,
  })

  const tokenData = await tokenResponse.json()
  return tokenData.access_token
}

function pemToArrayBuffer(pem: string): ArrayBuffer {
  const b64 = pem
    .replace(/-----BEGIN PRIVATE KEY-----/, '')
    .replace(/-----END PRIVATE KEY-----/, '')
    .replace(/\s/g, '')
  
  const binary = atob(b64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i)
  }
  return bytes.buffer
}

function base64UrlEncode(data: string | ArrayBuffer): string {
  let base64: string
  
  if (typeof data === 'string') {
    base64 = btoa(data)
  } else {
    const bytes = new Uint8Array(data)
    let binary = ''
    for (let i = 0; i < bytes.length; i++) {
      binary += String.fromCharCode(bytes[i])
    }
    base64 = btoa(binary)
  }
  
  return base64
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=/g, '')
}

serve(async (req) => {
  // Handle CORS preflight requests
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders })
  }

  const gate = await requireInternalCaller(req, corsHeaders, { allowUser: true }); if (gate) return gate;

  console.log('🔔 send-push-notification edge function called')
  
  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL') ?? ''
    const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
    const supabase = createClient(supabaseUrl, serviceKey)

    const payload: NotificationPayload = await req.json()
    const { userId, type = 'system' } = payload
    let data: Record<string, any> = payload.data ?? {}
    let { title, body } = payload

    // A scheduled/rotation push can say where its tap goes (scheduled_broadcasts.tap_action -
    // Profile for "Add a recent photo", Chat for "Say hello"...). process-broadcast-queue sends
    // every campaign as open_discover; the campaign's own choice wins here. No choice, or the
    // lookup isn't available yet: DripCheck, as before.
    const campaignId = (data as Record<string, unknown>)?.campaignId
    if (typeof campaignId === 'string' && campaignId && (data.action === 'open_discover' || !data.action)) {
      const { data: tapAction, error: tapError } = await supabase
        .rpc('broadcast_tap_action', { p_campaign_id: campaignId })
      if (!tapError && typeof tapAction === 'string' && tapAction) data = { ...data, action: tapAction }
    }
    const category: Category = payload.category ?? inferCategory(type)
    const kind = (payload.kind || type || 'system').toLowerCase()
    const rawSender = (data as Record<string, unknown>)?.senderId
    // Likes and matches are announced by the server (database triggers); an
    // older app version may announce the same one - same key within 30
    // minutes = sent once.
    const dedupeKey = payload.dedupeKey
      ?? ((kind === 'match' || kind === 'like') && typeof rawSender === 'string' && rawSender
        ? `${kind}:${rawSender}`
        : undefined)

    // Sent by process-missed-notifications for items already in the inbox and
    // already queued once - never store or queue them again.
    const isCatchup = String((data as Record<string, unknown>)?.catchup ?? '') === 'true'
    // A repeat of an unopened match/like/message push, sent by
    // send_notification_reminders() (every 2h until it's seen). Also a
    // catchup, so nothing is stored or queued again; the tap records the
    // ORIGINAL notification as opened, which stops further reminders.
    const rawReminderOf = (data as Record<string, unknown>)?.reminderOf
    const reminderOf = typeof rawReminderOf === 'string' && rawReminderOf ? rawReminderOf : undefined

    // A signed-in USER (not a server/cron caller, not an admin) may only push to themself (e.g. a match-expiry
    // reminder) or send a chat-message push to someone they are matched with and have no block with.
    // Server callers (service role / cron secret) have no user session and are unrestricted.
    const userCaller = await getAuthedCaller(req, supabase)
    if (userCaller && !userCaller.isAdmin && userId !== userCaller.id) {
      let allowed = false
      if (kind === 'message' && typeof userId === 'string' && String(rawSender ?? userCaller.id) === userCaller.id) {
        const { data: m } = await supabase
          .from('matches')
          .select('id')
          .or(`and(user1_id.eq.${userCaller.id},user2_id.eq.${userId}),and(user1_id.eq.${userId},user2_id.eq.${userCaller.id})`)
          .limit(1)
        if (m && m.length > 0) {
          const { data: b } = await supabase
            .from('blocks')
            .select('blocker_id')
            .or(`and(blocker_id.eq.${userCaller.id},blocked_id.eq.${userId}),and(blocker_id.eq.${userId},blocked_id.eq.${userCaller.id})`)
            .limit(1)
          allowed = !b || b.length === 0
        }
      }
      if (!allowed) {
        console.warn('🚫 send-push-notification: user', userCaller.id, 'is not allowed to notify', userId, 'kind', kind)
        return new Response(JSON.stringify({ error: 'Forbidden' }), {
          headers: { ...corsHeaders, 'Content-Type': 'application/json' }, status: 403,
        })
      }
    }

    console.log(`📤 Processing notification for user ${userId}:`, { title, body, type, category, kind })

    if (!userId || !title) {
      return new Response(JSON.stringify({ error: 'userId and title are required' }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }, status: 400,
      })
    }

    // Likes are announced by the server (database trigger, always with a
    // dedupeKey) or retried by process-missed-notifications (catchup). A like
    // push from the app itself is redundant - and older app versions also send
    // the LIKER a "New interest in your profile" push about their own likes.
    // Ignore those until everyone has updated.
    if (kind === 'like' && !payload.dedupeKey && !isCatchup) {
      console.log('↩️ Ignoring app-sent like push (likes are announced by the server)')
      return new Response(JSON.stringify({ success: true, pushSuccess: false, ignored: 'app_like' }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }, status: 200,
      })
    }

    // ---- Eligibility: should this person get this push right now? ----------
    const { data: eligibilityRows, error: eligibilityError } = await supabase.rpc('push_eligibility', {
      p_user_id: userId,
      p_category: category,
      p_kind: kind,
      p_dedupe_key: dedupeKey ?? null,
    })
    if (eligibilityError) console.error('❌ Eligibility check failed:', eligibilityError)
    const eligibility = Array.isArray(eligibilityRows) ? eligibilityRows[0] : eligibilityRows
    // If the rule check itself errors, fail open for real-person events and
    // transactional messages, closed for engagement.
    const allowed: boolean = eligibility ? !!eligibility.allowed : category !== 'engagement'
    const reason: string = eligibility?.reason ?? (eligibilityError ? 'eligibility_error' : 'unknown')
    const tier: string | null = eligibility?.tier ?? null

    const notificationId = crypto.randomUUID()
    const logDecision = async (fields: Record<string, unknown>) => {
      const { error } = await supabase.from('push_delivery_log').insert({
        user_id: userId,
        notification_id: notificationId,
        category,
        kind,
        tier,
        dedupe_key: dedupeKey ?? null,
        ...fields,
      })
      if (error) console.error('❌ Error writing push_delivery_log:', error)
    }
    const storeInApp = async (dataForRow: Record<string, string>) => {
      const { error } = await supabase.from('notifications').insert({
        id: notificationId,
        user_id: userId,
        title,
        message: body,
        type,
        category,
        kind,
        is_read: false,
        data: dataForRow,
        created_at: new Date().toISOString(),
      })
      if (error) console.error('❌ Error inserting notification:', error)
      return !error
    }

    // Something the phone can't show (no app / notifications off / push
    // failed): hand it to process-missed-notifications right now, which emails
    // the person straight away (max 2 a day) or retries the push.
    const holdForLater = async (holdReason: string, stringData: Record<string, string>) => {
      if (isCatchup || !emailsWhenUnreachable(category, kind)) return
      const { error } = await supabase.from('notification_email_queue').insert({
        user_id: userId, kind, title, body, data: stringData, reason: holdReason,
      })
      if (error) {
        console.error('❌ Error queueing missed notification:', error)
        return
      }
      try {
        await fetch(`${supabaseUrl}/functions/v1/process-missed-notifications`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${serviceKey}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ onlyUserIds: [userId] }),
        })
      } catch (kickError) {
        console.warn('Could not start process-missed-notifications (5-minute schedule will):', kickError)
      }
    }

    if (!allowed) {
      console.log(`⏸️ Not pushing (${reason}, tier ${tier}) - ${category}/${kind}`)
      await logDecision({ decision: 'suppressed', reason })
      const stringData = toStringData(data)
      // A real person's action is still recorded in-app; marketing isn't.
      // (Catch-up pushes repeat items already in the inbox.)
      let stored = false
      if (category !== 'engagement' && reason !== 'duplicate' && !isCatchup) {
        stored = await storeInApp(stringData)
      }
      if (HOLD_REASONS.has(reason)) await holdForLater(reason, stringData)
      return new Response(JSON.stringify({ success: stored, pushSuccess: false, suppressed: true, reason, tier }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }, status: 200,
      })
    }

    // Likes are grouped: say how many arrived since the last like push.
    if (kind === 'like' && !reminderOf) {
      const { data: lastLikePush } = await supabase
        .from('push_delivery_log')
        .select('created_at')
        .eq('user_id', userId).eq('kind', 'like').eq('decision', 'sent')
        .order('created_at', { ascending: false }).limit(1).maybeSingle()
      const since = lastLikePush?.created_at ?? new Date(Date.now() - 24 * 3600 * 1000).toISOString()
      const { count } = await supabase
        .from('likes').select('id', { count: 'exact', head: true })
        .eq('liked_id', userId).gt('created_at', since)
      if ((count ?? 0) > 1) {
        // Rotating phrases (push_copy_variants 'like_group'), never the same one twice in a row.
        const { data: copyRows } = await supabase.rpc('pick_push_copy', {
          p_user: userId, p_kind: 'like_group', p_vars: { count: String(count) },
        })
        const copy = Array.isArray(copyRows) ? copyRows[0] : copyRows
        title = typeof copy?.title === 'string' && copy.title ? copy.title : `${count} people liked you`
        body = typeof copy?.body === 'string' && copy.body ? copy.body : 'Open Liked Me to take a look.'
      }
    }

    // Resolve the other person's photo here, once, server-side - rather than
    // requiring every call site (match, message, like) to look this up and
    // thread an image URL through itself. A caller just passes `senderId`
    // (whoever the notification is "from") and this fills in `imageUrl` for
    // the native notification's rounded avatar, same way every other client
    // already gets a person's photo from `user_images`.
    let resolvedImageUrl: string | undefined
    const senderId = (data as Record<string, unknown>).senderId
    // Never for likes: who liked you is a Premium feature, so a like push must
    // not show the liker's photo (older app versions still send senderId).
    if (kind !== 'like' && typeof senderId === 'string' && senderId) {
      const { data: senderImage } = await supabase
        .from('user_images')
        .select('image_url')
        .eq('user_id', senderId)
        .eq('is_approved', true)
        .neq('image_order', -1)
        .order('image_order', { ascending: true })
        .limit(1)
        .maybeSingle()
      resolvedImageUrl = senderImage?.image_url
    }
    const rawNotificationData = {
      ...(resolvedImageUrl ? { ...data, imageUrl: resolvedImageUrl } : data),
      // Lets the app record the tap (mark_notification_opened).
      notificationId: reminderOf ?? notificationId,
    }
    // FCM's "data" payload only accepts string values - a boolean like
    // showStreakBanner: true gets the whole send rejected with a 400,
    // which is why streak-reminder pushes silently failed while every
    // other type (plain strings only) went through fine.
    const notificationData = toStringData(rawNotificationData)

    // Get user's push tokens
    const { data: tokens, error: tokensError } = await supabase
      .from('push_tokens')
      .select('token, platform')
      .eq('user_id', userId)

    if (tokensError) {
      console.error('❌ Error fetching tokens:', tokensError)
    }

    console.log(`📱 Push tokens for user ${userId}:`, tokens?.length || 0, 'tokens found')
    if (tokens && tokens.length > 0) {
      console.log('📱 Tokens:', tokens.map(t => ({ platform: t.platform, token: t.token.substring(0, 20) + '...' })))
    } else {
      console.warn(`⚠️ No push tokens found for user ${userId}. User will only receive in-app notifications.`)
    }

    let pushSuccess = false
    let realTimeStored = false

    // iOS's aps.badge sets the app icon's badge count outright (it's not
    // additive), so this needs to be the actual right number on every send.
    // This used to be a count of notifications where is_read = false - but
    // nothing in the app ever sets that column true (no notification-center
    // UI exists to mark anything read from), so it was really just each
    // user's lifetime notification total, not an unread count - a user with
    // 187 notifications ever could get badge 187 off a single new push.
    // profiles.badge_count is a plain counter instead: +1 per push sent,
    // reset to 0 client-side whenever the app comes to the foreground.
    let badgeCount = 1
    if (tokens && tokens.length > 0) {
      const { data: newBadgeCount, error: badgeError } = await supabase
        .rpc('increment_badge_count', { p_user_id: userId })
      if (badgeError) console.error('❌ Error incrementing badge count:', badgeError)
      badgeCount = newBadgeCount ?? 1
    }
    let tokensOk = 0
    let tokensRemoved = 0

    // Send push notifications if tokens exist
    if (tokens && tokens.length > 0) {
      console.log(`📤 Sending push notifications to ${tokens.length} device(s)...`)
      try {
        // Get OAuth2 access token
        console.log('🔑 Getting FCM access token...')
        const accessToken = await getAccessToken()
        console.log('✅ FCM access token obtained')
        
        // Determine notification channel and sound based on type
        let androidChannelId = 'driplove_notifications'
        let androidSound = 'botificationsound'
        let iosSound = 'botificationsound.caf'
        
        switch (type) {
          case 'message':
            androidChannelId = 'driplove_messages'
            break
          case 'match':
            androidChannelId = 'driplove_matches'
            break
          case 'like':
            androidChannelId = 'driplove_likes'
            break
          default:
            androidChannelId = 'driplove_notifications'
        }

        // Every push must stand on its own in the notification shade: 50 sends
        // = 50 notifications that stay until the user taps or clears them.
        // Collapsing used to be keyed on `type` alone (apns-collapse-id) and on
        // a per-channel id on Android, so each new message/like/match simply
        // replaced the previous one.
        //   uniqueKey  -> makes this notification distinct (never collapses)
        //   threadKey  -> groups related notifications (one chat) and lets the
        //                 app dismiss just that conversation's notifications
        //                 when the user opens it.
        const rawChatId = (notificationData as Record<string, unknown>).chatId
        const rawSenderId = (notificationData as Record<string, unknown>).senderId
        const threadKey =
          type === 'message' && typeof rawChatId === 'string' && rawChatId
            ? `chat-${rawChatId}`
            : typeof rawSenderId === 'string' && rawSenderId
              ? `${type}-${rawSenderId}`
              : `${type}`
        const uniqueKey = `${threadKey}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`

        // Send to each device token using FCM v1 API
        const sendPromises = tokens.map(async (tokenData: PushToken) => {
          const fcmMessage = {
            message: {
              token: tokenData.token,
              notification: {
                title,
                body,
              },
              data: {
                ...notificationData,
                type,
                threadKey,
                notificationTag: uniqueKey,
              },
              android: {
                priority: 'high',
                notification: {
                  channel_id: androidChannelId,
                  sound: androidSound,
                  notification_priority: 'PRIORITY_HIGH',
                  visibility: 'PUBLIC',
                  // The status-bar icon must be a one-colour silhouette (ic_notification, the white heart), tinted
                  // with the app icon's purple. The full-colour launcher icon here showed up as the (old) app logo.
                  color: '#9203FC',
                  icon: 'ic_notification',
                  // A unique tag per push is what keeps each notification in
                  // the shade instead of replacing the previous one; the
                  // group keeps a conversation's notifications bundled.
                  tag: uniqueKey,
                  notification_count: badgeCount,
                },
              },
              apns: {
                payload: {
                  aps: {
                    alert: {
                      title,
                      body,
                    },
                    sound: iosSound,
                    badge: badgeCount,
                    'thread-id': threadKey,
                    // Lets the NotificationService app extension (ios/App/NotificationService)
                    // intercept delivery and download+attach imageUrl below as the sender's
                    // photo, matching the Android large-icon avatar.
                    'mutable-content': 1,
                  },
                  // Put custom data at payload level, not inside aps
                  ...notificationData,
                  type,
                  threadKey,
                },
                headers: {
                  'apns-priority': '10',
                  'apns-collapse-id': uniqueKey.slice(0, 64),
                },
              },
            },
          }

          try {
            console.log(`📤 Sending FCM to ${tokenData.platform} device...`)
            const response = await fetch('https://fcm.googleapis.com/v1/projects/time-tracking-b70af/messages:send', {
              method: 'POST',
              headers: {
                'Authorization': `Bearer ${accessToken}`,
                'Content-Type': 'application/json',
              },
              body: JSON.stringify(fcmMessage),
            })

            if (!response.ok) {
              const errorText = await response.text()
              console.error(`❌ FCM Error for token ${tokenData.token.substring(0, 20)}...:`, response.status, errorText)
              
              // Remove the token only if FCM says the device is gone.
              if (isDeadTokenError(response.status, errorText)) {
                console.log(`🗑️ Removing unregistered token from database`)
                await supabase
                  .from('push_tokens')
                  .delete()
                  .eq('token', tokenData.token)
                tokensRemoved++
              }
              return false
            }

            console.log(`✅ FCM sent successfully to ${tokenData.platform} device`)
            tokensOk++
            return true
          } catch (error) {
            console.error(`❌ Error sending FCM to token ${tokenData.token.substring(0, 20)}...:`, error)
            return false
          }
        })

        const results = await Promise.all(sendPromises)
        pushSuccess = results.some((result: boolean) => result === true)
        console.log(`📊 Push notification results: ${results.filter(r => r).length}/${results.length} successful`)
      } catch (error) {
        console.error('❌ Error sending push notifications:', error)
        pushSuccess = false
      }
    }

    // Store notification in database for real-time delivery
    console.log('💾 Storing notification in database...')
    realTimeStored = isCatchup ? false : await storeInApp(notificationData)

    const failReason = tokens && tokens.length > 0 ? 'fcm_error' : 'no_device'
    await logDecision({
      decision: pushSuccess ? 'sent' : 'failed',
      reason: pushSuccess ? reason : failReason,
      tokens_attempted: tokens?.length ?? 0,
      tokens_ok: tokensOk,
      tokens_removed: tokensRemoved,
    })
    // The push didn't reach any device (e.g. app deleted since): let the
    // missed-notifications job try again, by email if the device is gone.
    if (!pushSuccess) {
      await holdForLater(`push_${failReason}`, toStringData(data))
    }

    const finalSuccess = pushSuccess || realTimeStored
    console.log(`📊 Final result: ${finalSuccess ? 'SUCCESS' : 'FAILURE'} (push: ${pushSuccess}, realtime: ${realTimeStored})`)

    return new Response(
      JSON.stringify({
        success: finalSuccess,
        pushSuccess,
        realTimeStored,
        reason,
        tier,
      }),
      {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        status: 200,
      }
    )
  } catch (error) {
    console.error('❌ Error in send-push-notification:', error)
    return new Response(
      JSON.stringify({ error: error instanceof Error ? error.message : 'Unknown error' }),
      {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        status: 400,
      }
    )
  }
})
 
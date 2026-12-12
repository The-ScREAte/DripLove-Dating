// "Same notification twice changes nothing": every store notification has an id (Apple: notificationUUID, Google Pub/Sub:
// messageId). Once one has been fully processed its id is written to iap_notification_log, and a redelivery is acknowledged
// without being applied again. If the table does not exist yet (its migration is not applied), every call here is a no-op and
// the handlers behave exactly as before (they were already safe to repeat).

// deno-lint-ignore no-explicit-any
type Db = any

export async function wasNotificationProcessed(supabase: Db, provider: 'apple' | 'google', notificationId: string | null | undefined): Promise<boolean> {
  if (!notificationId) return false
  try {
    const { data, error } = await supabase
      .from('iap_notification_log')
      .select('notification_id')
      .eq('provider', provider)
      .eq('notification_id', notificationId)
      .maybeSingle()
    return !error && !!data
  } catch {
    return false
  }
}

export async function markNotificationProcessed(supabase: Db, provider: 'apple' | 'google', notificationId: string | null | undefined): Promise<void> {
  if (!notificationId) return
  try {
    await supabase
      .from('iap_notification_log')
      .upsert({ provider, notification_id: notificationId }, { onConflict: 'provider,notification_id', ignoreDuplicates: true })
  } catch {
    // no log table yet: nothing to remember
  }
}

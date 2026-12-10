// user_subscriptions.tier ('silver' | 'gold') and user_subscriptions.billing_period ('week' | 'month') may be missing on an
// older database. This adds each column to a write only when that column really exists (probed separately), so a payment is
// never lost to a "column does not exist" error.
// deno-lint-ignore no-explicit-any
async function columnExists(supabase: any, column: string): Promise<boolean> {
  try {
    const { error } = await supabase.from('user_subscriptions').select(column).limit(1)
    return !error
  } catch {
    return false
  }
}

/** Fields to spread into a user_subscriptions write: {tier?, billing_period?}. `period` omitted => billing_period is not written. */
// deno-lint-ignore no-explicit-any
export async function tierColumnFields(supabase: any, tier: 'silver' | 'gold', period?: 'week' | 'month'): Promise<Record<string, string>> {
  const out: Record<string, string> = {}
  if (await columnExists(supabase, 'tier')) out.tier = tier
  if (period && (await columnExists(supabase, 'billing_period'))) out.billing_period = period
  return out
}

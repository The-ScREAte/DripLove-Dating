// user_subscriptions.tier ('silver' | 'gold') arrives with the staged migration 20261210000000. The purchase functions can be
// deployed before or after it: this adds the tier to a write only when the column exists, so a payment is never lost to a
// "column does not exist" error.
// deno-lint-ignore no-explicit-any
export async function tierColumnFields(supabase: any, tier: 'silver' | 'gold'): Promise<Record<string, string>> {
  try {
    const { error } = await supabase.from('user_subscriptions').select('tier').limit(1)
    return error ? {} : { tier }
  } catch {
    return {}
  }
}

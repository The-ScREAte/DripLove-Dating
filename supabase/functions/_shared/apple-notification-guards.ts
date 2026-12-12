// Checks on an App Store Server Notification AFTER its signatures have been verified: it must be for this app, and its
// outer envelope and inner transaction must agree on the environment.

export interface AppleEnvelope {
  data?: { bundleId?: string; environment?: string }
}

export interface AppleTransactionClaims {
  bundleId?: string
  environment?: string
}

/**
 * Why a verified notification must still be ignored (null = fine). `allowedEnvironment` is optional: leave it unset while
 * Sandbox testing, set it to 'Production' to refuse every Sandbox notification.
 */
export function appleNotificationRejection(
  outer: AppleEnvelope,
  transaction: AppleTransactionClaims,
  expectedBundleId: string,
  allowedEnvironment?: string | null,
): string | null {
  const bundleId = outer.data?.bundleId ?? transaction.bundleId
  if (!bundleId) return 'no bundleId'
  if (bundleId !== expectedBundleId) return `bundleId ${bundleId} is not ${expectedBundleId}`
  if (transaction.bundleId && transaction.bundleId !== expectedBundleId) return `transaction bundleId ${transaction.bundleId} is not ${expectedBundleId}`

  const environment = outer.data?.environment ?? transaction.environment
  if (environment !== 'Production' && environment !== 'Sandbox') return `unknown environment ${String(environment)}`
  if (outer.data?.environment && transaction.environment && outer.data.environment !== transaction.environment) {
    return `environment mismatch (${outer.data.environment} vs ${transaction.environment})`
  }
  if (allowedEnvironment && environment !== allowedEnvironment) return `${environment} notification, only ${allowedEnvironment} is accepted`
  return null
}

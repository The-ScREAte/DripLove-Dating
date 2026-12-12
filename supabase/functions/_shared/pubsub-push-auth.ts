// Authenticates a Google Cloud Pub/Sub push request. A push subscription configured with authentication sends an OIDC token
// (`Authorization: Bearer <JWT>`) signed by Google, whose audience and service-account email we chose. Anything else is
// somebody pretending to be Pub/Sub.

export interface PushAuthConfig {
  /** The audience set on the push subscription's authentication (RTDN_PUSH_AUDIENCE). */
  audience?: string | null
  /** The service account the subscription pushes as (RTDN_PUSH_SERVICE_ACCOUNT); checked when set. */
  serviceAccountEmail?: string | null
}

export interface VerifiedPushToken {
  email?: string
  email_verified?: boolean
}

export type PushTokenVerifier = (token: string, audience: string) => Promise<VerifiedPushToken>

const GOOGLE_CERTS = 'https://www.googleapis.com/oauth2/v3/certs'

/** Verifies the token's signature against Google's published keys, its issuer and its audience. */
export const verifyGoogleOidcToken: PushTokenVerifier = async (token, audience) => {
  const jose = await import('https://esm.sh/jose@5.9.6')
  const keys = jose.createRemoteJWKSet(new URL(GOOGLE_CERTS))
  const { payload } = await jose.jwtVerify(token, keys, { issuer: ['https://accounts.google.com', 'accounts.google.com'], audience })
  return payload as VerifiedPushToken
}

/** true = a genuine Pub/Sub push for this project; false = not (missing, forged, wrong audience or wrong sender). */
export async function isAuthenticPubSubPush(
  authorization: string | null,
  config: PushAuthConfig,
  verify: PushTokenVerifier = verifyGoogleOidcToken,
): Promise<boolean> {
  if (!config.audience) return false
  const match = /^Bearer\s+(.+)$/i.exec(authorization ?? '')
  if (!match) return false
  try {
    const claims = await verify(match[1].trim(), config.audience)
    if (claims.email_verified === false) return false
    if (config.serviceAccountEmail && claims.email?.toLowerCase() !== config.serviceAccountEmail.toLowerCase()) return false
    return true
  } catch {
    return false
  }
}

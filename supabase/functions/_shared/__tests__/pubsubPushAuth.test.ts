import { describe, expect, it, vi } from 'vitest';
import { isAuthenticPubSubPush } from '../pubsub-push-auth';

const cfg = { audience: 'https://x.test/hook', serviceAccountEmail: 'pusher@proj.iam.gserviceaccount.com' };

describe('isAuthenticPubSubPush', () => {
  it('accepts a token Google signed for our audience, from our service account', async () => {
    const verify = vi.fn(async () => ({ email: 'pusher@proj.iam.gserviceaccount.com', email_verified: true }));
    expect(await isAuthenticPubSubPush('Bearer abc', cfg, verify)).toBe(true);
    expect(verify).toHaveBeenCalledWith('abc', 'https://x.test/hook');
  });
  it('rejects a missing or malformed Authorization header without asking anyone', async () => {
    const verify = vi.fn();
    expect(await isAuthenticPubSubPush(null, cfg, verify)).toBe(false);
    expect(await isAuthenticPubSubPush('abc', cfg, verify)).toBe(false);
    expect(verify).not.toHaveBeenCalled();
  });
  it('rejects a token that does not verify (forged, expired, wrong audience)', async () => {
    const verify = vi.fn(async () => { throw new Error('signature verification failed'); });
    expect(await isAuthenticPubSubPush('Bearer forged', cfg, verify)).toBe(false);
  });
  it('rejects a genuine Google token from a different service account', async () => {
    const verify = vi.fn(async () => ({ email: 'someone@else.iam.gserviceaccount.com', email_verified: true }));
    expect(await isAuthenticPubSubPush('Bearer abc', cfg, verify)).toBe(false);
  });
  it('rejects an unverified email', async () => {
    const verify = vi.fn(async () => ({ email: 'pusher@proj.iam.gserviceaccount.com', email_verified: false }));
    expect(await isAuthenticPubSubPush('Bearer abc', cfg, verify)).toBe(false);
  });
  it('cannot be used with no audience configured', async () => {
    const verify = vi.fn(async () => ({ email_verified: true }));
    expect(await isAuthenticPubSubPush('Bearer abc', { audience: null }, verify)).toBe(false);
    expect(verify).not.toHaveBeenCalled();
  });
});

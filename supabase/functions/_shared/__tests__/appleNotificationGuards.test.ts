import { describe, expect, it } from 'vitest';
import { appleNotificationRejection } from '../apple-notification-guards';

const BUNDLE = 'com.driplove.dating';
const ok = { data: { bundleId: BUNDLE, environment: 'Production' } };

describe('appleNotificationRejection', () => {
  it('accepts a notification for this app', () => {
    expect(appleNotificationRejection(ok, { bundleId: BUNDLE, environment: 'Production' }, BUNDLE)).toBeNull();
    expect(appleNotificationRejection({ data: { bundleId: BUNDLE, environment: 'Sandbox' } }, { environment: 'Sandbox' }, BUNDLE)).toBeNull();
  });
  it('rejects another app, in the envelope or in the transaction', () => {
    expect(appleNotificationRejection({ data: { bundleId: 'com.other', environment: 'Production' } }, {}, BUNDLE)).toContain('bundleId');
    expect(appleNotificationRejection(ok, { bundleId: 'com.other' }, BUNDLE)).toContain('transaction bundleId');
    expect(appleNotificationRejection({ data: { environment: 'Production' } }, {}, BUNDLE)).toBe('no bundleId');
  });
  it('rejects an unknown or inconsistent environment', () => {
    expect(appleNotificationRejection({ data: { bundleId: BUNDLE, environment: 'Staging' } }, {}, BUNDLE)).toContain('unknown environment');
    expect(appleNotificationRejection({ data: { bundleId: BUNDLE } }, {}, BUNDLE)).toContain('unknown environment');
    expect(appleNotificationRejection(ok, { environment: 'Sandbox' }, BUNDLE)).toContain('mismatch');
  });
  it('can be limited to one environment', () => {
    expect(appleNotificationRejection({ data: { bundleId: BUNDLE, environment: 'Sandbox' } }, {}, BUNDLE, 'Production')).toContain('only Production');
    expect(appleNotificationRejection(ok, {}, BUNDLE, 'Production')).toBeNull();
  });
});

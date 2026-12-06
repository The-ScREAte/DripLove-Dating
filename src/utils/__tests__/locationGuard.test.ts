import { beforeEach, describe, expect, it, vi } from 'vitest';

const invoke = vi.fn();
vi.mock('@/integrations/supabase/client', () => ({ supabase: { functions: { invoke: (...a: unknown[]) => invoke(...a) } } }));

import { checkLocationGuard, locationGuardMessage, resetLocationGuard } from '../locationGuard';

beforeEach(() => {
  invoke.mockReset();
  resetLocationGuard();
});

describe('checkLocationGuard', () => {
  it('reports a block and remembers it for a few minutes', async () => {
    invoke.mockResolvedValue({ data: { blocked: true, reason: 'vpn', ipCountry: 'NL' }, error: null });
    expect(await checkLocationGuard()).toMatchObject({ blocked: true, reason: 'vpn' });
    await checkLocationGuard();
    expect(invoke).toHaveBeenCalledTimes(1);
  });
  it('asks again when forced (the "Try again" button)', async () => {
    invoke.mockResolvedValue({ data: { blocked: true, reason: 'vpn' }, error: null });
    await checkLocationGuard();
    invoke.mockResolvedValue({ data: { blocked: false }, error: null });
    expect((await checkLocationGuard(true)).blocked).toBe(false);
    expect(invoke).toHaveBeenCalledTimes(2);
  });
  it('fails open when the function errors, is missing, or throws', async () => {
    invoke.mockResolvedValue({ data: null, error: { message: 'not found' } });
    expect((await checkLocationGuard()).blocked).toBe(false);
    resetLocationGuard();
    invoke.mockRejectedValue(new Error('network'));
    expect((await checkLocationGuard()).blocked).toBe(false);
  });
  it('shares one request between simultaneous callers', async () => {
    invoke.mockResolvedValue({ data: { blocked: false }, error: null });
    await Promise.all([checkLocationGuard(), checkLocationGuard(), checkLocationGuard()]);
    expect(invoke).toHaveBeenCalledTimes(1);
  });
});

describe('locationGuardMessage', () => {
  it('speaks plainly', () => {
    expect(locationGuardMessage('vpn')).toMatch(/turn off your VPN/i);
    expect(locationGuardMessage('tor')).toMatch(/Tor/);
  });
});

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const h = vi.hoisted(() => ({
  play: vi.fn((_o: { kind: string }) => Promise.resolve()),
  isNative: vi.fn(() => true),
  isAvailable: vi.fn(() => true),
}));

vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: h.isNative, isPluginAvailable: h.isAvailable },
  registerPlugin: () => ({ play: h.play }),
}));

import { haptic, __resetHapticsForTests, VIBRATE_PATTERNS } from '../haptics';
import { setHapticsEnabled } from '../prefs';

function memoryStorage(): Storage {
  const m = new Map<string, string>();
  return {
    get length() {
      return m.size;
    },
    clear: () => m.clear(),
    getItem: (k: string) => (m.has(k) ? (m.get(k) as string) : null),
    key: (i: number) => Array.from(m.keys())[i] ?? null,
    removeItem: (k: string) => void m.delete(k),
    setItem: (k: string, v: string) => void m.set(k, String(v)),
  };
}

let vibrate: ReturnType<typeof vi.fn>;
let clock = 1000;

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  vibrate = vi.fn();
  vi.stubGlobal('navigator', { vibrate });
  clock = 1000;
  vi.spyOn(performance, 'now').mockImplementation(() => (clock += 100)); // always outside the rate limit
  h.play.mockReset();
  h.play.mockImplementation(() => Promise.resolve());
  h.isNative.mockReset();
  h.isNative.mockReturnValue(true);
  h.isAvailable.mockReset();
  h.isAvailable.mockReturnValue(true);
  __resetHapticsForTests();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('haptic (native plugin present)', () => {
  it('plays each kind through the plugin', () => {
    for (const kind of ['select', 'arm', 'light', 'medium', 'heavy', 'success', 'warning', 'error'] as const) {
      haptic(kind);
      expect(h.play).toHaveBeenLastCalledWith({ kind });
    }
    expect(vibrate).not.toHaveBeenCalled();
  });

  it('plays the heartbeat as a weighty beat, then a softer one', () => {
    vi.useFakeTimers();
    haptic('heartbeat');
    expect(h.play).toHaveBeenCalledTimes(1);
    expect(h.play).toHaveBeenLastCalledWith({ kind: 'heavy' });
    vi.advanceTimersByTime(130);
    expect(h.play).toHaveBeenCalledTimes(2);
    expect(h.play).toHaveBeenLastCalledWith({ kind: 'medium' });
  });

  it('falls back to vibration, for good, if the plugin turns out not to be there', async () => {
    h.play.mockImplementation(() => Promise.reject(new Error('"DripHaptics" plugin is not implemented')));
    haptic('medium');
    await new Promise((r) => setTimeout(r, 0));
    expect(vibrate).toHaveBeenCalledWith(VIBRATE_PATTERNS.medium);
    vibrate.mockClear();
    h.play.mockClear();
    haptic('light');
    expect(h.play).not.toHaveBeenCalled();
    expect(vibrate).toHaveBeenCalledWith(VIBRATE_PATTERNS.light);
  });
});

describe('haptic (no native plugin: older app build or the web)', () => {
  beforeEach(() => {
    h.isNative.mockReturnValue(false);
    __resetHapticsForTests();
  });

  it('vibrates with the pattern for the kind', () => {
    haptic('success');
    expect(vibrate).toHaveBeenCalledWith(VIBRATE_PATTERNS.success);
    expect(h.play).not.toHaveBeenCalled();
  });

  it('plays the heartbeat as one lub-dub pattern', () => {
    haptic('heartbeat');
    expect(vibrate).toHaveBeenCalledWith(VIBRATE_PATTERNS.heartbeat);
    expect(Array.isArray(VIBRATE_PATTERNS.heartbeat)).toBe(true);
  });

  it('is silent (and does not throw) where vibration does not exist, like iOS', () => {
    vi.stubGlobal('navigator', {});
    expect(() => haptic('medium')).not.toThrow();
  });

  it('never throws if vibrate itself throws', () => {
    vibrate.mockImplementation(() => {
      throw new Error('blocked until the first tap');
    });
    expect(() => haptic('heavy')).not.toThrow();
  });

  it('keeps every pulse long enough to be felt on ordinary phone motors', () => {
    for (const p of Object.values(VIBRATE_PATTERNS)) {
      const first = Array.isArray(p) ? p[0] : p;
      expect(first).toBeGreaterThanOrEqual(10);
    }
  });
});

describe('haptic gating', () => {
  it('does nothing when the person turned touch feedback off', () => {
    setHapticsEnabled(false);
    haptic('medium');
    expect(h.play).not.toHaveBeenCalled();
    expect(vibrate).not.toHaveBeenCalled();
    setHapticsEnabled(true);
    haptic('medium');
    expect(h.play).toHaveBeenCalledTimes(1);
  });

  it('drops the same kind fired again within a few milliseconds (a jittery finger at the commit line)', () => {
    clock = 5000;
    (performance.now as unknown as ReturnType<typeof vi.fn>).mockImplementation(() => clock);
    haptic('arm');
    clock += 10;
    haptic('arm');
    expect(h.play).toHaveBeenCalledTimes(1);
    clock += 100;
    haptic('arm');
    expect(h.play).toHaveBeenCalledTimes(2);
  });

  it('does not rate-limit different kinds against each other', () => {
    clock = 9000;
    (performance.now as unknown as ReturnType<typeof vi.fn>).mockImplementation(() => clock);
    haptic('arm');
    haptic('medium');
    expect(h.play).toHaveBeenCalledTimes(2);
  });

  it('skips pure texture (select, arm) when reduced motion is on, but still confirms real outcomes', () => {
    vi.stubGlobal('document', { documentElement: { dataset: { motion: 'reduced' } } });
    haptic('select');
    haptic('arm');
    expect(h.play).not.toHaveBeenCalled();
    haptic('success');
    expect(h.play).toHaveBeenCalledWith({ kind: 'success' });
  });
});

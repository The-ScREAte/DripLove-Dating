import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { playSfx, playSfxFromTap, unlockAudio, installAudioUnlock, warmAudio, __resetSfxForTests, type SfxKind } from '../sfx';
import { setSoundEnabled } from '../prefs';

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

const param = () => ({ value: 0, setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn(), linearRampToValueAtTime: vi.fn() });
const node = () => ({ connect: vi.fn((n: unknown) => n), start: vi.fn(), stop: vi.fn(), gain: param(), frequency: param(), Q: param(), type: 'sine', buffer: null as unknown });

class FakeContext {
  static instances: FakeContext[] = [];
  state: 'running' | 'suspended' | 'interrupted' = 'running';
  listeners: Record<string, Array<() => void>> = {};
  addEventListener = vi.fn((type: string, cb: () => void) => {
    (this.listeners[type] ||= []).push(cb);
  });
  emit(type: string) {
    (this.listeners[type] || []).forEach((cb) => cb());
  }
  currentTime = 0;
  sampleRate = 44100;
  destination = node();
  oscillators = 0;
  noises = 0;
  resume = vi.fn(() => {
    this.state = 'running';
    return Promise.resolve();
  });
  constructor() {
    FakeContext.instances.push(this);
  }
  createOscillator() {
    this.oscillators++;
    return node();
  }
  createGain() {
    return node();
  }
  createBiquadFilter() {
    return node();
  }
  createDynamicsCompressor() {
    return { ...node(), threshold: param(), knee: param(), ratio: param(), attack: param(), release: param() };
  }
  createBuffer(_c: number, len: number) {
    return { getChannelData: () => new Float32Array(len) };
  }
  createBufferSource() {
    this.noises++;
    return node();
  }
}

const KINDS: SfxKind[] = ['match', 'send', 'receive', 'pop', 'success'];

beforeEach(() => {
  FakeContext.instances = [];
  __resetSfxForTests();
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('window', { AudioContext: FakeContext });
  vi.stubGlobal('document', { visibilityState: 'visible', addEventListener: vi.fn(), removeEventListener: vi.fn() });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('playSfx', () => {
  it('makes sound for every kind when sound is on and the context is running', () => {
    unlockAudio();
    const ctx = FakeContext.instances[0];
    for (const kind of KINDS) {
      const before = ctx.oscillators + ctx.noises;
      playSfx(kind);
      expect(ctx.oscillators + ctx.noises).toBeGreaterThan(before);
    }
  });

  it('the match sound is the biggest moment: a heartbeat plus a rising chord', () => {
    unlockAudio();
    const ctx = FakeContext.instances[0];
    playSfx('match');
    expect(ctx.oscillators).toBeGreaterThanOrEqual(8);
  });

  it('is silent when the person turned sound off, and does not even create an audio context', () => {
    setSoundEnabled(false);
    playSfx('match');
    expect(FakeContext.instances).toHaveLength(0);
  });

  it('is silent while the page is hidden', () => {
    vi.stubGlobal('document', { visibilityState: 'hidden', addEventListener: vi.fn(), removeEventListener: vi.fn() });
    playSfx('send');
    expect(FakeContext.instances).toHaveLength(0);
  });

  it('stays silent (and asks to resume) rather than playing late when the browser has not been unlocked yet', () => {
    unlockAudio();
    const ctx = FakeContext.instances[0];
    ctx.state = 'suspended';
    ctx.resume.mockImplementation(() => Promise.resolve()); // resume resolves later, state is still suspended now
    const before = ctx.oscillators;
    playSfx('pop');
    expect(ctx.resume).toHaveBeenCalled();
    expect(ctx.oscillators).toBe(before);
  });

  it('never throws where there is no Web Audio at all', () => {
    vi.stubGlobal('window', {});
    expect(() => playSfx('match')).not.toThrow();
    expect(() => unlockAudio()).not.toThrow();
  });

  it('never throws if the audio engine throws', () => {
    vi.stubGlobal(
      'window',
      {
        AudioContext: class {
          constructor() {
            throw new Error('too many contexts');
          }
        },
      },
    );
    expect(() => playSfx('send')).not.toThrow();
  });
});

describe('warmAudio (build the engine while idle, never on a tap)', () => {
  it('builds the context in an idle slot shortly after load, and not before', () => {
    vi.useFakeTimers();
    const idle = vi.fn((cb: () => void) => {
      cb();
      return 1;
    });
    vi.stubGlobal('window', { AudioContext: FakeContext, requestIdleCallback: idle, addEventListener: vi.fn() });
    vi.stubGlobal('document', { readyState: 'complete', visibilityState: 'visible', addEventListener: vi.fn(), removeEventListener: vi.fn() });
    warmAudio();
    expect(FakeContext.instances).toHaveLength(0); // nothing at startup
    vi.advanceTimersByTime(699);
    expect(FakeContext.instances).toHaveLength(0);
    vi.advanceTimersByTime(2);
    expect(idle).toHaveBeenCalledTimes(1);
    expect(FakeContext.instances).toHaveLength(1);
    vi.useRealTimers();
  });

  it('waits for the page to finish loading first', () => {
    vi.useFakeTimers();
    const addWindow = vi.fn();
    vi.stubGlobal('window', { AudioContext: FakeContext, requestIdleCallback: (cb: () => void) => (cb(), 1), addEventListener: addWindow });
    vi.stubGlobal('document', { readyState: 'loading', visibilityState: 'visible', addEventListener: vi.fn(), removeEventListener: vi.fn() });
    warmAudio();
    expect(addWindow).toHaveBeenCalledWith('load', expect.any(Function), { once: true });
    vi.advanceTimersByTime(10000);
    expect(FakeContext.instances).toHaveLength(0); // still loading: nothing built
    (addWindow.mock.calls[0][1] as () => void)();
    vi.advanceTimersByTime(800);
    expect(FakeContext.instances).toHaveLength(1);
    vi.useRealTimers();
  });

  it('falls back to a timer where requestIdleCallback does not exist (older iOS)', () => {
    vi.useFakeTimers();
    vi.stubGlobal('window', { AudioContext: FakeContext, addEventListener: vi.fn() });
    vi.stubGlobal('document', { readyState: 'complete', visibilityState: 'visible', addEventListener: vi.fn(), removeEventListener: vi.fn() });
    warmAudio();
    vi.advanceTimersByTime(700 + 4100);
    expect(FakeContext.instances).toHaveLength(1);
    vi.useRealTimers();
  });

  it('builds nothing when the person turned sound off', () => {
    vi.useFakeTimers();
    setSoundEnabled(false);
    vi.stubGlobal('window', { AudioContext: FakeContext, requestIdleCallback: (cb: () => void) => (cb(), 1), addEventListener: vi.fn() });
    vi.stubGlobal('document', { readyState: 'complete', visibilityState: 'visible', addEventListener: vi.fn(), removeEventListener: vi.fn() });
    warmAudio();
    vi.advanceTimersByTime(20000);
    expect(FakeContext.instances).toHaveLength(0);
    vi.useRealTimers();
  });

  it('never throws without a window', () => {
    vi.stubGlobal('window', undefined);
    expect(() => warmAudio()).not.toThrow();
  });
});

describe('installAudioUnlock', () => {
  it('listens for the first touch, primes the engine, then removes its listeners once running', () => {
    const add = vi.fn();
    const remove = vi.fn();
    vi.stubGlobal('document', { visibilityState: 'visible', addEventListener: add, removeEventListener: remove });
    unlockAudio(); // the engine already exists (warmAudio built it)
    const ctx = FakeContext.instances[0];
    installAudioUnlock();
    const events = add.mock.calls.map((c) => c[0]).filter((e) => e !== 'visibilitychange');
    expect(events).toEqual(expect.arrayContaining(['pointerdown', 'touchend', 'keydown']));
    ctx.state = 'suspended';
    (add.mock.calls[0][1] as () => void)();
    expect(ctx.resume).toHaveBeenCalled();
    expect(FakeContext.instances).toHaveLength(1); // the tap did not build a second engine
    expect(remove).toHaveBeenCalledTimes(events.length);
  });

  it('never builds the engine INSIDE the tap (that would delay the first press): it builds just after it', () => {
    vi.useFakeTimers();
    const add = vi.fn();
    vi.stubGlobal('document', { visibilityState: 'visible', addEventListener: add, removeEventListener: vi.fn() });
    installAudioUnlock();
    const handler = add.mock.calls[0][1] as () => void;
    handler(); // the first tap beat warmAudio
    expect(FakeContext.instances).toHaveLength(0);
    vi.advanceTimersByTime(150);
    expect(FakeContext.instances).toHaveLength(1);
    handler(); // a second tap before the first build finished does not build twice
    vi.advanceTimersByTime(150);
    expect(FakeContext.instances).toHaveLength(1);
    vi.useRealTimers();
  });

  it('installs only once', () => {
    const add = vi.fn();
    vi.stubGlobal('document', { visibilityState: 'visible', addEventListener: add, removeEventListener: vi.fn() });
    installAudioUnlock();
    const n = add.mock.calls.length;
    installAudioUnlock();
    expect(add.mock.calls.length).toBe(n);
  });
});

describe('after the background (iOS takes the audio away)', () => {
  it('playSfx asks an "interrupted" engine to resume, and stays silent until it is running', () => {
    unlockAudio();
    const ctx = FakeContext.instances[0];
    ctx.state = 'interrupted';
    ctx.resume.mockImplementation(() => Promise.resolve()); // resolves later; still interrupted now
    const before = ctx.oscillators;
    playSfx('pop');
    expect(ctx.resume).toHaveBeenCalled();
    expect(ctx.oscillators).toBe(before);
  });

  it('puts the first-tap listeners back when the engine stops running, so the next tap can restart it', () => {
    const add = vi.fn();
    const remove = vi.fn();
    vi.stubGlobal('document', { visibilityState: 'visible', addEventListener: add, removeEventListener: remove });
    unlockAudio();
    const ctx = FakeContext.instances[0];
    installAudioUnlock();
    const unlockAdds = () => add.mock.calls.filter((c) => c[0] !== 'visibilitychange').length;
    expect(unlockAdds()).toBe(3);
    (add.mock.calls[0][1] as () => void)(); // a tap while running: the listeners go
    expect(remove).toHaveBeenCalledTimes(3);
    ctx.state = 'interrupted'; // the app went to the background
    ctx.emit('statechange');
    expect(unlockAdds()).toBe(6); // back for the next tap
    ctx.emit('statechange'); // still interrupted: never attached twice
    expect(unlockAdds()).toBe(6);
  });

  it('tries to resume as soon as the page is visible again', () => {
    const add = vi.fn();
    vi.stubGlobal('document', { visibilityState: 'visible', addEventListener: add, removeEventListener: vi.fn() });
    unlockAudio();
    const ctx = FakeContext.instances[0];
    installAudioUnlock();
    const onVisible = add.mock.calls.find((c) => c[0] === 'visibilitychange')![1] as () => void;
    ctx.state = 'suspended';
    ctx.resume.mockClear();
    onVisible();
    expect(ctx.resume).toHaveBeenCalled();
  });
});

describe('playSfxFromTap (a sound the person just asked for)', () => {
  const flush = () => new Promise((r) => setTimeout(r, 0));

  it('plays at once when the engine already runs', () => {
    unlockAudio();
    const ctx = FakeContext.instances[0];
    const before = ctx.oscillators;
    playSfxFromTap('pop');
    expect(ctx.oscillators).toBeGreaterThan(before);
  });

  it('builds the engine just AFTER the tap when sound was off at launch, then plays once it is running', async () => {
    vi.useFakeTimers();
    playSfxFromTap('pop');
    expect(FakeContext.instances).toHaveLength(0); // nothing is built inside the tap
    vi.advanceTimersByTime(150);
    expect(FakeContext.instances).toHaveLength(1);
    vi.useRealTimers();
    await flush();
    expect(FakeContext.instances[0].oscillators).toBeGreaterThan(0);
  });

  it('waits for a suspended engine to really start before it plays', async () => {
    unlockAudio();
    const ctx = FakeContext.instances[0];
    ctx.state = 'suspended';
    let release: () => void = () => undefined;
    ctx.resume.mockImplementation(() => new Promise<void>((r) => { release = () => { ctx.state = 'running'; r(); }; }));
    const before = ctx.oscillators;
    playSfxFromTap('pop');
    expect(ctx.oscillators).toBe(before); // not yet
    release();
    await flush();
    expect(ctx.oscillators).toBeGreaterThan(before);
  });

  it('is silent when sound is off, or the page is hidden, and never throws', () => {
    setSoundEnabled(false);
    expect(() => playSfxFromTap('pop')).not.toThrow();
    expect(FakeContext.instances).toHaveLength(0);
    setSoundEnabled(true);
    vi.stubGlobal('window', {});
    expect(() => playSfxFromTap('pop')).not.toThrow();
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SPOTIFY_API_SRC, SPOTIFY_API_TIMEOUT_MS, loadSpotifyIframeApi } from '../spotifyIframeApi';

// The loader only touches window.onSpotifyIframeApiReady / window.__spotifyIframeApiPromise and appends a <script>,
// so a tiny fake DOM is enough to test every way it can end.
interface FakeScript {
  src: string;
  async: boolean;
  onerror: (() => void) | null;
  remove: ReturnType<typeof vi.fn>;
}

const installFakeDom = () => {
  const scripts: FakeScript[] = [];
  const win: Record<string, unknown> = {};
  vi.stubGlobal('window', win);
  vi.stubGlobal('document', {
    createElement: () => {
      const script: FakeScript = { src: '', async: false, onerror: null, remove: vi.fn() };
      scripts.push(script);
      return script;
    },
    body: { appendChild: vi.fn() },
  });
  return { win, scripts };
};

describe('loadSpotifyIframeApi', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('loads the official script once and resolves with the API when Spotify calls back', async () => {
    const { win, scripts } = installFakeDom();
    const first = loadSpotifyIframeApi();
    const second = loadSpotifyIframeApi();
    expect(second).toBe(first); // one script, however many players ask
    expect(scripts).toHaveLength(1);
    expect(scripts[0].src).toBe(SPOTIFY_API_SRC);
    expect(scripts[0].async).toBe(true);

    const api = { createController: vi.fn() };
    (win.onSpotifyIframeApiReady as (a: unknown) => void)(api);
    await expect(first).resolves.toBe(api);
    // and it stays cached once loaded
    expect(loadSpotifyIframeApi()).toBe(first);
  });

  it('REJECTS when the script is blocked or offline (onerror), instead of waiting forever', async () => {
    const { win, scripts } = installFakeDom();
    const attempt = loadSpotifyIframeApi();
    const assertion = expect(attempt).rejects.toThrow('spotify-api-blocked');
    scripts[0].onerror?.();
    await assertion;
    expect(scripts[0].remove).toHaveBeenCalled();
    expect(win.__spotifyIframeApiPromise).toBeUndefined();
    expect(win.onSpotifyIframeApiReady).toBeUndefined();
  });

  it('REJECTS when the script never answers (timeout)', async () => {
    installFakeDom();
    const attempt = loadSpotifyIframeApi();
    const assertion = expect(attempt).rejects.toThrow('spotify-api-timeout');
    await vi.advanceTimersByTimeAsync(SPOTIFY_API_TIMEOUT_MS - 1);
    // still waiting one millisecond before the deadline
    await vi.advanceTimersByTimeAsync(1);
    await assertion;
  });

  it('"Try again" really tries again: a failed attempt is forgotten and a new script is added', async () => {
    const { win, scripts } = installFakeDom();
    const failed = loadSpotifyIframeApi();
    const assertion = expect(failed).rejects.toThrow();
    scripts[0].onerror?.();
    await assertion;

    const retry = loadSpotifyIframeApi();
    expect(retry).not.toBe(failed);
    expect(scripts).toHaveLength(2);
    const api = { createController: vi.fn() };
    (win.onSpotifyIframeApiReady as (a: unknown) => void)(api);
    await expect(retry).resolves.toBe(api);
  });

  it('a callback that arrives after the timeout is ignored (it cannot resurrect a dead attempt)', async () => {
    const { win } = installFakeDom();
    const attempt = loadSpotifyIframeApi(50);
    const assertion = expect(attempt).rejects.toThrow('spotify-api-timeout');
    await vi.advanceTimersByTimeAsync(50);
    await assertion;
    expect(win.onSpotifyIframeApiReady).toBeUndefined();
  });
});

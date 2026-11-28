/**
 * "Open the Unlock countries picker" - asked for by the post-upgrade page ("Explore overseas"), answered by the
 * Profile page's location section once it is on screen and Premium is confirmed.
 * It stays pending until the picker is closed (MainApp mounts twice on a cold start, so a picker opened by the first
 * instance can vanish), and lapses on its own after a minute so it can never keep forcing the Profile tab.
 */
const TTL_MS = 60_000;
let requestedAt = 0;
const listeners = new Set<() => void>();

export function requestCountriesPicker(): void {
  requestedAt = Date.now();
  listeners.forEach((l) => l());
}

export function isCountriesPickerRequested(): boolean {
  return requestedAt > 0 && Date.now() - requestedAt < TTL_MS;
}

/** The picker was closed (or saved): the request is done. */
export function clearCountriesPicker(): void {
  requestedAt = 0;
}

export function subscribeCountriesPicker(cb: () => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

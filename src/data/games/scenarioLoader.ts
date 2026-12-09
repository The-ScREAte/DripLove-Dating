import type { Scenario } from './types';

let bank: Promise<Scenario[]> | null = null;

/**
 * Every Test Your Toast scenario, loaded once as a single lazy chunk. A failed load (offline, a flaky connection) is not
 * remembered, so the next call tries the network again instead of replaying the failure.
 */
export const loadScenarioBank = (): Promise<Scenario[]> => {
  if (!bank) {
    bank = import('./scenarios')
      .then((m) => m.ALL_PACKS.flatMap((pack) => pack.scenarios))
      .catch((error: unknown) => {
        bank = null;
        throw error;
      });
  }
  return bank;
};

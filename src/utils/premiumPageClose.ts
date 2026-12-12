/**
 * When the Premium page may close ITSELF. Never because a paid member has nothing to buy (they see "Your plan" instead), and
 * never because of a confirmation that has nothing to do with this page (a background re-check of an old purchase fires the
 * same event). Only a purchase STARTED ON THIS PAGE, once it is confirmed and nothing is left to do, hands over to the
 * "what's unlocked" page.
 */
export const countsAsConfirmed = (startedHere: boolean, alreadyConfirmed: boolean): boolean => alreadyConfirmed || startedHere;

export const shouldClosePremiumPage = (s: { startedHere: boolean; confirmed: boolean; noSwitches: boolean; busy: boolean }): boolean =>
  s.startedHere && s.confirmed && s.noSwitches && !s.busy;

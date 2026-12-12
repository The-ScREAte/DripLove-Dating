/**
 * The store refused a purchase because the account already has that subscription ("already owned" on Google Play,
 * "already subscribed" on the App Store, ITEM_ALREADY_OWNED as a code). That is not a failure to apologise for: the plan is
 * theirs, so the app restores it instead of saying "Couldn't finish your purchase".
 */
export function isAlreadyOwnedError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return typeof err === 'string' && matches(err);
  const { message, code } = err as { message?: unknown; code?: unknown };
  return (typeof message === 'string' && matches(message)) || (typeof code === 'string' && matches(code));
}

const matches = (text: string): boolean => {
  const s = text.toLowerCase();
  return s.includes('already owned') || s.includes('already subscribed') || s.includes('item_already_owned');
};

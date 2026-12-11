import { describe, expect, it } from 'vitest';
import { shouldShowToast } from '@/hooks/use-toast';

const show = (title: string, description = '', variant?: 'destructive') => shouldShowToast({ title, description, variant } as never);

describe('which toasts a member sees', () => {
  it('shows real errors', () => {
    expect(show("Couldn't upload your photo", 'Please try again.', 'destructive')).toBe(true);
    expect(show("Couldn't send", 'Check your connection.')).toBe(true);
  });

  it('shows money problems and a purchase that is safe but waiting', () => {
    expect(show('Your purchase is safe', "We couldn't reach our server. Premium will switch on by itself once you're back online.")).toBe(true);
    expect(show("Couldn't confirm your purchase", 'Tap "Restore" on the Premium screen.')).toBe(true);
    expect(show('Linked to another account', 'The Apple or Google account on this phone already pays for a different DripLove account.')).toBe(true);
    expect(show('Please sign in to finish your purchase.')).toBe(true);
    expect(show('Payments are paused', 'Please try again in a little while.')).toBe(true);
  });

  it('shows session and sign-in problems', () => {
    expect(show('Session expired', 'Please sign in again.')).toBe(true);
  });

  it('hides every plain confirmation and welcome', () => {
    for (const [t, d] of [
      ['Welcome to Premium', 'Your Premium features are on. Enjoy.'],
      ['Premium is back on', ''],
      ['Photo updated', ''],
      ['Language updated', ''],
      ['Preferences updated', ''],
      ['Profile updated', ''],
      ['Refreshed', ''],
      ['Copied!', ''],
      ['Blocked', ''],
      ['Passed', ''],
      ['Photo order saved', ''],
      ['Upgrade to Premium', 'Get more swipes.'],
    ]) expect(show(t, d)).toBe(false);
  });
});

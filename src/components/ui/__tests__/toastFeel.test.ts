import { describe, it, expect } from 'vitest';
import { feelFor } from '../toastFeel';

describe('feelFor (what a toast feels like)', () => {
  it('a destructive toast is an error', () => {
    expect(feelFor('destructive', 'Something', 'happened')).toBe('error');
  });
  it('a plain toast that reports a failure or a warning feels like one', () => {
    expect(feelFor('default', 'Upload failed', undefined)).toBe('error');
    expect(feelFor(undefined, 'Saved', 'Unable to reach the server')).toBe('error');
    expect(feelFor('default', 'Warning', 'low battery')).toBe('warning');
  });
  it('plain information gets the lightest tap, not the success pattern', () => {
    expect(feelFor('default', 'Link copied', undefined)).toBe('light');
    expect(feelFor('default', 'Profile updated', 'Your changes are live.')).toBe('light');
  });
  it('a toast with a JSX title (a progress note) is information too', () => {
    expect(feelFor('default', { type: 'span' } as unknown as never, 'Checking your swipe balance...')).toBe('light');
  });
  it('never returns success: that is reserved for real wins', () => {
    for (const v of ['default', undefined, null, 'destructive']) {
      expect(feelFor(v as string | undefined, 'Hello', 'world')).not.toBe('success');
    }
  });
});

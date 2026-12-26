import { describe, expect, it } from 'vitest';
import { activeBadge, isLocalTimeSend, scheduledCount } from '../broadcastHistory';

describe('which sends are held for local time', () => {
  it('a rotation / scheduled push is', () => {
    expect(isLocalTimeSend({ type: 'push', push: { scheduled_broadcast_id: 'f1d2c3b4-0000-4000-8000-000000000001' } })).toBe(true);
  });

  it('a one-off admin push is not (it goes out straight away)', () => {
    expect(isLocalTimeSend({ type: 'push', push: { scheduled_broadcast_id: null } })).toBe(false);
    expect(isLocalTimeSend({ type: 'push', push: {} })).toBe(false);
    expect(isLocalTimeSend({ type: 'push' })).toBe(false);
  });

  it('an email is not', () => {
    expect(isLocalTimeSend({ type: 'email', push: { scheduled_broadcast_id: 'x' } })).toBe(false);
  });
});

// Shapes taken from real broadcast_campaigns rows (2026-12-26): rotation slots whose people are held for local time.
describe('broadcast history progress', () => {
  it('counts pending people as scheduled when the server waiting counter is 0', () => {
    const slot = { status: 'processing', totalRecipients: 43, successful: 0, failed: 0, skipped: 0, waiting: 0, emailed: 0 };
    expect(scheduledCount(slot)).toBe(43);
    expect(activeBadge(slot)).toBe('scheduled');
  });

  it('a one-person slot not yet due reads as 1 scheduled, not 0 delivered', () => {
    const slot = { status: 'processing', totalRecipients: 1, successful: 0, failed: 0, skipped: 0, waiting: 0 };
    expect(scheduledCount(slot)).toBe(1);
    expect(activeBadge(slot)).toBe('scheduled');
  });

  it('part-sent slot shows the rest as scheduled and the badge as sending', () => {
    const slot = { status: 'processing', totalRecipients: 89, successful: 86, failed: 0, skipped: 1, waiting: 2, emailed: 0 };
    expect(scheduledCount(slot)).toBe(2);
    expect(activeBadge(slot)).toBe('sending');
  });

  it('never goes below the server waiting count', () => {
    const slot = { status: 'processing', totalRecipients: 10, successful: 10, failed: 0, skipped: 0, waiting: 3 };
    expect(scheduledCount(slot)).toBe(3);
  });

  it('finished campaigns show no badge and only the server waiting count', () => {
    const done = { status: 'completed', totalRecipients: 18, successful: 18, failed: 0, skipped: 0, waiting: 0 };
    expect(scheduledCount(done)).toBe(0);
    expect(activeBadge(done)).toBeNull();
  });

  it('emailed people are already in skipped/failed and are not subtracted twice', () => {
    // 89 people: 80 delivered, 5 skipped (all 5 got the email copy), 4 still due.
    const slot = { status: 'processing', totalRecipients: 89, successful: 80, failed: 0, skipped: 5, waiting: 0, emailed: 5 };
    expect(scheduledCount(slot)).toBe(4);
    expect(activeBadge(slot)).toBe('sending');
  });

  it('everyone skipped and emailed leaves nothing scheduled', () => {
    const slot = { status: 'processing', totalRecipients: 3, successful: 0, failed: 0, skipped: 3, waiting: 0, emailed: 3 };
    expect(scheduledCount(slot)).toBe(0);
    expect(activeBadge(slot)).toBe('sending');
  });

  it('tolerates missing or bad numbers', () => {
    const slot = { status: 'queued', totalRecipients: Number.NaN, successful: 0, failed: 0 };
    expect(scheduledCount(slot)).toBe(0);
    expect(activeBadge(slot)).toBe('scheduled');
  });
});

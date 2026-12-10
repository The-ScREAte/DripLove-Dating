import { describe, expect, it, vi } from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({ supabase: {} }));
vi.mock('@/utils/adminProfiles', () => ({ adminGetProfiles: vi.fn() }));

import { cleanSearch, normalizeNoPhotoRow } from '../adminNoPhotoUsers';

describe('normalizeNoPhotoRow', () => {
  it('turns a database row into a complete record', () => {
    const u = normalizeNoPhotoRow({
      id: 'a1', first_name: 'Ama', last_name: 'Mensah', email: 'ama@example.com', country: 'GH',
      account_status: 'active', is_archived: false, created_at: '2026-11-01T10:00:00Z', last_seen: '2026-12-01T10:00:00Z',
      reason: 'never_uploaded', removed_count: 0,
    });
    expect(u).toMatchObject({ id: 'a1', firstName: 'Ama', reason: 'never_uploaded', archived: false, removedCount: 0 });
    expect(u.lastSeenAt).toBe('2026-12-01T10:00:00Z');
  });

  it('never throws or shows undefined for missing/odd values', () => {
    const u = normalizeNoPhotoRow({ id: 'b2', first_name: null, reason: 'nonsense', removed_count: 'x', is_archived: 'yes' });
    expect(u).toMatchObject({ firstName: '', lastName: '', email: '', accountStatus: 'active', reason: 'unknown', removedCount: 0, archived: false });
    expect(u.joinedAt).toBeNull();
  });

  it('falls back to last login, then joined date, for "last seen"', () => {
    expect(normalizeNoPhotoRow({ id: 'c', last_login_at: '2026-01-02', created_at: '2026-01-01' }).lastSeenAt).toBe('2026-01-02');
    expect(normalizeNoPhotoRow({ id: 'c', created_at: '2026-01-01' }).lastSeenAt).toBe('2026-01-01');
  });
});

describe('cleanSearch', () => {
  it('removes characters that could break a filter and trims', () => {
    expect(cleanSearch('  a,b(c)*d%e  ')).toBe('a b c d e');
    expect(cleanSearch('x'.repeat(200))).toHaveLength(60);
    expect(cleanSearch('')).toBe('');
  });
});

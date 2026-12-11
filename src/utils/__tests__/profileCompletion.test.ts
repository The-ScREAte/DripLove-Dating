import { describe, expect, it, vi } from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({ supabase: { rpc: vi.fn(), from: vi.fn() } }));

import { calculateProfileCompletion } from '../profileCompletion';

const full = {
  first_name: 'Ama', last_name: 'Mensah', bio: 'Hello', date_of_birth: '1995-01-01', city: 'Accra', country: 'Ghana',
  max_distance: 50, gender: 'female', preference: 'everyone', smoking: 'no', drinking: 'no', exercise_level: 'often',
  sleeping_schedule: 'early', occupation: 'Nurse', education_level: 'college', introvert_extrovert: 3,
  spontaneous_planner: 4, messy_organized: 2, fun_fact: 'I juggle', interests: ['a', 'b', 'c'],
};
const photos = [{ is_approved: true }, { is_approved: true }, { is_approved: true }];

describe('profile completion no longer decides the Verified badge', () => {
  it('a fully complete profile is 100% - and that says nothing about being verified', () => {
    const r = calculateProfileCompletion(full, photos);
    expect(r.completion).toBe(100);
    // The badge means "passed the face check" (profiles.is_verified). Completion must not carry a badge flag any more.
    expect('showVerifiedBadge' in r).toBe(false);
    expect(Object.keys(r).sort()).toEqual(['completion', 'completionCriteria', 'missingFields']);
  });

  it('an empty profile has no flag either, and a missing profile is zero', () => {
    expect('showVerifiedBadge' in calculateProfileCompletion({}, [])).toBe(false);
    const none = calculateProfileCompletion(null, []);
    expect(none.completion).toBe(0);
    expect('showVerifiedBadge' in none).toBe(false);
  });
});

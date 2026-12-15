import { describe, it, expect } from 'vitest';
import { formatCityName, formatHeightLabel, truncateCaption } from '../profileFormat';
import { placeShort } from '../countryShort';
import { shouldShowNoPhotosMessage } from '../ownPhotosCache';
import { extractDuplicateFaceDetails, formatDuplicateFaceMessage } from '../faceReference';
import { getSupabaseErrorMessage } from '../../lib/edgeFunctionError';

describe('profileFormat', () => {
  it('formats height in feet/inches and cm', () => {
    expect(formatHeightLabel(180)).toBe(`5'11" (180 cm)`);
  });
  it('truncates long captions only', () => {
    expect(truncateCaption('short')).toBe('short');
    expect(truncateCaption('a'.repeat(60))).toBe(`${'a'.repeat(50)}…`);
  });
});

describe('formatCityName', () => {
  it('capitalises lowercase city names for display', () => {
    expect(formatCityName('tema')).toBe('Tema');
    expect(formatCityName('ontario')).toBe('Ontario');
    expect(formatCityName('  new york ')).toBe('New York');
    expect(formatCityName('port-harcourt')).toBe('Port-Harcourt');
  });
  it('keeps joiners lowercase and never touches names that already have capitals', () => {
    expect(formatCityName('rio de janeiro')).toBe('Rio de Janeiro');
    expect(formatCityName('McKinney')).toBe('McKinney');
    expect(formatCityName("N'Djamena")).toBe("N'Djamena");
    expect(formatCityName('Accra')).toBe('Accra');
  });
  it('handles empty values', () => {
    expect(formatCityName(null)).toBe('');
    expect(formatCityName(undefined)).toBe('');
    expect(formatCityName('   ')).toBe('');
  });
  it('is used by the card location line', () => {
    expect(placeShort('tema', 'Ghana')).toBe('Tema, GH');
    expect(placeShort('ontario', 'CA')).toBe('Ontario, CA');
  });
});

describe('face + error helpers', () => {
  it('prefers a nested duplicateFace payload', () => {
    expect(extractDuplicateFaceDetails({ duplicateFace: { faceId: 'x' } })).toEqual({ faceId: 'x' });
    expect(extractDuplicateFaceDetails({ faceId: 'abc' }).faceId).toBe('abc');
    expect(formatDuplicateFaceMessage(null)).toContain('FACE-UNKNOWN');
  });
  it('extracts error messages', () => {
    expect(getSupabaseErrorMessage(new Error('e'))).toBe('e');
    expect(getSupabaseErrorMessage({ message: 'm' })).toBe('m');
    expect(getSupabaseErrorMessage({})).toBeUndefined();
  });
});

describe('shouldShowNoPhotosMessage', () => {
  it('stays quiet until the photo list has really loaded', () => {
    expect(shouldShowNoPhotosMessage(0, false)).toBe(false);
  });
  it('shows once loaded and empty, never when photos exist', () => {
    expect(shouldShowNoPhotosMessage(0, true)).toBe(true);
    expect(shouldShowNoPhotosMessage(2, true)).toBe(false);
    expect(shouldShowNoPhotosMessage(2, false)).toBe(false);
  });
});

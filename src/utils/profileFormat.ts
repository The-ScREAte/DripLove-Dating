/** Formats a height in cm as `5'11" (180 cm)`. */
export const formatHeightLabel = (cm: number): string => {
  const totalInches = Math.round(cm / 2.54);
  const feet = Math.floor(totalInches / 12);
  const inches = totalInches % 12;
  return `${feet}'${inches}" (${cm} cm)`;
};

/** Shortens a photo caption to 50 characters for cards and overlays. */
export const truncateCaption = (text: string): string =>
  text.length > 50 ? `${text.slice(0, 50).trimEnd()}…` : text;

/** Height as 5'11" - the compact form used in tight card headers. */
export const formatHeightShort = (cm: number): string => {
  const totalInches = Math.round(cm / 2.54);
  return `${Math.floor(totalInches / 12)}'${totalInches % 12}"`;
};

// Lowercase joiners that stay lowercase inside a city name ("Rio de Janeiro", "Stratford-upon-Avon").
const CITY_PARTICLES = new Set(['de', 'del', 'della', 'di', 'da', 'do', 'du', 'la', 'le', 'los', 'las', 'of', 'on', 'upon', 'the', 'van', 'von', 'au', 'en', 'sur', 'y']);

/**
 * City names come from free text and some arrive all lowercase ("tema", "ontario"): capitalise them for display.
 * Words that already carry a capital ("McKinney", "N'Djamena", "NYC") are left alone, so this never damages a good name.
 * Display only - never write the result back to the profile.
 */
export const formatCityName = (city?: string | null): string => {
  const raw = (city ?? '').trim();
  if (!raw) return '';
  let first = true;
  return raw
    .split(/(\s+|-)/)
    .map((part) => {
      if (!part || /^(\s+|-)$/.test(part)) return part;
      const isFirst = first;
      first = false;
      if (part !== part.toLowerCase()) return part;
      if (!isFirst && CITY_PARTICLES.has(part)) return part;
      return part.charAt(0).toUpperCase() + part.slice(1);
    })
    .join('');
};

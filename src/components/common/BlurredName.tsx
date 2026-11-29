import React from 'react';

// Stand-in first names. A locked card shows one of these, blurred, where the real name would be - the real
// name is never put on the page, so there is nothing to read by un-blurring or selecting the text.
const STAND_INS = ['Adwoa', 'Michael', 'Chioma', 'Kwame', 'Grace', 'Daniel', 'Esi', 'Tobi', 'Sarah', 'Kofi', 'Amara', 'James'];

const pick = (seed: string): string => {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return STAND_INS[(h >>> 0) % STAND_INS.length];
};

/** A locked card's name: a blurred stand-in, picked from `seed` so it stays the same between renders. */
export const BlurredName = ({ seed, className = '' }: { seed: string; className?: string }) => (
  <span className={`dl-blur-name ${className}`} aria-hidden="true">
    {pick(seed)}
  </span>
);

export default BlurredName;

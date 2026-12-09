import type { CSSProperties } from 'react';

/** "#1DB954" -> "29 185 84" (so CSS can use rgb(var(--brand-rgb) / .2)). Falls back to the brand pink. */
export const hexToRgbTriplet = (hex: string): string => {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex.trim());
  if (!m) return '249 168 212';
  return `${parseInt(m[1], 16)} ${parseInt(m[2], 16)} ${parseInt(m[3], 16)}`;
};

/** Inline style that hands a provider's colour to the small provider mark (music.css reads --brand-rgb). */
export const brandStyle = (hex: string): CSSProperties => ({ ['--brand-rgb' as string]: hexToRgbTriplet(hex) });

/**
 * Soft per-section accent colours for the own-profile page.
 *
 * Each section gets one hue from a small palette built around the brand
 * pink/purple plus a few calm complementary tones. They are only used for
 * small touches (header icon badge, the open section's faint wash/border,
 * the matching summary-chip icon) so the page stays dark and quiet while
 * sections are easy to tell apart at a glance.
 *
 * `rgb` is the base tone (space-separated, for rgb(... / alpha) washes) and
 * `fg` is a light tint of it used for icons - all `fg` values sit well above
 * WCAG AA (>= 7:1) on the page's near-black background.
 */
export interface SectionAccent {
  rgb: string;
  fg: string;
}

export const ACCENTS = {
  pink: { rgb: '236 72 153', fg: '#f9a8d4' },     // brand pink   (pink-500 / pink-300)
  violet: { rgb: '168 85 247', fg: '#d8b4fe' },   // brand purple (purple-500 / purple-300)
  indigo: { rgb: '99 102 241', fg: '#a5b4fc' },   // indigo-500 / indigo-300
  sky: { rgb: '14 165 233', fg: '#7dd3fc' },      // sky-500 / sky-300
  teal: { rgb: '20 184 166', fg: '#5eead4' },     // teal-500 / teal-300
  emerald: { rgb: '16 185 129', fg: '#6ee7b7' },  // emerald-500 / emerald-300
  amber: { rgb: '245 158 11', fg: '#fcd34d' },    // amber-500 / amber-300
  coral: { rgb: '249 115 22', fg: '#fdba74' },    // orange-500 / orange-300
  neutral: { rgb: '148 163 184', fg: '#cbd5e1' }, // slate-400 / slate-300
} satisfies Record<string, SectionAccent>;

/** Section key (as used by ProfilePage's toggleSection) -> accent. Adjacent
    sections on the page never share a hue. */
export const SECTION_ACCENTS: Record<string, SectionAccent> = {
  photos: ACCENTS.pink,
  basicInfo: ACCENTS.violet,
  advertisement: ACCENTS.amber,
  location: ACCENTS.sky,
  lifestyle: ACCENTS.emerald,
  workEducation: ACCENTS.indigo,
  aboutMe: ACCENTS.amber,
  personality: ACCENTS.pink,
  languages: ACCENTS.teal,
  pets: ACCENTS.coral,
  socialMedia: ACCENTS.violet,
  funQuestions: ACCENTS.sky,
  interests: ACCENTS.emerald,
  favorites: ACCENTS.pink,
  adinkra: ACCENTS.amber,
  accountActions: ACCENTS.neutral,
};

export const accentAlpha = (accent: SectionAccent, alpha: number) => `rgb(${accent.rgb} / ${alpha})`;

// Languages written right-to-left. Only Arabic ships today; the rest are listed
// so adding one later needs no code change here.
const RTL_LANGUAGES = new Set(['ar', 'he', 'fa', 'ur']);

/** Base language code of a BCP-47 tag: 'ar-EG' -> 'ar'. */
export const baseLanguage = (lng: string | null | undefined): string =>
  (lng ?? '').split(/[-_]/)[0].toLowerCase();

export const isRtlLanguage = (lng: string | null | undefined): boolean =>
  RTL_LANGUAGES.has(baseLanguage(lng));

/**
 * Keep <html lang> and <html dir> in step with the active language, so native
 * text direction, flex/grid order and logical CSS properties all flip for RTL.
 */
export const applyDocumentLanguage = (
  lng: string | null | undefined,
  root: HTMLElement | undefined = typeof document !== 'undefined' ? document.documentElement : undefined,
): void => {
  const code = baseLanguage(lng);
  if (!root || !code) return;
  root.lang = code;
  root.dir = isRtlLanguage(code) ? 'rtl' : 'ltr';
};

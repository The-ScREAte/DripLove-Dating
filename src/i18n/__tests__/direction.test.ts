import { describe, it, expect } from 'vitest';
import { applyDocumentLanguage, baseLanguage, isRtlLanguage } from '../direction';

describe('isRtlLanguage', () => {
  it('is true for Arabic, including regional tags', () => {
    expect(isRtlLanguage('ar')).toBe(true);
    expect(isRtlLanguage('ar-EG')).toBe(true);
    expect(isRtlLanguage('AR_sa')).toBe(true);
  });
  it('is false for every other shipped language and for empty input', () => {
    for (const l of ['en', 'fr', 'es', 'de', 'zh', 'sw', 'pt', 'en-US', '', null, undefined]) {
      expect(isRtlLanguage(l)).toBe(false);
    }
  });
  it('baseLanguage strips the region', () => {
    expect(baseLanguage('pt-BR')).toBe('pt');
  });
});

describe('applyDocumentLanguage', () => {
  // The test environment has no DOM; the helper only touches `lang` and `dir`.
  const root = () => ({ lang: '', dir: '' }) as HTMLElement;
  it('sets lang and dir=rtl for Arabic, and restores ltr afterwards', () => {
    const el = root();
    applyDocumentLanguage('ar', el);
    expect(el.lang).toBe('ar');
    expect(el.dir).toBe('rtl');
    applyDocumentLanguage('de', el);
    expect(el.lang).toBe('de');
    expect(el.dir).toBe('ltr');
  });
  it('ignores an empty language and leaves the document untouched', () => {
    const el = root();
    el.lang = 'en';
    el.dir = 'ltr';
    applyDocumentLanguage(undefined, el);
    expect(el.lang).toBe('en');
    expect(el.dir).toBe('ltr');
  });
});

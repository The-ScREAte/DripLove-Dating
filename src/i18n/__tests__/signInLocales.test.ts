import { describe, it, expect } from 'vitest';
import en from '../locales/en.json';
import fr from '../locales/fr.json';
import es from '../locales/es.json';
import de from '../locales/de.json';
import zh from '../locales/zh.json';
import sw from '../locales/sw.json';
import pt from '../locales/pt.json';
import ar from '../locales/ar.json';

type Tree = { [k: string]: string | string[] | Tree };
const LOCALES: Record<string, Tree> = { fr, es, de, zh, sw, pt, ar } as unknown as Record<string, Tree>;

const flatten = (node: unknown, prefix = ''): Record<string, string> => {
  if (typeof node === 'string') return { [prefix]: node };
  if (node && typeof node === 'object') {
    return Object.entries(node).reduce<Record<string, string>>(
      (acc, [k, v]) => Object.assign(acc, flatten(v, prefix ? `${prefix}.${k}` : k)),
      {},
    );
  }
  return {};
};

// Sign-in screen, About, legal footer and the terms-acceptance screen.
const SCREENS = ['welcome', 'legal', 'aboutUs', 'termsAcceptance', 'termsAccept', 'privacyPolicy', 'termsOfService'];
const inScreens = (key: string) => SCREENS.includes(key.split('.')[0]);

const enFlat = flatten(en);
const enKeys = Object.keys(enFlat).filter(inScreens);

describe('sign-in / About / legal copy exists in every locale', () => {
  for (const [lng, data] of Object.entries(LOCALES)) {
    const flat = flatten(data);
    it(`${lng}: has every English key for those screens, none empty`, () => {
      const missing = enKeys.filter((k) => !flat[k] || flat[k].trim() === '');
      expect(missing).toEqual([]);
    });
  }

  it('welcome.connectLink is translated (not the English word) outside English', () => {
    for (const [lng, data] of Object.entries(LOCALES)) {
      expect(flatten(data)['welcome.connectLink'], lng).not.toBe(enFlat['welcome.connectLink']);
    }
  });

  it('every welcome.legal keeps both link placeholders so the sentence survives reordering', () => {
    for (const [lng, data] of Object.entries({ en, ...LOCALES })) {
      const legal = flatten(data)['welcome.legal'];
      expect(legal, lng).toMatch(/<terms>[^<]+<\/terms>/);
      expect(legal, lng).toMatch(/<privacy>[^<]+<\/privacy>/);
    }
  });
});

describe('German sign-in copy is informal throughout', () => {
  const formal = /\b(Sie|Ihr|Ihre|Ihren|Ihrem|Ihrer|Ihnen)\b/;
  it('has no formal address in welcome, auth or the legal screens', () => {
    const flat = flatten(de);
    const offenders = Object.entries(flat)
      .filter(([k]) => k.startsWith('welcome.') || k.startsWith('auth.') || k.startsWith('termsAcceptance.') || k.startsWith('aboutUs.'))
      .filter(([, v]) => formal.test(v))
      .map(([k]) => k);
    expect(offenders).toEqual([]);
  });
});

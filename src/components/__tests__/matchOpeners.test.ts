import { describe, expect, it } from 'vitest';
import { MATCH_OPENERS, firstNameOf, hashString, matchKey, openerText, pickOpeners } from '../matchOpeners';
import en from '@/i18n/locales/en.json';

const tr = (_key: string, fallback: string, options?: Record<string, unknown>) =>
  options && typeof options.name === 'string' ? fallback.replace('{{name}}', options.name) : fallback;

describe('the match openers', () => {
  it('are a curated list of 16: playful, curious and warm, each with its own id and a short friendly line', () => {
    expect(MATCH_OPENERS).toHaveLength(16);
    expect(new Set(MATCH_OPENERS.map((o) => o.id)).size).toBe(16);
    for (const mood of ['playful', 'curious', 'warm'] as const) expect(MATCH_OPENERS.filter((o) => o.mood === mood).length).toBeGreaterThanOrEqual(4);
    for (const o of MATCH_OPENERS) {
      expect(o.text.length).toBeGreaterThan(10);
      expect(o.text.length).toBeLessThanOrEqual(80); // short enough to read on a chip and to answer
      expect(o.text).not.toMatch(/[<>]/);
      // no emoji pile-ups, nothing pushy
      expect((o.text.match(/\p{Extended_Pictographic}/gu) ?? []).length).toBeLessThanOrEqual(1);
      expect(o.text).not.toMatch(/\b(sexy|hot|bed|naked|kiss me|dm me)\b/i);
    }
  });

  it('every line has its English text in en.json under match.opener.<id> (and a plain version when it uses a name)', () => {
    const copy = (en as unknown as { match: { opener: Record<string, string> } }).match.opener;
    for (const o of MATCH_OPENERS) {
      expect(copy[o.id], o.id).toBe(o.text);
      if (o.text.includes('{{name}}')) expect(copy[`${o.id}Plain`], `${o.id}Plain`).toBeTruthy();
    }
  });

  it('hashes the same text to the same number every time', () => {
    expect(hashString('a:b')).toBe(hashString('a:b'));
    expect(hashString('a:b')).not.toBe(hashString('b:a'));
    expect(hashString('')).toBe(0x811c9dc5);
  });

  it('the same two people always share one key, whichever of them is looking', () => {
    expect(matchKey('u1', 'u2')).toBe(matchKey('u2', 'u1'));
    expect(pickOpeners(matchKey('u1', 'u2')).map((o) => o.id)).toEqual(pickOpeners(matchKey('u2', 'u1')).map((o) => o.id));
  });

  it('picks three different lines, one of each mood, and always the same three for a match', () => {
    for (let i = 0; i < 200; i += 1) {
      const key = `match-${i}`;
      const picked = pickOpeners(key);
      expect(picked).toHaveLength(3);
      expect(new Set(picked.map((o) => o.id)).size).toBe(3);
      expect(new Set(picked.map((o) => o.mood))).toEqual(new Set(['playful', 'curious', 'warm']));
      expect(pickOpeners(key).map((o) => o.id)).toEqual(picked.map((o) => o.id));
    }
  });

  it('varies from match to match: every line is used somewhere, and the order changes', () => {
    const used = new Set<string>();
    const firstMoods = new Set<string>();
    for (let i = 0; i < 400; i += 1) {
      const picked = pickOpeners(`pair-${i}`);
      picked.forEach((o) => used.add(o.id));
      firstMoods.add(picked[0].mood);
    }
    expect(used.size).toBe(16);
    expect(firstMoods.size).toBe(3);
  });

  it('can return fewer than three', () => {
    expect(pickOpeners('k', 1)).toHaveLength(1);
    expect(pickOpeners('k', 0)).toHaveLength(0);
    expect(pickOpeners('k', 9)).toHaveLength(3);
  });

  it('uses the first name where the line has one, and reads as a plain greeting when there is no name', () => {
    const hi = MATCH_OPENERS.find((o) => o.id === 'hiName')!;
    expect(openerText(hi, 'Kayla Mensah', tr)).toBe('Hi Kayla, so glad we matched. How is your week going?');
    const bare = openerText(hi, '', tr);
    expect(bare).not.toMatch(/\{\{|undefined|Hi ,/);
    expect(bare).toBe('So glad we matched. How is your week going?');
    const nice = MATCH_OPENERS.find((o) => o.id === 'nice')!;
    expect(openerText(nice, '   ', tr)).toBe('You seem like someone fun to talk to. How are you?');
  });

  it('keeps lines without a name exactly as written, trimmed and safe', () => {
    const song = MATCH_OPENERS.find((o) => o.id === 'song')!;
    expect(openerText(song, 'Kayla', tr)).toBe(song.text);
    expect(openerText(song, 'Kayla', () => '  <b>bold</b> hello\u0007  ')).toBe('bbold/b hello');
  });

  it('firstNameOf takes the first word only', () => {
    expect(firstNameOf('  Ama  Serwaa ')).toBe('Ama');
    expect(firstNameOf(undefined)).toBe('');
    expect(firstNameOf('')).toBe('');
  });
});

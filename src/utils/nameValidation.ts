// Names shown to other members must look like real names: letters only (any alphabet), at least two of
// them, no digits, emails, emoji or keyboard mashing. Used by sign-up and by profile edits.
const ALLOWED = /^[\p{L}\p{M}][\p{L}\p{M}' .-]*$/u;
const JUNK_WORDS = new Set([
  'test', 'tester', 'testing', 'asdf', 'asdfgh', 'qwerty', 'qwert', 'null', 'none', 'undefined', 'name',
  'user', 'admin', 'xxx', 'abc', 'abcd', 'na', 'nil', 'fake', 'nobody', 'unknown',
]);

export function getNameError(raw: string, label: 'first' | 'last'): string | null {
  const name = (raw || '').trim().replace(/\s+/g, ' ');
  const word = label === 'first' ? 'first' : 'last';
  if (!name) return `Please add your ${word} name`;
  if (name.length > 40) return `Your ${word} name is too long`;
  if (!ALLOWED.test(name)) return `Use letters only in your ${word} name`;
  const letters = Array.from(name.toLowerCase()).filter((c) => /\p{L}/u.test(c));
  if (letters.length < 2) return `Please enter your full ${word} name, not just an initial`;
  if (new Set(letters).size === 1) return `That ${word} name doesn't look real`;
  if (/(.)\1{3,}/iu.test(name)) return `That ${word} name doesn't look real`;
  if (JUNK_WORDS.has(name.toLowerCase())) return `That ${word} name doesn't look real`;
  // A name with several letters but no vowel at all (e.g. "bhhrk") is keyboard mashing.
  if (letters.length >= 4 && !/[aeiouyàáâãäåæèéêëìíîïòóôõöøùúûüœ]/i.test(name)) return `That ${word} name doesn't look real`;
  return null;
}

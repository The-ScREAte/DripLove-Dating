// Pick-lists for the optional profile traits. `value` is what is stored; `label` is the English fallback and
// `labelKey` the translation key (`traits.<group>.<value>`), so every screen that shows a trait - the editors,
// the cards, the details - reads it in the viewer's language.

export interface TraitOption {
  value: string;
  label: string;
  labelKey?: string;
}

type Translate = (key: string, fallback: string) => string;

const group = (ns: string, items: ReadonlyArray<{ value: string; label: string }>): TraitOption[] =>
  items.map((item) => ({ ...item, labelKey: `traits.${ns}.${item.value}` }));

export const FAMILY_PLANS_OPTIONS = group('familyPlans', [
  { value: 'want_children', label: 'I want children' },
  { value: 'dont_want_children', label: "I don't want children" },
  { value: 'have_and_want_more', label: 'I have kids & want more' },
  { value: 'have_and_dont_want_more', label: "I have kids & don't want more" },
  { value: 'not_sure', label: 'Not sure yet' },
]);

export const COMMUNICATION_STYLE_OPTIONS = group('communication', [
  { value: 'big_texter', label: 'Big texter' },
  { value: 'phone_caller', label: 'Phone caller' },
  { value: 'video_chatter', label: 'Video chatter' },
  { value: 'better_in_person', label: 'Better in person' },
  { value: 'bad_texter', label: 'Bad texter' },
]);

export const LOVE_STYLE_OPTIONS = group('loveStyle', [
  { value: 'thoughtful_gestures', label: 'Thoughtful gestures' },
  { value: 'receiving_gifts', label: 'Receiving gifts' },
  { value: 'physical_touch', label: 'Physical touch' },
  { value: 'compliments', label: 'Compliments' },
  { value: 'quality_time', label: 'Time together' },
]);

export const PETS_OPTIONS = group('pets', [
  { value: 'dog', label: 'Dog' },
  { value: 'cat', label: 'Cat' },
  { value: 'bird', label: 'Bird' },
  { value: 'fish', label: 'Fish' },
  { value: 'reptile', label: 'Reptile' },
  { value: 'small_pet', label: 'Hamster/Rabbit' },
  { value: 'want_a_pet', label: 'Want a pet' },
  { value: 'no_pets', label: 'No pets' },
  { value: 'allergic', label: 'Allergic to pets' },
]);

export const SOCIAL_MEDIA_OPTIONS = group('socialMedia', [
  { value: 'influencer', label: 'Influencer status' },
  { value: 'socially_active', label: 'Socially active' },
  { value: 'off_the_grid', label: 'Off the grid' },
  { value: 'passive_scroller', label: 'Passive scroller' },
]);

/** An option's label in the reader's language (the English label when no `t` is given or no key exists). */
export const optionText = (option: TraitOption, t?: Translate): string =>
  t && option.labelKey ? t(option.labelKey, option.label) : option.label;

/** The same options with their labels translated - what a chip picker needs. */
export const localizeOptions = (options: readonly TraitOption[], t: Translate): Array<{ value: string; label: string }> =>
  options.map((o) => ({ value: o.value, label: optionText(o, t) }));

// Shared value->label lookup for any of the option lists above (unknown values are shown as stored).
export const traitLabel = (options: readonly TraitOption[], value: string, t?: Translate): string => {
  const option = options.find((opt) => opt.value === value);
  return option ? optionText(option, t) : value;
};

// ---------------------------------------------------------------------------------------------------------------
// Lifestyle answers (smoking, drinking, exercise, sleep, free tonight). They are stored as short ids
// ('yes', 'socially', 'early_bird') and were shown raw ("early_bird"). These keys already exist in every language.
// ---------------------------------------------------------------------------------------------------------------

export type LifestyleKind = 'smoking' | 'drinking' | 'exercise' | 'sleep' | 'free_tonight';

const LIFESTYLE_KEYS: Record<LifestyleKind, Record<string, [key: string, fallback: string]>> = {
  smoking: { yes: ['common.yes', 'Yes'], no: ['common.no', 'No'], socially: ['profile.socially', 'Socially'] },
  drinking: { yes: ['common.yes', 'Yes'], no: ['common.no', 'No'], socially: ['profile.socially', 'Socially'] },
  exercise: {
    active: ['profile.exerciseOptions.active', 'Active'],
    moderate: ['profile.exerciseOptions.moderate', 'Moderate'],
    inactive: ['profile.exerciseOptions.inactive', 'Inactive'],
  },
  sleep: {
    early_bird: ['profile.sleepOptions.earlyBird', 'Early bird'],
    night_owl: ['profile.sleepOptions.nightOwl', 'Night owl'],
    flexible: ['profile.sleepOptions.flexible', 'Flexible'],
  },
  free_tonight: { yes: ['common.yes', 'Yes'], no: ['common.no', 'No'], sometimes: ['profile.sometimes', 'Sometimes'] },
};

const prettify = (value: string): string => {
  const spaced = value.replace(/_/g, ' ').trim();
  return spaced ? spaced.charAt(0).toUpperCase() + spaced.slice(1) : spaced;
};

/** "early_bird" -> "Early bird" (or its translation); a value we do not know is made readable, never shown raw. */
export const lifestyleText = (kind: LifestyleKind, value: string, t?: Translate): string => {
  const entry = LIFESTYLE_KEYS[kind]?.[value];
  if (!entry) return prettify(value);
  return t ? t(entry[0], entry[1]) : entry[1];
};

/** The relationship goal as a short label ("Serious", "Casual", "Open to anything"). */
export const intentText = (value: string, t?: Translate): string => {
  const known: Record<string, [string, string]> = {
    serious: ['profile.serious', 'Serious'],
    casual: ['profile.casual', 'Casual'],
    open_to_anything: ['profile.openToAnything', 'Open to anything'],
  };
  const entry = known[value];
  if (!entry) return prettify(value);
  return t ? t(entry[0], entry[1]) : entry[1];
};

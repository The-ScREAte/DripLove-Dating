import React from 'react';
import { Sparkles } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import ChipSelect from './ChipSelect';
import {
  DIET_OPTIONS,
  FAITH_OPTIONS,
  MAX_HOMETOWN,
  MAX_PRONOUNS,
  PRONOUN_OPTIONS,
  optionLabel,
  sanitizeHometown,
  savedAbout,
  zodiacLabel,
  zodiacOf,
  zodiacSign,
  type AboutMe,
} from '@/constants/aboutMe';

interface AboutMeSectionProps {
  editedProfile: { date_of_birth?: string | null; favorites?: unknown };
  isEditing: boolean;
  /** The new "more about me" answers (the page writes them into the favorites entry). */
  onAboutChange: (about: AboutMe) => void;
}

/**
 * Faith, diet, pronouns and hometown - all optional, none required. The star sign is shown too, but it is only ever
 * worked out from the birthday. Saved in the hidden Vibe entry of the favorites (no schema change).
 */
const AboutMeSection = ({ editedProfile, isEditing, onAboutChange }: AboutMeSectionProps) => {
  const { t } = useTranslation();
  const tr = (key: string, fallback: string) => t(key, fallback);
  const about = savedAbout(editedProfile.favorites);
  const sign = zodiacSign(zodiacOf(editedProfile.date_of_birth));
  const notSet = t('common.notSet', 'Not set');

  const setField = (patch: Partial<AboutMe>) => onAboutChange({ ...about, ...patch });
  const pickOne = (field: 'faith' | 'diet') => (value: string) =>
    setField({ [field]: about[field] === value ? undefined : value } as Partial<AboutMe>);
  const togglePronoun = (value: string) => {
    const cur = about.pronouns ?? [];
    const next = cur.includes(value) ? cur.filter((p) => p !== value) : cur.length >= MAX_PRONOUNS ? cur : [...cur, value];
    setField({ pronouns: next });
  };

  const options = (group: 'faith' | 'diet', list: typeof FAITH_OPTIONS) =>
    list.map((o) => ({ value: o.id, label: optionLabel(group, o.id, tr) }));

  return (
    <div className="space-y-5">
      <p className="text-sm text-white/60">{t('aboutMe.hint', "All optional. Share only what you're comfortable with.")}</p>

      <div className="space-y-1.5">
        <Label className="text-white">{t('aboutMe.faith', 'Faith')}</Label>
        <ChipSelect
          options={options('faith', FAITH_OPTIONS)}
          selected={about.faith ? [about.faith] : []}
          onToggle={pickOne('faith')}
          disabled={!isEditing}
          accent="amber"
          emptyText={notSet}
        />
      </div>

      <div className="space-y-1.5">
        <Label className="text-white">{t('aboutMe.diet', 'Diet')}</Label>
        <ChipSelect
          options={options('diet', DIET_OPTIONS)}
          selected={about.diet ? [about.diet] : []}
          onToggle={pickOne('diet')}
          disabled={!isEditing}
          accent="emerald"
          emptyText={notSet}
        />
      </div>

      <div className="space-y-1.5">
        <Label className="text-white">
          {t('aboutMe.pronouns', 'Pronouns')}
          {isEditing && (
            <span className="ml-2 text-xs font-normal text-white/50">{t('aboutMe.pronounsHint', { max: MAX_PRONOUNS, defaultValue: 'Pick up to {{max}}' })}</span>
          )}
        </Label>
        <ChipSelect
          options={PRONOUN_OPTIONS.map((o) => ({ value: o.id, label: o.label }))}
          selected={about.pronouns ?? []}
          onToggle={togglePronoun}
          disabled={!isEditing}
          accent="purple"
          emptyText={notSet}
        />
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="about-hometown" className="text-white">{t('aboutMe.hometown', 'Hometown')}</Label>
        <Input
          tone="dark"
          id="about-hometown"
          name="hometown"
          type="text"
          dir="auto"
          autoComplete="off"
          autoCapitalize="words"
          enterKeyHint="done"
          maxLength={MAX_HOMETOWN}
          disabled={!isEditing}
          value={about.hometown ?? ''}
          placeholder={t('aboutMe.hometownPlaceholder', 'e.g. Kumasi, Ghana')}
          onChange={(e) => setField({ hometown: sanitizeHometown(e.target.value) })}
          className="w-full disabled:text-white/60"
        />
      </div>

      {sign && (
        <div className="flex items-center gap-3 rounded-xl border border-white/10 bg-white/[0.04] px-3.5 py-3">
          <span className="text-2xl leading-none" aria-hidden="true">{sign.emoji}</span>
          <div className="min-w-0">
            <p className="text-sm font-semibold leading-tight text-white">
              {t('aboutMe.starSign', 'Star sign')}: {zodiacLabel(sign.id, tr)}
            </p>
            <p className="mt-0.5 flex items-center gap-1 text-xs text-white/55">
              <Sparkles className="h-3 w-3" aria-hidden="true" />
              {t('aboutMe.starSignHint', 'Worked out from your birthday.')}
            </p>
          </div>
        </div>
      )}
    </div>
  );
};

export default AboutMeSection;

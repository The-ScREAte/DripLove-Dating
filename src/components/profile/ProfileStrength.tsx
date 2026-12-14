import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Gauge } from 'lucide-react';
import CollapsibleSection from '@/components/ui/CollapsibleSection';
import { ACCENTS } from './sectionAccents';
import { getDeckModeNow } from '@/services/deckV2';
import { useProfileStrength, type ProfileStrengthData, type StrengthStep } from '@/services/profileStrength';

/** At most this many tips are listed: a short, calm list. */
const MAX_TIPS = 3;

interface CardProps {
  data: ProfileStrengthData;
  open: boolean;
  onToggle: () => void;
}

/**
 * Profile strength: how active, complete and responsive my profile is (0-100), the one next step that helps most and,
 * only when the server sends them, a few gentle tips. Never about looks. Sits on the Profile page as a collapsed section.
 */
export const ProfileStrengthCard: React.FC<CardProps> = ({ data, open, onToggle }) => {
  const { t } = useTranslation();
  const label = (s: StrengthStep, part: 'title' | 'hint') => t(`profile.strength.step.${s.key}.${part}`, { defaultValue: s[part] });
  const tips = data.tips.slice(0, MAX_TIPS);
  return (
    <CollapsibleSection
      title={t('profile.strength.title', 'Profile strength')}
      isOpen={open}
      onToggle={onToggle}
      id="section-profileStrength"
      accent={ACCENTS.teal}
      icon={Gauge}
      className="mt-3"
      headerRight={
        <span className="text-[13px] font-semibold tabular-nums text-white/80" data-testid="strength-score-pill">
          {data.score}
          <span className="text-white/45">/100</span>
        </span>
      }
    >
      <div className="space-y-3" data-testid="profile-strength">
        <div
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={data.score}
          aria-label={t('profile.strength.meterLabel', 'Profile strength')}
          className="h-2 w-full overflow-hidden rounded-full bg-white/10"
        >
          <div className="h-full rounded-full" style={{ width: `${data.score}%`, backgroundImage: 'linear-gradient(to right, #9333ea, #db2777)' }} />
        </div>

        {data.nextStep && (
          <div data-testid="strength-next-step">
            <p className="text-[13px] font-semibold text-white/90">
              <span className="text-white/55">{t('profile.strength.next', 'Next step')}: </span>
              {label(data.nextStep, 'title')}
            </p>
            {data.nextStep.hint && <p className="mt-0.5 text-[13px] text-white/60">{label(data.nextStep, 'hint')}</p>}
          </div>
        )}

        {tips.length > 0 && (
          <div data-testid="strength-tips">
            <p className="text-[13px] font-semibold text-white/80">{t('profile.strength.tipsIntro', 'Photos, bio and prompts help')}</p>
            <ul className="mt-1 space-y-1">
              {tips.map((tip) => (
                <li key={tip.key} className="text-[13px] text-white/60">
                  <span className="text-white/80">{label(tip, 'title')}</span>
                  {tip.hint ? ` - ${label(tip, 'hint')}` : ''}
                </li>
              ))}
            </ul>
          </div>
        )}

        <p className="text-[12px] text-white/45">{t('profile.strength.why', 'Why this matters: active, complete, responsive profiles are shown more.')}</p>
      </div>
    </CollapsibleSection>
  );
};

/**
 * Collapsed by default. Only for members on the new matching deck (deck mode v2): everyone else sees nothing and the server is
 * not asked. Shows nothing until the server answers (and for good when it has no profile strength yet).
 */
const ProfileStrength: React.FC<{ userId?: string | null; active?: boolean }> = ({ userId, active = true }) => {
  const v2 = getDeckModeNow(userId) === 'v2';
  const data = useProfileStrength(userId, active && v2);
  const [open, setOpen] = useState(false);
  if (!v2 || !data) return null;
  return <ProfileStrengthCard data={data} open={open} onToggle={() => setOpen((o) => !o)} />;
};

export default ProfileStrength;

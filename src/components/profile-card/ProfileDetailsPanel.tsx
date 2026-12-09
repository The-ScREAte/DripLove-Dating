import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Baby,
  Briefcase,
  Building2,
  GraduationCap,
  Gift,
  Heart,
  Languages,
  MapPin,
  MessageCircle,
  PawPrint,
  Ruler,
  Share2,
  Sparkles,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { displayFavorites, favoriteEmoji, formatFavoriteLabel, musicChipLabel, type FavoriteEntry } from '@/constants/favorites';
import {
  COMMUNICATION_STYLE_OPTIONS,
  FAMILY_PLANS_OPTIONS,
  LOVE_STYLE_OPTIONS,
  PETS_OPTIONS,
  SOCIAL_MEDIA_OPTIONS,
} from '@/constants/profileTraits';
import { formatHeightLabel } from '@/utils/profileFormat';
import { getPromptAnswers, promptQuestion } from '@/constants/prompts';
import { optionLabel as aboutOptionLabel, savedAbout, zodiacLabel, zodiacOf, zodiacSign } from '@/constants/aboutMe';
import { lifestyleText, traitLabel } from '@/constants/profileTraits';
import { isPlayableMusicLink } from '@/utils/musicLink';
import { MusicChip, MusicOpenLink } from '../music/MusicChip';
import { CaptionPhotoCard } from './CaptionPhotoCard';
import { SharedWithYou, VibeProfileSections } from './VibeSections';
import { FactRow, LabelValueRow, PersonalityBar, ProfileSection, RowList, TraitChips } from './ProfileSection';
import { asList, displayValue, formatLocationLabel, isLongText, isSpecified, relationshipIntentLabel, traitText } from './profileCardUtils';
import type { CaptionedPhoto, PhotoAnchor, ProfileCardData } from './types';
import IcebreakerInline from '../icebreaker/IcebreakerInline';
import type { IcebreakerTarget } from '../icebreaker/store';

interface ProfileDetailsPanelProps {
  profile: ProfileCardData;
  captionedPhotos?: CaptionedPhoto[];
  secondPhotoAnchor?: PhotoAnchor | null;
  /** The profile's app-language name (pre-fetched by the parent), if known. */
  preferredLanguageName?: string;
  /** Also list the profile's fun-question answers (used by the full profile dialog). */
  showFunQuestions?: boolean;
  /** When given, the "Break the ice" button sits at the top of the expanded details. */
  iceTarget?: IcebreakerTarget | null;
  /**
   * A favorite with a playable link becomes a labelled play row. Turn off where the screen already has its own music
   * control (the chat profile shows a chip under the name), so the same song is not offered twice.
   */
  musicRows?: boolean;
  className?: string;
}

/** Second line of a music row: their top artists when they typed a title too, else nothing (the row adds the provider). */
const musicRowSubtitle = (
  favorite: FavoriteEntry,
  tr: (key: string, fallback: string, vars?: Record<string, unknown>) => string
): string | undefined => {
  const artists = (favorite.topArtists ?? []).filter(Boolean);
  if (!favorite.detail?.trim() || artists.length === 0) return undefined;
  return artists.length === 1
    ? tr('discover.matchCard.topArtist', 'Top artist: {{artists}}', { artists: artists[0] })
    : tr('discover.matchCard.topArtists', 'Top artists: {{artists}}', { artists: artists.join(', ') });
};

/** Bio with a "Read more" toggle - long bios are never clipped, just folded. */
const BioText: React.FC<{ text: string }> = ({ text }) => {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const long = isLongText(text);
  return (
    <>
      <p
        dir="auto"
        className={cn(
          'whitespace-pre-line break-words text-[15px] leading-relaxed text-white/[0.88]',
          long && !open && 'line-clamp-4'
        )}
      >
        {text}
      </p>
      {long && (
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
          className="-mb-2 -mt-1 inline-flex min-h-touch items-center text-sm font-medium text-[#f9a8d4] underline-offset-4 hover:underline dl-focus"
        >
          {open ? t('discover.matchCard.showLess', 'Show less') : t('discover.matchCard.readMore', 'Read more')}
        </button>
      )}
    </>
  );
};

/**
 * The expanded profile details, shared by Discover, Liked Me, the profile
 * preview and Circle so every screen shows the same sections, in the same
 * order, with the same spacing. Renders content only - the parent owns the
 * scroll container and its height.
 */
export const ProfileDetailsPanel: React.FC<ProfileDetailsPanelProps> = ({
  profile,
  captionedPhotos = [],
  secondPhotoAnchor = null,
  preferredLanguageName,
  showFunQuestions = false,
  iceTarget,
  musicRows = true,
  className,
}) => {
  const { t } = useTranslation();
  const label = (key: string, fallback: string) => t(`discover.matchCard.${key}`, fallback);
  const tr = (key: string, fallback: string, vars?: Record<string, unknown>) =>
    t(key, { defaultValue: fallback, ...(vars ?? {}) }) as string;
  const tx = (key: string, fallback: string) => t(key, fallback) as string;

  const bio = profile.bio?.trim();
  const intent = relationshipIntentLabel(profile.relationship_intent, t as never);
  const hasHeight = typeof profile.height_cm === 'number' && profile.height_cm > 0;
  const locationLabel = formatLocationLabel(profile.city, profile.country);
  const hasGlance =
    !!locationLabel || !!intent || hasHeight || isSpecified(profile.family_plans) || !!profile.occupation?.trim() || !!profile.industry?.trim() || !!profile.education_level?.trim();

  const lifestyleRows = [
    { emoji: '🚬', label: label('smoking', 'Smoking'), value: profile.smoking, kind: 'smoking' as const },
    { emoji: '🍸', label: label('drinking', 'Drinking'), value: profile.drinking, kind: 'drinking' as const },
    { emoji: '🏋️', label: label('exercise', 'Exercise'), value: profile.exercise_level, kind: 'exercise' as const },
    { emoji: '😴', label: label('sleep', 'Sleep'), value: profile.sleeping_schedule, kind: 'sleep' as const },
  ].filter((row) => isSpecified(row.value));

  const personalityRows = [
    { value: profile.introvert_extrovert, left: label('introvert', 'Introvert'), right: label('extrovert', 'Extrovert') },
    { value: profile.spontaneous_planner, left: label('spontaneous', 'Spontaneous'), right: label('planner', 'Planner') },
    { value: profile.messy_organized, left: label('messy', 'Messy'), right: label('organized', 'Organized') },
  ].filter((row): row is { value: number; left: string; right: string } => typeof row.value === 'number');

  const communication = asList(profile.communication_style);
  const love = asList(profile.love_style);
  const interests = asList(profile.interests);
  const favorites = displayFavorites(asList(profile.favorites));
  // Favorites whose link the in-app player can play get their own labelled row; every other favorite stays a chip
  // (one with a link we cannot play keeps an honest "Open link" that leaves the app - it is never dressed up as music).
  const playableFavorites = musicRows ? favorites.filter((f) => !!f.link && isPlayableMusicLink(f.link)) : [];
  const otherFavorites = favorites.filter((f) => !playableFavorites.includes(f));
  const pets = asList(profile.pets);
  const languages = asList(profile.languages);

  // Prompts the person answered (the original three questions + the library), shown everywhere the details are.
  const prompts = getPromptAnswers(profile);
  void showFunQuestions;

  // Basics: star sign comes from the birthday; faith, diet, pronouns and hometown are the person's own optional answers.
  const about = savedAbout(profile.favorites);
  const sign = zodiacSign(zodiacOf((profile as { date_of_birth?: string | null }).date_of_birth));
  const basicsRows = [
    about.hometown ? { emoji: '📍', label: tx('aboutMe.hometown', 'Hometown'), value: about.hometown } : null,
    about.faith ? { emoji: '🙏', label: tx('aboutMe.faith', 'Faith'), value: aboutOptionLabel('faith', about.faith, tx) } : null,
    about.diet ? { emoji: '🥗', label: tx('aboutMe.diet', 'Diet'), value: aboutOptionLabel('diet', about.diet, tx) } : null,
    sign ? { emoji: sign.emoji, label: tx('aboutMe.starSign', 'Star sign'), value: zodiacLabel(sign.id, tx) } : null,
    about.pronouns?.length ? { emoji: '💬', label: tx('aboutMe.pronouns', 'Pronouns'), value: about.pronouns.map((p) => aboutOptionLabel('pronouns', p)).join(', ') } : null,
  ].filter((r): r is { emoji: string; label: string; value: string } => !!r);

  const photoAfter = (anchor: PhotoAnchor) =>
    secondPhotoAnchor === anchor && captionedPhotos[1] ? <CaptionPhotoCard photo={captionedPhotos[1]} /> : null;

  return (
    <div className={cn('mx-auto w-full max-w-2xl space-y-3.5 px-4 pb-6 pt-3 text-white', className)}>
      {iceTarget ? (
        <div className="flex justify-center pb-0.5">
          <IcebreakerInline target={iceTarget} className="!mt-0" />
        </div>
      ) : null}

      <SharedWithYou profile={profile} />

      {bio && (
        <ProfileSection title={label('about', 'About')}>
          <BioText key={profile.id ?? bio} text={bio} />
        </ProfileSection>
      )}

      {captionedPhotos[0] && <CaptionPhotoCard photo={captionedPhotos[0]} />}

      {hasGlance && (
        <ProfileSection title={label('atAGlance', 'At a glance')}>
          <RowList>
            {locationLabel && <FactRow icon={<MapPin />}>{locationLabel}</FactRow>}
            {intent && <FactRow icon={<Heart />}>{intent}</FactRow>}
            {hasHeight && <FactRow icon={<Ruler />}>{formatHeightLabel(profile.height_cm as number)}</FactRow>}
            {isSpecified(profile.family_plans) && (
              <FactRow icon={<Baby />}>{traitText(FAMILY_PLANS_OPTIONS, profile.family_plans, tx)}</FactRow>
            )}
            {profile.occupation?.trim() && <FactRow icon={<Briefcase />}>{profile.occupation}</FactRow>}
            {profile.industry?.trim() && <FactRow icon={<Building2 />}>{profile.industry}</FactRow>}
            {profile.education_level?.trim() && <FactRow icon={<GraduationCap />}>{profile.education_level}</FactRow>}
          </RowList>
        </ProfileSection>
      )}

      {photoAfter('workEducation')}

      {lifestyleRows.length > 0 && (
        <ProfileSection title={label('lifestyle', 'Lifestyle')}>
          <RowList>
            {lifestyleRows.map((row) => (
              <LabelValueRow key={row.label} emoji={row.emoji} label={row.label} value={lifestyleText(row.kind, row.value as string, tx)} />
            ))}
          </RowList>
        </ProfileSection>
      )}

      {photoAfter('lifestyle')}

      {personalityRows.length > 0 && (
        <ProfileSection title={label('personality', 'Personality')}>
          <div className="space-y-[18px] pb-0.5">
            {personalityRows.map((row) => (
              <PersonalityBar key={row.left} value={row.value} leftLabel={row.left} rightLabel={row.right} />
            ))}
          </div>
        </ProfileSection>
      )}

      {photoAfter('personality')}

      {prompts.length > 0 && (
        <ProfileSection title={tx('prompts.title', 'Prompts')}>
          <div className="space-y-3.5">
            {prompts.map((q) => (
              <div key={q.id}>
                <p dir="auto" className="text-[11.5px] font-medium uppercase tracking-[0.1em] text-white/50">{promptQuestion(q.id, tx)}</p>
                <p dir="auto" className="mt-1 whitespace-pre-line break-words text-[15px] leading-snug text-white/[0.88]">{q.answer}</p>
              </div>
            ))}
          </div>
        </ProfileSection>
      )}

      {basicsRows.length > 0 && (
        <ProfileSection title={tx('aboutMe.basics', 'Basics')}>
          <RowList>
            {basicsRows.map((row) => (
              <LabelValueRow key={row.label} emoji={row.emoji} label={row.label} value={row.value} />
            ))}
          </RowList>
        </ProfileSection>
      )}

      {communication.length > 0 && (
        <ProfileSection title={label('communicationStyle', 'Communication Style')} icon={<MessageCircle />}>
          <TraitChips items={communication.map((v) => traitText(COMMUNICATION_STYLE_OPTIONS, v, tx))} />
        </ProfileSection>
      )}

      {photoAfter('communicationStyle')}

      {love.length > 0 && (
        <ProfileSection title={label('loveStyle', 'Love Style')} icon={<Gift />}>
          <TraitChips items={love.map((v) => traitText(LOVE_STYLE_OPTIONS, v, tx))} />
        </ProfileSection>
      )}

      {interests.length > 0 && (
        <ProfileSection title={label('interests', 'Interests')} icon={<Sparkles />}>
          <TraitChips items={interests} />
        </ProfileSection>
      )}

      <VibeProfileSections profile={profile} />

      {favorites.length > 0 && (
        <ProfileSection title={label('favorites', 'Favorites')}>
          {playableFavorites.length > 0 && (
            <div className={cn('space-y-2.5', otherFavorites.length > 0 && 'mb-3')}>
              {playableFavorites.map((favorite) => (
                <MusicChip
                  key={`${favorite.category}-${favorite.link}`}
                  variant="row"
                  link={favorite.link as string}
                  label={musicChipLabel(favorite)}
                  subtitle={musicRowSubtitle(favorite, tr)}
                />
              ))}
            </div>
          )}
          {otherFavorites.length > 0 && (
            <TraitChips
              items={otherFavorites.map((favorite) => {
                // a link we cannot play gets a small "Open link" that may wrap under the label; a plain favorite keeps
                // the one-line-with-emoji layout it always had
                const external = !!favorite.link && !isPlayableMusicLink(favorite.link);
                return (
                  <span className={cn('inline-flex items-center gap-x-1.5', external && 'flex-wrap gap-y-1')}>
                    <span aria-hidden="true">{favoriteEmoji(favorite.category)}</span>
                    <span>{formatFavoriteLabel(favorite)}</span>
                    {external && <MusicOpenLink link={favorite.link as string} />}
                  </span>
                );
              })}
            />
          )}
        </ProfileSection>
      )}

      {pets.length > 0 && (
        <ProfileSection title={label('pets', 'Pets')} icon={<PawPrint />}>
          <TraitChips items={pets.map((v) => traitText(PETS_OPTIONS, v, tx))} />
        </ProfileSection>
      )}

      {(languages.length > 0 || preferredLanguageName) && (
        <ProfileSection title={label('languagesSpoken', 'Languages')} icon={<Languages />}>
          {languages.length > 0 && <TraitChips items={languages} />}
          {preferredLanguageName && (
            <div className={cn(languages.length > 0 && 'mt-3')}>
              <FactRow icon={<Languages />}>
                {label('language', 'Language')}: {preferredLanguageName}
              </FactRow>
            </div>
          )}
        </ProfileSection>
      )}

      {profile.social_media && (
        <ProfileSection title={label('socialMedia', 'Social Media')}>
          <FactRow icon={<Share2 />}>{traitText(SOCIAL_MEDIA_OPTIONS, profile.social_media, tx)}</FactRow>
        </ProfileSection>
      )}
    </div>
  );
};

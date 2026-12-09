import React from 'react';
import { useTranslation } from 'react-i18next';
import { displayFavorites } from '@/constants/favorites';
import { Home, Ruler, Briefcase, GraduationCap, User, UserRound, Heart, Compass, Wine, Plus, Languages, Baby, MessageCircle, Gift, PawPrint, Share2, Sparkles, Star, Lightbulb, FileText } from 'lucide-react';
import { FAMILY_PLANS_OPTIONS, SOCIAL_MEDIA_OPTIONS, intentText, lifestyleText, traitLabel } from '@/constants/profileTraits';
import { getPromptAnswers } from '@/constants/prompts';
import { savedAbout } from '@/constants/aboutMe';
import { formatHeightShort } from '@/utils/profileFormat';
import { displayValue } from '../profile-card/profileCardUtils';
import { SECTION_ACCENTS } from './sectionAccents';

interface ProfileBasicsChipsProps {
  editedProfile: any;
  onOpenSection: (section: string) => void;
}

const ProfileBasicsChips = ({ editedProfile, onOpenSection }: ProfileBasicsChipsProps) => {
  const { t } = useTranslation();
  const tr = (key: string, fallback: string) => t(key, fallback) as string;
  // gender / looking-for are stored as ids ('female', 'both'); show them in the reader's language
  const genderText = (value?: string | null) => (value ? tr(`profile.genderOptions.${value}`, displayValue(value)) : '');
  const lifestyle = editedProfile.drinking
    ? lifestyleText('drinking', editedProfile.drinking, tr)
    : editedProfile.smoking
      ? lifestyleText('smoking', editedProfile.smoking, tr)
      : '';
  const promptCount = getPromptAnswers(editedProfile).length;
  const aboutCount = (() => {
    const a = savedAbout(editedProfile.favorites);
    return (a.faith ? 1 : 0) + (a.diet ? 1 : 0) + (a.pronouns?.length ? 1 : 0) + (a.hometown ? 1 : 0);
  })();
  const languages: string[] = Array.isArray(editedProfile.languages) ? editedProfile.languages : [];
  const communicationStyle: string[] = Array.isArray(editedProfile.communication_style) ? editedProfile.communication_style : [];
  const loveStyle: string[] = Array.isArray(editedProfile.love_style) ? editedProfile.love_style : [];
  const pets: string[] = Array.isArray(editedProfile.pets) ? editedProfile.pets : [];
  const interests: string[] = Array.isArray(editedProfile.interests) ? editedProfile.interests : [];
  const favorites: unknown[] = displayFavorites(Array.isArray(editedProfile.favorites) ? editedProfile.favorites : []);

  // label is '' when nothing's set yet - the chip then renders icon + a bare "+"
  // (an add-it prompt) instead of a placeholder word, keeping it tiny.
  const chips: { key: string; icon: React.ReactNode; label: string; section: string; border: string }[] = [
    // Bio is the one Basic Info field not already collected at signup (name/DOB
    // are), and it's the whole 15pts or nothing - most profiles that are stuck
    // below 100% are missing just this, so it gets its own chip to flag that.
    {
      key: 'bio',
      icon: <FileText className="w-3.5 h-3.5" />,
      label: editedProfile.bio?.trim() ? '✓' : '',
      section: 'basicInfo',
      border: 'border-green-500/50',
    },
    {
      key: 'location',
      icon: <Home className="w-3.5 h-3.5" />,
      label: editedProfile.city || '',
      section: 'location',
      border: 'border-blue-500/50',
    },
    {
      key: 'height',
      icon: <Ruler className="w-3.5 h-3.5" />,
      label: editedProfile.height_cm ? formatHeightShort(editedProfile.height_cm) : '',
      section: 'basicInfo',
      border: 'border-purple-500/50',
    },
    {
      key: 'job',
      icon: <Briefcase className="w-3.5 h-3.5" />,
      label: (editedProfile.occupation === 'Other' ? editedProfile.occupationCustom : editedProfile.occupation) || '',
      section: 'workEducation',
      border: 'border-amber-500/50',
    },
    {
      key: 'education',
      icon: <GraduationCap className="w-3.5 h-3.5" />,
      label: (editedProfile.education_level === 'Other' ? editedProfile.education_level_custom : editedProfile.education_level) || '',
      section: 'workEducation',
      border: 'border-indigo-500/50',
    },
    {
      key: 'gender',
      icon: <User className="w-3.5 h-3.5" />,
      label: genderText(editedProfile.gender),
      section: 'location',
      border: 'border-pink-500/50',
    },
    {
      key: 'lookingFor',
      icon: <Heart className="w-3.5 h-3.5" />,
      label: genderText(editedProfile.preference),
      section: 'location',
      border: 'border-rose-500/50',
    },
    {
      key: 'intent',
      icon: <Compass className="w-3.5 h-3.5" />,
      label: editedProfile.relationship_intent ? intentText(editedProfile.relationship_intent, tr) : '',
      section: 'lifestyle',
      border: 'border-cyan-500/50',
    },
    {
      key: 'lifestyle',
      icon: <Wine className="w-3.5 h-3.5" />,
      label: lifestyle,
      section: 'lifestyle',
      border: 'border-emerald-500/50',
    },
    {
      key: 'languages',
      icon: <Languages className="w-3.5 h-3.5" />,
      label: languages.length > 0 ? String(languages.length) : '',
      section: 'languages',
      border: 'border-teal-500/50',
    },
    {
      key: 'familyPlans',
      icon: <Baby className="w-3.5 h-3.5" />,
      label: editedProfile.family_plans ? traitLabel(FAMILY_PLANS_OPTIONS, editedProfile.family_plans, tr) : '',
      section: 'lifestyle',
      border: 'border-fuchsia-500/50',
    },
    {
      key: 'communicationStyle',
      icon: <MessageCircle className="w-3.5 h-3.5" />,
      label: communicationStyle.length > 0 ? String(communicationStyle.length) : '',
      section: 'personality',
      border: 'border-sky-500/50',
    },
    {
      key: 'loveStyle',
      icon: <Gift className="w-3.5 h-3.5" />,
      label: loveStyle.length > 0 ? String(loveStyle.length) : '',
      section: 'personality',
      border: 'border-red-500/50',
    },
    {
      key: 'pets',
      icon: <PawPrint className="w-3.5 h-3.5" />,
      label: pets.length > 0 ? String(pets.length) : '',
      section: 'pets',
      border: 'border-orange-500/50',
    },
    {
      key: 'socialMedia',
      icon: <Share2 className="w-3.5 h-3.5" />,
      label: editedProfile.social_media ? traitLabel(SOCIAL_MEDIA_OPTIONS, editedProfile.social_media, tr) : '',
      section: 'socialMedia',
      border: 'border-violet-500/50',
    },
    // Completion needs 3+ interests, not just 1 - "2" alone reads as done when
    // it isn't, so this shows "2/3" until the threshold is actually met.
    {
      key: 'interests',
      icon: <Sparkles className="w-3.5 h-3.5" />,
      label: interests.length === 0 ? '' : interests.length < 3 ? `${interests.length}/3` : String(interests.length),
      section: 'interests',
      border: 'border-lime-500/50',
    },
    {
      key: 'favorites',
      icon: <Star className="w-3.5 h-3.5" />,
      label: favorites.length > 0 ? String(favorites.length) : '',
      section: 'favorites',
      border: 'border-yellow-500/50',
    },
    {
      key: 'funQuestions',
      icon: <Lightbulb className="w-3.5 h-3.5" />,
      label: promptCount > 0 ? String(promptCount) : '',
      section: 'funQuestions',
      border: 'border-pink-400/50',
    },
    {
      key: 'aboutMe',
      icon: <UserRound className="w-3.5 h-3.5" />,
      label: aboutCount > 0 ? String(aboutCount) : '',
      section: 'aboutMe',
      border: 'border-amber-400/50',
    },
  ];

  // Two rows, filled column-first (item 0 -> row 1, item 1 -> row 2, item 2 -> row 1, ...)
  // so related traits (e.g. Job/Education) land in the same visual column.
  const row1 = chips.filter((_, i) => i % 2 === 0);
  const row2 = chips.filter((_, i) => i % 2 === 1);

  const renderChip = (chip: (typeof chips)[number]) => (
    <button
      key={chip.key}
      type="button"
      onClick={() => onOpenSection(chip.section)}
      style={{ height: 26, minHeight: 26, padding: '0 10px' }}
      className="flex items-center gap-1.5 rounded-full bg-white/[0.06] text-white/85 text-[12px] leading-none whitespace-nowrap hover:bg-white/10 transition-colors shrink-0 [&_svg]:text-white/55"
    >
      {/* Icon takes the colour of the section the chip opens, so chips and
          section headers read as one system. */}
      <span className="flex items-center [&_svg]:!text-current" style={{ color: SECTION_ACCENTS[chip.section]?.fg }}>
        {chip.icon}
      </span>
      {chip.label ? <span>{chip.label}</span> : <Plus className="w-3 h-3 opacity-70" />}
    </button>
  );

  return (
    <div className="overflow-x-auto pt-2 pb-2 -mx-1 px-1 scrollbar-hide">
      <div className="flex flex-col gap-2 w-max mx-auto">
        <div className="flex gap-2">{row1.map(renderChip)}</div>
        <div className="flex gap-2">{row2.map(renderChip)}</div>
      </div>
    </div>
  );
};

export default ProfileBasicsChips;

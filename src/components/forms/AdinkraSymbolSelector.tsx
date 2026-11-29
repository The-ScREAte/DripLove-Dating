import React, { useMemo, useState } from 'react';
import { Check, ChevronDown, Info } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { AFRICAN_SYMBOL_GROUPS, MAX_CULTURAL_SIGNS, type SymbolGroup } from '@/constants/africanSymbols';

interface AdinkraSymbolSelectorProps {
  selectedSymbols: string[];
  onChange: (symbols: string[]) => void;
  userCountry?: string;
  /** shown right under the header, where it can be seen (not below a long grid) */
  error?: string;
}

// Asian countries for Chinese Zodiac
const ASIAN_COUNTRIES = ['china', 'japan', 'korea', 'vietnam', 'thailand', 'singapore', 'malaysia', 'indonesia', 'philippines', 'hong kong', 'taiwan', 'mongolia', 'cambodia', 'laos', 'myanmar', 'brunei'];

/** The first sentence of a group's long description: enough to say what it is. */
const firstSentence = (text: string) => {
  const m = text.match(/^.*?[.!?](\s|$)/);
  return (m ? m[0] : text).trim();
};

/** A round "i" with a full 44px tap target; the visible circle stays small. */
const InfoButton = ({ label, open, onClick }: { label: string; open: boolean; onClick: () => void }) => (
  <button
    type="button"
    aria-label={label}
    aria-expanded={open}
    onClick={onClick}
    className="-m-2.5 flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-white/60 transition-colors hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-pink-500/60 aria-expanded:text-pink-300"
  >
    <Info className="h-[18px] w-[18px]" aria-hidden="true" />
  </button>
);

/** One inline note (never a floating pop-up that covers the title). */
const Note = ({ children }: { children: React.ReactNode }) => (
  <p className="mt-2 rounded-xl bg-white/[0.06] px-3 py-2.5 text-[13px] leading-snug text-white/75 dl-fade-in">{children}</p>
);

interface SymbolPickerProps {
  group: SymbolGroup;
  selected: string[];
  showMeanings: boolean;
  onToggle: (name: string) => void;
}

/** A group's signs: compact tiles, or (with meanings on) full-width rows that say what each one means. */
const SymbolPicker = ({ group, selected, showMeanings, onToggle }: SymbolPickerProps) => {
  // One sign: nothing is ever greyed out - tapping another sign simply replaces the current one.
  const full = false;
  return (
    <ul className={showMeanings ? 'grid gap-1.5' : 'grid grid-cols-3 gap-1.5 min-[380px]:grid-cols-4 sm:grid-cols-6'}>
      {group.symbols.map((symbol) => {
        const isSelected = selected.includes(symbol.name);
        const disabled = full && !isSelected;
        const icon = (
          <span
            className="flex h-8 w-8 shrink-0 items-center justify-center [&_svg]:h-8 [&_svg]:w-8"
            aria-hidden="true"
            dangerouslySetInnerHTML={{ __html: symbol.svg }}
          />
        );
        const tick = isSelected && (
          <span className="absolute right-1.5 top-1.5 flex h-[18px] w-[18px] items-center justify-center rounded-full bg-pink-500 text-white" aria-hidden="true">
            <Check className="h-3 w-3" strokeWidth={3.5} />
          </span>
        );
        const base =
          'relative w-full rounded-xl border text-white transition-[background-color,border-color,opacity] duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-pink-500/60 ' +
          (isSelected
            ? 'border-pink-500 bg-pink-500/15'
            : disabled
              ? 'border-white/10 bg-white/[0.04] opacity-40'
              : 'border-white/10 bg-white/[0.06] active:bg-white/[0.1]');
        return (
          <li key={symbol.name}>
            <button
              type="button"
              aria-pressed={isSelected}
              aria-disabled={disabled || undefined}
              aria-label={showMeanings ? undefined : `${symbol.name}. ${symbol.meaning}`}
              onClick={() => !disabled && onToggle(symbol.name)}
              className={
                showMeanings
                  ? `${base} flex min-h-[56px] items-center gap-3 px-3 py-2 pr-9 text-left`
                  : `${base} flex min-h-[76px] flex-col items-center justify-center gap-1.5 px-0.5 py-2`
              }
            >
              {icon}
              {showMeanings ? (
                <span className="min-w-0">
                  <span className="block text-[14px] font-semibold leading-tight">{symbol.name}</span>
                  <span className="mt-0.5 block text-[12.5px] leading-snug text-white/65">{symbol.meaning}</span>
                </span>
              ) : (
                <span className="line-clamp-2 w-full text-center text-[11px] font-medium leading-tight tracking-[-0.01em] text-white/90 [overflow-wrap:normal]">{symbol.name}</span>
              )}
              {tick}
            </button>
          </li>
        );
      })}
    </ul>
  );
};

const AdinkraSymbolSelector: React.FC<AdinkraSymbolSelectorProps> = ({ selectedSymbols, onChange, userCountry, error }) => {
  const { t } = useTranslation();
  const [expandedGroup, setExpandedGroup] = useState<string | null>(null);
  const [showOtherCountries, setShowOtherCountries] = useState(false);
  const [showAbout, setShowAbout] = useState(false);
  const [aboutGroup, setAboutGroup] = useState<string | null>(null);
  const [showMeanings, setShowMeanings] = useState(false);

  // The user's own country's signs come first.
  const userCountryGroup = useMemo(() => {
    if (!userCountry) return null;
    return (
      AFRICAN_SYMBOL_GROUPS.find(
        (group) =>
          group.country.toLowerCase().includes(userCountry.toLowerCase()) || userCountry.toLowerCase().includes(group.country.toLowerCase()),
      ) ?? null
    );
  }, [userCountry]);

  // Country not in the list: the Western zodiac (and the Chinese one in Asia) instead.
  const defaultGroups = useMemo(() => {
    if (userCountryGroup || !userCountry) return [];
    const isAsian = ASIAN_COUNTRIES.some((asian) => userCountry.toLowerCase().includes(asian) || asian.includes(userCountry.toLowerCase()));
    const western = AFRICAN_SYMBOL_GROUPS.find((g) => g.id === 'western-zodiac');
    const chinese = AFRICAN_SYMBOL_GROUPS.find((g) => g.id === 'chinese-zodiac');
    return [western, isAsian ? chinese : undefined].filter((g): g is SymbolGroup => !!g);
  }, [userCountry, userCountryGroup]);

  const openGroups = useMemo(() => (userCountryGroup ? [userCountryGroup] : defaultGroups), [userCountryGroup, defaultGroups]);
  const otherCountryGroups = useMemo(() => {
    const exclude = new Set(openGroups.map((g) => g.id));
    return AFRICAN_SYMBOL_GROUPS.filter((group) => !exclude.has(group.id));
  }, [openGroups]);

  const countIn = (group: SymbolGroup) => group.symbols.filter((s) => selectedSymbols.includes(s.name)).length;

  const toggleSymbol = (name: string) => {
    // One sign: tapping another replaces it; tapping the chosen one clears it.
    if (selectedSymbols.includes(name)) onChange(selectedSymbols.filter((s) => s !== name));
    else onChange([name]);
  };

  const groupHeader = (group: SymbolGroup) => {
    const n = countIn(group);
    return (
      <>
        <span className="text-xl leading-none" aria-hidden="true">
          {group.flag}
        </span>
        <span className="min-w-0 flex-1 truncate text-[15px] font-semibold">{group.country}</span>
        {n > 0 && <span className="shrink-0 text-[13px] font-medium text-pink-300">{t('onboarding.signs.chosen', 'Chosen')}</span>}
      </>
    );
  };

  const aboutLabel = t('onboarding.signs.aboutGroup', 'About these signs');

  return (
    <div className="space-y-4">
      <div>
        <div className="flex min-h-[44px] items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <span className="text-[15px] font-semibold tracking-tight text-white">
              {t('onboarding.signs.label', 'Cultural sign')} <span className="text-pink-400">*</span>
            </span>
            <InfoButton label={t('onboarding.signs.about', 'What are cultural signs?')} open={showAbout} onClick={() => setShowAbout((o) => !o)} />
          </div>
          <span className="flex shrink-0 items-center gap-1.5 text-sm font-medium text-white/70" aria-live="polite">
            <span className={`h-2 w-2 rounded-full ${selectedSymbols.length > 0 ? 'bg-emerald-400' : 'bg-white/25'}`} aria-hidden="true" />
            {selectedSymbols.length > 0 ? t('onboarding.signs.chosen', 'Chosen') : t('onboarding.signs.pickOne', 'Pick one')}
          </span>
        </div>
        {showAbout && (
          <Note>{t('onboarding.signs.aboutText', { max: MAX_CULTURAL_SIGNS, defaultValue: 'Pick the one symbol that feels most like you. It shows on your profile and powers Sign Match.' })}</Note>
        )}
        {error && (
          <p role="alert" className="mt-2 text-[13px] font-medium text-red-400">
            {error}
          </p>
        )}
        <button
          type="button"
          aria-pressed={showMeanings}
          onClick={() => setShowMeanings((s) => !s)}
          className="-mx-1 mt-1 flex min-h-[44px] items-center gap-1.5 rounded-lg px-1 text-[13.5px] font-semibold text-pink-300 hover:text-pink-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-pink-500/60"
        >
          {showMeanings ? t('onboarding.signs.hideMeanings', 'Hide meanings') : t('onboarding.signs.showMeanings', 'Show what each sign means')}
        </button>
      </div>

      {openGroups.map((group) => (
        <section key={group.id} className="rounded-2xl border border-white/10 text-white" aria-label={group.country}>
          <div className="border-b border-white/10 px-3 py-1">
            <div className="flex min-h-[44px] items-center gap-2.5">
              {groupHeader(group)}
              <InfoButton label={aboutLabel} open={aboutGroup === group.id} onClick={() => setAboutGroup((g) => (g === group.id ? null : group.id))} />
            </div>
            {aboutGroup === group.id && <div className="pb-2.5">{<Note>{firstSentence(group.description)}</Note>}</div>}
          </div>
          <div className="p-2">
            <SymbolPicker group={group} selected={selectedSymbols} showMeanings={showMeanings} onToggle={toggleSymbol} />
          </div>
        </section>
      ))}

      <div className="space-y-2">
        <button
          type="button"
          aria-expanded={showOtherCountries}
          onClick={() => setShowOtherCountries((s) => !s)}
          className="flex h-12 w-full items-center justify-between rounded-full border border-white/15 bg-white/[0.04] px-4 text-white transition-colors hover:bg-white/[0.08]"
        >
          <span className="flex items-center gap-2">
            <span className="text-xl" aria-hidden="true">
              🌍
            </span>
            <span className="text-sm font-medium">{t('onboarding.signs.browse', 'Browse other signs')}</span>
          </span>
          <ChevronDown className={`h-5 w-5 transition-transform ${showOtherCountries ? 'rotate-180' : ''}`} aria-hidden="true" />
        </button>

        {showOtherCountries && (
          <div className="space-y-2">
            {otherCountryGroups.map((group) => {
              const isExpanded = expandedGroup === group.id;
              return (
                <section key={group.id} className="rounded-2xl border border-white/10 text-white" aria-label={group.country}>
                  <div className="flex items-center gap-1 pr-3">
                    <button
                      type="button"
                      aria-expanded={isExpanded}
                      onClick={() => {
                        setExpandedGroup((prev) => (prev === group.id ? null : group.id));
                        setAboutGroup(null);
                      }}
                      className="flex min-h-[52px] min-w-0 flex-1 items-center gap-2.5 rounded-2xl px-3 text-left hover:bg-white/[0.05]"
                    >
                      {groupHeader(group)}
                      <ChevronDown className={`h-4 w-4 shrink-0 text-white/50 transition-transform ${isExpanded ? 'rotate-180' : ''}`} aria-hidden="true" />
                    </button>
                    {isExpanded && (
                      <InfoButton label={aboutLabel} open={aboutGroup === group.id} onClick={() => setAboutGroup((g) => (g === group.id ? null : group.id))} />
                    )}
                  </div>
                  {isExpanded && (
                    <div className="border-t border-white/10 p-2">
                      {aboutGroup === group.id && <div className="px-1 pb-2">{<Note>{firstSentence(group.description)}</Note>}</div>}
                      <SymbolPicker group={group} selected={selectedSymbols} showMeanings={showMeanings} onToggle={toggleSymbol} />
                    </div>
                  )}
                </section>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};

export default React.memo(AdinkraSymbolSelector);

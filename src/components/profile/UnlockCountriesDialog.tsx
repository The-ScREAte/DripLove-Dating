import React, { useState, useEffect, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Label } from '@/components/ui/label';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Input } from '@/components/ui/input';
import { Globe, Check, X, Search } from 'lucide-react';
import { supabase } from '@/integrations/supabase/client';
import { useToast } from '@/hooks/use-toast';
import { getCountriesList } from '@/constants/locationData';
import { useMemberTier } from '@/hooks/useGoldMember';
import { openPremiumUpgrade } from '@/popups';
import { GOLD_COUNTRIES, SILVER_COUNTRIES } from '@/constants/premiumPlans';

interface UnlockCountriesDialogProps {
  isOpen: boolean;
  onClose: () => void;
  userId: string;
  currentCountry: string;
  currentCountryCode: string;
  unlockedCountries: string[];
  onSave: (countries: string[]) => void;
}

// Silver members may add up to 3 countries beyond their own, Gold members up to 6 (the server enforces the same caps:
// entitled_country_codes / profile_unlocked_countries_guard).

const UnlockCountriesDialog = ({
  isOpen,
  onClose,
  userId,
  currentCountry,
  currentCountryCode,
  unlockedCountries,
  onSave
}: UnlockCountriesDialogProps) => {
  const { t } = useTranslation();
  const { toast } = useToast();
  const isGold = useMemberTier(userId).gold;
  const MAX_UNLOCKED = isGold ? GOLD_COUNTRIES : SILVER_COUNTRIES;
  const [selectedCountries, setSelectedCountries] = useState<string[]>(unlockedCountries || []);
  const [isSaving, setIsSaving] = useState(false);
  const [countries, setCountries] = useState<{ code: string; name: string }[]>([]);
  const [searchQuery, setSearchQuery] = useState('');
  // Tapping a country while the cap is already reached: the limit line below the count lights up.
  const [limitNudged, setLimitNudged] = useState(false);

  useEffect(() => {
    // Get all countries from location data
    const allCountries = getCountriesList();
    // Filter out user's current country
    const filteredCountries = allCountries.filter(c => c.code !== currentCountryCode);
    setCountries(filteredCountries);
  }, [currentCountryCode]);

  useEffect(() => {
    setSelectedCountries(unlockedCountries || []);
  }, [unlockedCountries, isOpen]);

  useEffect(() => {
    if (!isOpen) setSearchQuery('');
    setLimitNudged(false);
  }, [isOpen]);

  useEffect(() => {
    if (selectedCountries.length < MAX_UNLOCKED) setLimitNudged(false);
  }, [selectedCountries.length]);

  const filteredCountries = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return countries;
    return countries.filter(c => c.name.toLowerCase().includes(q));
  }, [countries, searchQuery]);

  const handleToggleCountry = (countryCode: string) => {
    setSelectedCountries(prev => {
      if (prev.includes(countryCode)) {
        return prev.filter(c => c !== countryCode);
      } else if (prev.length < MAX_UNLOCKED) {
        return [...prev, countryCode];
      }
      return prev;
    });
  };

  const handleSave = async () => {
    setIsSaving(true);
    try {
      const { error } = await supabase
        .from('profiles')
        .update({ unlocked_countries: selectedCountries })
        .eq('id', userId);

      if (error) throw error;

      onSave(selectedCountries);
      toast({
        title: t('profile.countriesUnlocked'),
        description: t('profile.countriesUnlockedDescription'),
      });
      onClose();
    } catch (error) {
      console.error('Error saving unlocked countries:', error);
      toast({
        title: t('common.error'),
        description: t('profile.errorSavingCountries'),
        variant: 'destructive',
      });
    } finally {
      setIsSaving(false);
    }
  };

  const getCountryName = (code: string) => {
    const country = countries.find(c => c.code === code);
    return country?.name || code;
  };

  return (
    <Dialog open={isOpen} onOpenChange={(open) => !open && onClose()}>
      {/* z-[10001]: this dialog also opens from the DripCheck filters sheet, whose own layer is z-[10000] - at
          the default z-50 it opened underneath that sheet, invisible and impossible to tap. */}
      <DialogContent onOpenAutoFocus={(e) => e.preventDefault()} className="z-[10001] sm:max-w-md max-h-[calc(100dvh-2rem-env(safe-area-inset-top,0px)-env(safe-area-inset-bottom,0px))] rounded-3xl border border-white/10 bg-[#100b17] text-white outline-none focus:outline-none focus-visible:outline-none focus-visible:ring-0">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-white">
            <Globe className="w-5 h-5 text-pink-400" />
            {t('profile.unlockCountries')}
          </DialogTitle>
          <DialogDescription className="text-white">
            {t('profile.unlockCountriesDescription', { count: MAX_UNLOCKED, defaultValue: 'Select up to {{count}} extra countries to meet people in.' })}
          </DialogDescription>
        </DialogHeader>

        <div className="py-2">
          {/* Current country indicator */}
          <div className="mb-3 px-3 py-2 bg-pink-500/10 rounded-lg border border-pink-500/20">
            <div className="flex items-center gap-2">
              <Check className="w-3.5 h-3.5 text-pink-400 shrink-0" />
              <span className="text-sm font-medium text-white">{currentCountry}</span>
              <span className="text-xs text-white ml-auto">{t('profile.yourCountry')}</span>
            </div>
          </div>

          {/* Selected countries summary */}
          <div className="mb-3">
            <div className="text-xs text-white mb-1.5">
              {t('profile.selectedCountries')}: {selectedCountries.length}/{MAX_UNLOCKED}
            </div>
            {selectedCountries.length >= MAX_UNLOCKED && (
              <p
                className={`mb-1.5 text-xs transition-colors ${limitNudged ? 'text-pink-300' : 'text-white/60'}`}
                role="status"
                aria-live="polite"
              >
                {isGold
                  ? t('profile.countriesLimitReached', { count: MAX_UNLOCKED, defaultValue: "That's {{count}} countries, the most you can add. Remove one to choose another." })
                  : t('profile.countriesLimitReachedSilver', { count: MAX_UNLOCKED, gold: GOLD_COUNTRIES, defaultValue: "That's {{count}} countries. Gold lets you add {{gold}}." })}
                {!isGold && (
                  <>
                    <br />
                    <button
                      type="button"
                      className="mt-1.5 inline-flex min-h-0 items-center rounded-full border border-yellow-400/40 bg-yellow-400/10 px-3 py-1 text-xs font-semibold text-yellow-300"
                      onClick={() => {
                        onClose();
                        openPremiumUpgrade({ plan: 'gold' });
                      }}
                    >
                      {t('profile.seeGold', 'See Gold')}
                    </button>
                  </>
                )}
              </p>
            )}
            {selectedCountries.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {selectedCountries.map(code => (
                  <div
                    key={code}
                    className="flex items-center gap-1 px-2 py-0.5 bg-neutral-800 text-white rounded-full text-xs"
                  >
                    <span>{getCountryName(code)}</span>
                    <button
                      onClick={() => handleToggleCountry(code)}
                      className="ml-0.5 hover:text-red-400"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Search */}
          <div className="relative mb-2">
            <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-pink-400" />
            <Input tone="dark"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={t('common.search', 'Search countries')}
              className="pl-8"
            />
          </div>

          {/* Country list */}
          <ScrollArea className="h-[220px] border border-pink-500/20 rounded-lg p-2">
            <div className="space-y-1">
              {filteredCountries.length === 0 && (
                <p className="text-sm text-white text-center py-6">
                  {t('common.noResults', 'No countries found')}
                </p>
              )}
              {filteredCountries.map(country => {
                const isSelected = selectedCountries.includes(country.code);
                const isDisabled = !isSelected && selectedCountries.length >= MAX_UNLOCKED;

                return (
                  <div
                    key={country.code}
                    className={`flex items-center space-x-3 px-2 py-1.5 rounded-lg cursor-pointer transition-colors ${
                      isSelected
                        ? 'bg-pink-500/10 border border-pink-500/30'
                        : isDisabled
                          ? 'opacity-50 cursor-not-allowed'
                          : 'hover:bg-neutral-800'
                    }`}
                    onClick={() => (isDisabled ? setLimitNudged(true) : handleToggleCountry(country.code))}
                  >
                    <Checkbox
                      id={country.code}
                      checked={isSelected}
                      disabled={isDisabled}
                      onCheckedChange={() => !isDisabled && handleToggleCountry(country.code)}
                      className="w-5 h-5 !min-h-0 rounded-full border-2 border-pink-500 data-[state=checked]:bg-pink-600 data-[state=checked]:border-pink-600 data-[state=checked]:text-white"
                    />
                    <Label
                      htmlFor={country.code}
                      className={`flex-1 cursor-pointer text-sm text-white ${isDisabled ? 'cursor-not-allowed' : ''}`}
                    >
                      {country.name}
                    </Label>
                  </div>
                );
              })}
            </div>
          </ScrollArea>
        </div>

        <DialogFooter className="flex-row items-center justify-end gap-2 space-x-0">
          <Button variant="line" size="sm" className="text-white"
            onClick={onClose}
            disabled={isSaving}
          >
            {t('common.cancel')}
          </Button>
          <Button variant="primary" size="sm"
            onClick={handleSave}
            disabled={isSaving}
          >
            {isSaving ? t('common.saving') : t('common.save')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

export default UnlockCountriesDialog;

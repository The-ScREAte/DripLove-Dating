import React, { useState, useEffect, useRef } from 'react';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { MapPin, Search, Check, Loader2, CheckCircle2, Lock, LocateFixed, Navigation } from 'lucide-react';
import { useToast } from '@/hooks/use-toast';
import { 
  getCountriesList, 
  getCitiesForCountry, 
  getCityCoordinates, 
  getCountryByCode,
  type CityData 
} from '@/constants/locationData';
import { getEnabledCountries } from '@/utils/enabledCountries';
import { autoDetectCountry, checkIfUserIsOutsideCountry } from '@/utils/countryDetection';
import { searchCitiesForCountry } from '@/utils/citySearch';
import { nearestWorldPlace, normalizePlaceQuery, placeLabel, searchWorldPlaces } from '@/utils/worldPlaces';
import { getCurrentLocation, describeLocationError, CurrentLocationFailure } from '@/utils/currentLocation';
import { canOpenAppSettings, openAppSettings } from '@/utils/openAppSettings';
import { checkLocationGuard, locationGuardMessage, type LocationGuardResult } from '@/utils/locationGuard';
import { useTranslation } from 'react-i18next';
import { formLabel, formRequired, formError, formInput, formSelectTrigger, formSelectContent } from '@/components/forms/formTheme';

interface LocationInputProps {
  country: string;
  city: string;
  zipCode: string;
  countryCode?: string; // Current profile country code for lock check
  onLocationChange: (location: {
    country: string;
    countryCode: string;
    city: string;
    zipCode: string;
    latitude?: number;
    longitude?: number;
    isCustomCity?: boolean;
  }) => void;
  errors?: {
    country?: string;
    city?: string;
    zipCode?: string;
  };
  required?: boolean;
  autoDetect?: boolean; // Enable auto-detection on mount
  isProfileEdit?: boolean; // If true, check if user is outside their country
  isPremium?: boolean; // Show upgrade note for free users
  disabled?: boolean; // Disable all inputs (read-only mode)
  // 'dark' renders for the solid-dark Sign Up / Complete Profile pages; the
  // default 'light' keeps the original look used by the profile editor.
  tone?: 'light' | 'dark';
}

const LocationInput = ({
  country,
  city,
  zipCode,
  countryCode: profileCountryCode,
  onLocationChange,
  errors = {},
  required = false,
  autoDetect = false,
  isProfileEdit = false,
  isPremium = false,
  disabled: disabledProp = false,
  tone = 'light'
}: LocationInputProps) => {
  const isDark = tone === 'dark';
  // A VPN / proxy / Tor connection hides where someone really is: while one is detected the location fields are
  // read-only and a short message explains why. The check fails open (see utils/locationGuard.ts).
  const [guard, setGuard] = useState<LocationGuardResult | null>(null);
  const [guardChecking, setGuardChecking] = useState(false);
  const disabled = disabledProp || guard?.blocked === true;
  useEffect(() => {
    let alive = true;
    void checkLocationGuard().then((r) => { if (alive) setGuard(r); });
    return () => { alive = false; };
  }, []);
  const recheckGuard = async () => {
    setGuardChecking(true);
    const r = await checkLocationGuard(true);
    setGuard(r);
    setGuardChecking(false);
  };
  const ui = isDark
    ? {
        label: `${formLabel} flex items-center gap-2`,
        field: (hasError?: boolean) => `${formInput(hasError)} h-[52px]`,
        trigger: (hasError?: boolean) => `${formSelectTrigger(hasError)} h-[52px]`,
        selectContent: formSelectContent,
        readOnlyBox: 'flex h-[52px] items-center justify-between rounded-xl border border-white/15 bg-white/[0.06] px-3.5 text-[16px] text-white',
        muted: 'text-white/55',
        error: formError,
        // capped by the screen height too, so the list still fits above an open keyboard
        suggestions: 'absolute top-full left-0 right-0 z-50 mt-1.5 max-h-[min(16rem,40vh)] overflow-y-auto overscroll-contain rounded-xl border border-white/10 bg-[#17171D] text-white shadow-xl',
        suggestionItem: 'w-full justify-start text-left h-auto p-2.5 rounded-lg text-white hover:bg-white/10 hover:text-white',
        detecting: 'flex items-center gap-2 rounded-xl border border-white/10 bg-white/[0.04] px-3 py-2.5 text-xs',
        detectingText: 'text-white/75',
        warn: 'text-[13px] text-white/55 mt-1.5',
        prompt: 'absolute top-full left-0 right-0 z-50 mt-1.5 rounded-2xl border border-white/10 bg-[#17171D] p-4 text-white shadow-xl',
        promptMuted: 'text-white/60',
        promptPrimary: 'h-11 w-full rounded-full bg-gradient-to-r from-[#9d0d52] to-[#e0187a] text-[14px] font-semibold text-white hover:opacity-95',
        promptSecondary: 'h-11 w-full rounded-full border border-white/20 bg-transparent text-[14px] font-medium text-white hover:bg-white/[0.06] hover:text-white',
        link: 'text-pink-400 hover:text-pink-300',
        success: 'text-emerald-400',
      }
    : {
        label: 'flex items-center gap-2',
        field: (hasError?: boolean) => `px-2.5 bg-white text-black placeholder:text-black border-black ${hasError ? 'border-red-500' : ''}`,
        trigger: (hasError?: boolean) => `pl-2.5 pr-2.5 bg-white text-black border-black ${hasError ? 'border-red-500' : ''}`,
        selectContent: 'bg-white text-black',
        readOnlyBox: 'flex items-center justify-between py-1.5 px-3 bg-white text-black rounded-lg border border-gray-200',
        muted: 'text-black',
        error: 'text-sm text-red-500',
        suggestions: 'absolute top-full left-0 right-0 z-50 mt-1.5 max-h-64 overflow-y-auto bg-white text-black border border-gray-200 shadow-lg rounded-xl',
        suggestionItem: 'w-full justify-start text-left h-auto p-2.5 rounded-lg hover:bg-pink-50',
        detecting: 'flex items-center gap-2 p-2 bg-blue-50 dark:bg-blue-950/30 rounded-lg border border-blue-200 dark:border-blue-800 text-xs',
        detectingText: 'text-blue-800 dark:text-blue-200',
        warn: 'text-xs text-amber-600 mt-1',
        prompt: 'absolute top-full left-0 right-0 z-50 mt-1.5 rounded-2xl border border-gray-200 bg-white p-4 text-black shadow-lg',
        promptMuted: 'text-gray-600',
        promptPrimary: 'h-11 w-full rounded-full bg-gradient-to-r from-[#9d0d52] to-[#e0187a] text-[14px] font-semibold text-white hover:opacity-95',
        promptSecondary: 'h-11 w-full rounded-full border border-gray-300 bg-white text-[14px] font-medium text-black hover:bg-gray-50',
        link: 'text-pink-600 hover:text-pink-700',
        success: 'text-green-600',
      };

  const [selectedCountryCode, setSelectedCountryCode] = useState<string>('');
  const [cityInput, setCityInput] = useState<string>(city);
  const [showCitySuggestions, setShowCitySuggestions] = useState(false);
  const [isCustomCity, setIsCustomCity] = useState(false);
  const [suggestedCities, setSuggestedCities] = useState<CityData[]>([]);
  // The town the person actually picked from the list (or GPS named). Typing again clears it: a city only counts
  // once it is chosen, so it always exists, sits in the right country and has real coordinates.
  const [pickedCity, setPickedCity] = useState<string | null>(city || null);
  const [isSearchingCities, setIsSearchingCities] = useState(false);
  // The text the current suggestions belong to - results for an older query are never shown.
  const [suggestionsFor, setSuggestionsFor] = useState('');
  // "Search more places" (OpenStreetMap, for the smallest villages) - one request per tap, never per keystroke.
  const [moreSearch, setMoreSearch] = useState<'idle' | 'loading' | 'done'>('idle');
  const [coordinates, setCoordinates] = useState<{lat?: number, lng?: number}>({});
  const [countries, setCountries] = useState<any[]>([]);
  const [loadingCountries, setLoadingCountries] = useState(true);
  const [isDetecting, setIsDetecting] = useState(false);
  const [isCountryLocked, setIsCountryLocked] = useState(false);
  const [isCheckingOutsideCountry, setIsCheckingOutsideCountry] = useState(false);
  const [outsideCountryStatus, setOutsideCountryStatus] = useState<{
    checked: boolean;
    isOutside: boolean;
    currentLocation: string | null;
    currentCountryCode: string | null;
  }>({ checked: false, isOutside: false, currentLocation: null, currentCountryCode: null });
  const [detectionMethod, setDetectionMethod] = useState<'gps' | 'ip' | null>(null);
  const [isChangingCountry, setIsChangingCountry] = useState(false);
  // sign-up: a short, calm line when we couldn't use the country we detected
  const [detectNote, setDetectNote] = useState<string | null>(null);
  const { toast } = useToast();
  const { t } = useTranslation();

  // "Use my current location" - offered as a small pop-up the first time the
  // city field is tapped, and as a link next to the City label after that.
  const [locationPrompt, setLocationPrompt] = useState<'closed' | 'open' | 'locating'>('closed');
  const [locationPromptAnswered, setLocationPromptAnswered] = useState(false);
  const [locationError, setLocationError] = useState<string | null>(null);
  // true only when the last attempt failed because location permission is denied
  // (then iOS users get a one-tap jump to Settings next to the message)
  const [locationDenied, setLocationDenied] = useState(false);
  // Exact device coordinates while the city came from "current location".
  // Those coordinates (not the city centre) are what distances to other
  // people are measured from. Cleared as soon as the user picks or types a
  // different city themselves.
  const gpsCoordsRef = useRef<{ lat: number; lng: number } | null>(null);
  // Set when GPS found the user but couldn't name the city: they type the
  // name themselves and the exact coordinates are kept.
  const gpsNeedsCityNameRef = useRef(false);
  const [isUsingGps, setIsUsingGps] = useState(false);
  const cityFieldRef = useRef<HTMLDivElement>(null);
  const cityInputElRef = useRef<HTMLInputElement>(null);
  // Latest values for async callbacks (blur geocoding) that resolve later.
  const latestRef = useRef({ cityInput: city, hasCoords: false });

  // Load enabled countries on mount
  useEffect(() => {
    const loadCountries = async () => {
      try {
        setLoadingCountries(true);
        const enabledCountries = await getEnabledCountries();
        setCountries(enabledCountries);
      } catch (error) {
        console.error('Error loading countries:', error);
        // Fallback to all countries
        setCountries(getCountriesList());
      } finally {
        setLoadingCountries(false);
      }
    };
    
    loadCountries();
  }, []);

  // Check if user is outside their profile country when editing profile
  // For profile edit mode, country is ALWAYS locked unless user is detected outside their country
  useEffect(() => {
    if (isProfileEdit && profileCountryCode && countries.length > 0 && !outsideCountryStatus.checked) {
      // Lock country immediately for profile edit mode
      setIsCountryLocked(true);
      checkUserLocation();
    }
  }, [isProfileEdit, profileCountryCode, countries]);

  const checkUserLocation = async () => {
    setIsCheckingOutsideCountry(true);
    try {
      const result = await checkIfUserIsOutsideCountry(profileCountryCode || '');
      setOutsideCountryStatus({
        checked: true,
        isOutside: result.isOutside,
        currentLocation: result.currentCountryName,
        currentCountryCode: result.currentCountryCode
      });
      
      // If user is NOT outside their country, lock the country field
      if (!result.isOutside && result.method !== 'failed') {
        setIsCountryLocked(true);
        setDetectionMethod(result.method);
      }
    } catch (error) {
      console.error('Error checking user location:', error);
      // If check fails, lock country for safety
      setOutsideCountryStatus({ checked: true, isOutside: false, currentLocation: null, currentCountryCode: null });
      setIsCountryLocked(true);
    } finally {
      setIsCheckingOutsideCountry(false);
    }
  };

  // Handle auto-change country when user clicks the button (for profile edit)
  const handleAutoChangeCountry = async () => {
    if (!outsideCountryStatus.currentCountryCode || !outsideCountryStatus.currentLocation) return;
    
    setIsChangingCountry(true);
    
    try {
      const newCountryCode = outsideCountryStatus.currentCountryCode;
      const newCountryName = outsideCountryStatus.currentLocation;
      
      // Check if country is in enabled list
      const countryInList = countries.find(c => c.code === newCountryCode);
      if (!countryInList) {
        toast({
          title: "Country not available",
          description: `${newCountryName} is not currently available. Please contact support.`,
          variant: "destructive"
        });
        return;
      }
      
      // Update the country and clear city
      setSelectedCountryCode(newCountryCode);
      setCityInput('');
      setPickedCity(null);
      setIsCustomCity(false);
      setCoordinates({});
      // Never auto-open the city list - it only opens when the user taps the field.
      setShowCitySuggestions(false);
      
      // Update parent
      onLocationChange({
        country: newCountryName,
        countryCode: newCountryCode,
        city: '', // Clear city so user must select new one
        zipCode: '',
        latitude: undefined,
        longitude: undefined,
        isCustomCity: false
      });
      
      // Reset outside status since we've now changed
      setOutsideCountryStatus({
        checked: true,
        isOutside: false,
        currentLocation: newCountryName,
        currentCountryCode: newCountryCode
      });
      setIsCountryLocked(true);
      
      toast({
        title: "Country updated",
        description: `Your country has been changed to ${newCountryName}. Please select your city.`,
      });
    } finally {
      setIsChangingCountry(false);
    }
  };

  // Auto-detect country on mount if enabled (for new users/registration)
  useEffect(() => {
    if (autoDetect && guard && !guard.blocked && !country && countries.length > 0 && !isProfileEdit && !isDetecting) {
      handleAutoDetectSilent();
    }
  }, [autoDetect, countries, isProfileEdit, country, guard]);

  // Silent auto-detect country function (no button needed - runs automatically)
  const handleAutoDetectSilent = async () => {
    setIsDetecting(true);
    
    try {
      const result = await autoDetectCountry();
      
      if (result.method === 'failed') {
        // Couldn't tell where they are: they simply pick their country (the field says so).
        setIsCountryLocked(false);
        setIsDetecting(false);
        return;
      }

      // Check if detected country is in enabled countries
      const detectedCountry = countries.find(c => c.code === result.countryCode);
      
      if (!detectedCountry) {
        // Country not in enabled list - allow manual selection from available countries
        setIsCountryLocked(false);
        setIsDetecting(false);
        setDetectNote(`DripLove isn't in ${result.countryName || 'your country'} yet.`);
        return;
      }

      // Set detected country and lock it permanently (no manual selection allowed)
      setSelectedCountryCode(result.countryCode);
      setIsCountryLocked(true);
      setDetectionMethod(result.method);
      // Keep the detected coordinates: typing a ZIP afterwards re-emits the location from this state, and without it
      // the profile was saved with no coordinates (-> country-capital fallback, e.g. Washington DC for any US user).
      if (typeof result.latitude === 'number' && typeof result.longitude === 'number') {
        setCoordinates({ lat: result.latitude, lng: result.longitude });
      }

      // If city was detected, auto-populate it (user can change it later)
      if (result.city) {
        setCityInput(result.city);
        setIsCustomCity(false);
        setShowCitySuggestions(false);
        
        onLocationChange({
          country: result.countryName,
          countryCode: result.countryCode,
          city: result.city,
          zipCode,
          latitude: result.latitude,
          longitude: result.longitude,
          isCustomCity: false
        });
      } else {
        // No city detected - leave the list closed; it opens when the user taps the field.
        setShowCitySuggestions(false);
        
        onLocationChange({
          country: result.countryName,
          countryCode: result.countryCode,
          city: '',
          zipCode,
          latitude: result.latitude,
          longitude: result.longitude,
          isCustomCity: false
        });
      }
    } catch (error) {
      console.error('Auto-detection error:', error);
      // Detection failed - they pick their country themselves (the field says so)
      setIsCountryLocked(false);
    } finally {
      setIsDetecting(false);
    }
  };

  // Initialize selected country
  useEffect(() => {
    if (country) {
      const foundCountry = countries.find(c => c.name === country);
      if (foundCountry) {
        setSelectedCountryCode(foundCountry.code);
      }
    }
  }, [country, countries]);

  // Suggestions: every town, city and village in the chosen country (world places search). While the field is
  // empty, the country's best-known cities. Offline / service down: the built-in list, then OpenStreetMap.
  useEffect(() => {
    let isDisposed = false;
    const abortController = new AbortController();
    const q = cityInput.trim();
    setMoreSearch('idle');

    if (!selectedCountryCode) {
      setSuggestedCities([]);
      return undefined;
    }
    if (!q || (pickedCity && q === pickedCity)) {
      setSuggestedCities(getCitiesForCountry(selectedCountryCode));
      setSuggestionsFor('');
      setIsSearchingCities(false);
      return undefined;
    }

    setIsSearchingCities(true);
    const timer = window.setTimeout(async () => {
      const found = await searchWorldPlaces(selectedCountryCode, q, { limit: 15, signal: abortController.signal });
      if (isDisposed) return;
      if (found) {
        setSuggestedCities(found);
        setSuggestionsFor(q);
        setIsSearchingCities(false);
        return;
      }
      // World places unreachable: built-in list, then OpenStreetMap (still limited to this country).
      const nq = normalizePlaceQuery(q);
      const local = getCitiesForCountry(selectedCountryCode).filter((c) => normalizePlaceQuery(c.name).includes(nq));
      if (local.length > 0 || q.length < 2) {
        setSuggestedCities(local.slice(0, 15));
      } else {
        try {
          const remote = await searchCitiesForCountry(selectedCountryCode, q, { limit: 10, signal: abortController.signal });
          if (!isDisposed) setSuggestedCities(remote);
        } catch {
          if (!isDisposed) setSuggestedCities([]);
        }
      }
      if (!isDisposed) setSuggestionsFor(q);
      if (!isDisposed) setIsSearchingCities(false);
    }, 200);

    return () => {
      isDisposed = true;
      abortController.abort();
      window.clearTimeout(timer);
    };
  }, [selectedCountryCode, cityInput, pickedCity]);

  const handleSearchMorePlaces = async () => {
    const q = cityInput.trim();
    if (!selectedCountryCode || q.length < 2 || moreSearch === 'loading') return;
    setMoreSearch('loading');
    try {
      const remote = await searchCitiesForCountry(selectedCountryCode, q, { limit: 10 });
      const seen = new Set(suggestedCities.map((c) => `${normalizePlaceQuery(c.name)}|${normalizePlaceQuery(c.state || '')}`));
      const extra = remote.filter((c) => !seen.has(`${normalizePlaceQuery(c.name)}|${normalizePlaceQuery(c.state || '')}`));
      setSuggestedCities((prev) => [...prev, ...extra]);
    } catch {
      // offline - nothing more to add
    } finally {
      setMoreSearch('done');
    }
  };

  const handleCountryChange = (countryCode: string) => {
    const selectedCountry = countries.find(c => c.code === countryCode);
    if (selectedCountry) {
      setSelectedCountryCode(countryCode);
      setCityInput('');
      setPickedCity(null);
      setIsCustomCity(false);
      setCoordinates({});
      setShowCitySuggestions(false); // Stay closed until the user taps the city field
      
      // Lock country immediately after manual selection (can't be changed - the hint under the field said so)
      if (!isProfileEdit) {
        setIsCountryLocked(true);
        setDetectNote(null);
      }
      
      onLocationChange({
        country: selectedCountry.name,
        countryCode: countryCode,
        city: '',
        zipCode,
        latitude: undefined,
        longitude: undefined,
        isCustomCity: false
      });
    }
  };

  const handleCitySelect = (selectedCity: CityData) => {
    gpsCoordsRef.current = null;
    gpsNeedsCityNameRef.current = false;
    setIsUsingGps(false);
    setLocationError(null);
    setCityInput(selectedCity.name);
    setPickedCity(selectedCity.name);
    setShowCitySuggestions(false);
    setIsCustomCity(false);
    setCoordinates({ lat: selectedCity.latitude, lng: selectedCity.longitude });

    // If no country was selected, try to infer it from the city's state field
    let inferredCountry = selectedCountryCode;
    let inferredCountryName = '';
    
    if (!selectedCountryCode && selectedCity.state) {
      // Extract country name from state field (format: "State, Country" when searching all countries)
      const parts = selectedCity.state.split(', ');
      if (parts.length > 1) {
        const countryName = parts[parts.length - 1];
        const country = countries.find(c => c.name === countryName);
        if (country) {
          inferredCountry = country.code;
          inferredCountryName = country.name;
          setSelectedCountryCode(country.code);
        }
      }
    }

    const selectedCountry = countries.find(c => c.code === inferredCountry || c.code === selectedCountryCode);
    onLocationChange({
      country: selectedCountry?.name || inferredCountryName || '',
      countryCode: inferredCountry || selectedCountryCode,
      city: selectedCity.name,
      zipCode,
      latitude: selectedCity.latitude,
      longitude: selectedCity.longitude,
      isCustomCity: false
    });
  };

  const handleCityInputChange = (value: string) => {
    // Typing means the user is choosing their own city - drop the GPS fix and
    // the pop-up. (Unless GPS located them but couldn't name the place: then
    // they're just naming it, and the exact coordinates stay.)
    const keepGps = gpsNeedsCityNameRef.current ? gpsCoordsRef.current : null;
    if (!keepGps) {
      gpsCoordsRef.current = null;
      setIsUsingGps(false);
    }
    setLocationError(null);
    if (locationPrompt === 'open') {
      setLocationPrompt('closed');
      setLocationPromptAnswered(true);
    }
    setCityInput(value);
    setShowCitySuggestions(selectedCountryCode !== '');
    // Typing means no town is chosen yet (unless GPS found them and they're only naming the place).
    setPickedCity(keepGps && value.trim() ? value : null);
    const selectedCountry = countries.find(c => c.code === selectedCountryCode);
    setCoordinates(keepGps ? { lat: keepGps.lat, lng: keepGps.lng } : {});
    setIsCustomCity(!keepGps);

    onLocationChange({
      country: selectedCountry?.name || '',
      countryCode: selectedCountryCode,
      city: value,
      zipCode,
      latitude: keepGps ? keepGps.lat : undefined,
      longitude: keepGps ? keepGps.lng : undefined,
      isCustomCity: !keepGps
    });
  };

  const handleZipCodeChange = (value: string) => {
    const selectedCountry = countries.find(c => c.code === selectedCountryCode);
    onLocationChange({
      country: selectedCountry?.name || '',
      countryCode: selectedCountryCode,
      city: cityInput,
      zipCode: value,
      latitude: coordinates.lat,
      longitude: coordinates.lng,
      isCustomCity
    });
  };

  const handleUseCurrentLocation = async () => {
    if (disabled) return;
    setLocationPromptAnswered(true);
    setShowCitySuggestions(false);
    setLocationError(null);
    setLocationDenied(false);
    setLocationPrompt('locating');
    try {
      const here = await getCurrentLocation();
      const detectedCode = here.countryCode || '';
      const detectedCountry = detectedCode ? countries.find(c => c.code === detectedCode) : undefined;
      let countryCode = selectedCountryCode;
      let countryName = countries.find(c => c.code === selectedCountryCode)?.name || country || '';

      if (detectedCode && detectedCode !== selectedCountryCode) {
        if (!detectedCountry) {
          setLocationError(`DripLove isn't available in ${here.countryName || 'your current country'} yet. Please choose your city below.`);
          setLocationPrompt('open');
          return;
        }
        // GPS is the most trustworthy signal we have: it corrects a wrong
        // country (an IP-based guess at sign-up, someone on a VPN, or a
        // profile whose owner has since moved). The country stays locked
        // afterwards - only a real device location can change it this way.
        countryCode = detectedCountry.code;
        countryName = detectedCountry.name;
        setSelectedCountryCode(countryCode);
        setIsCountryLocked(true);
        setDetectionMethod('gps');
        if (isProfileEdit) {
          // Same end state as the "You're in X - Change" button above.
          setOutsideCountryStatus({ checked: true, isOutside: false, currentLocation: countryName, currentCountryCode: countryCode });
          toast({ title: 'Country updated', description: `Your country is now ${countryName}, based on your current location.` });
        }
      } else if (!countryCode && detectedCountry) {
        countryCode = detectedCountry.code;
        countryName = detectedCountry.name;
        setSelectedCountryCode(countryCode);
        setIsCountryLocked(true);
        setDetectionMethod('gps');
      }

      // Name the place: the reverse-geocoded name, or else the nearest town in that country from world places.
      let cityName = here.city || '';
      if (!cityName && countryCode) {
        const nearest = await nearestWorldPlace(here.latitude, here.longitude, countryCode);
        if (nearest) cityName = nearest.name;
      }
      gpsCoordsRef.current = { lat: here.latitude, lng: here.longitude };
      gpsNeedsCityNameRef.current = !cityName;
      setIsUsingGps(true);
      setCoordinates({ lat: here.latitude, lng: here.longitude });
      setIsCustomCity(false);
      setCityInput(cityName);
      setPickedCity(cityName || null);
      onLocationChange({
        country: countryName,
        countryCode,
        city: cityName,
        zipCode,
        latitude: here.latitude,
        longitude: here.longitude,
        isCustomCity: false
      });
      setLocationPrompt('closed');
      if (!cityName) {
        // Exact coordinates are saved; we just couldn't name the place.
        setLocationError("We found your location but couldn't name the city - please type it in.");
        cityInputElRef.current?.focus();
      }
    } catch (error) {
      const reason = error instanceof CurrentLocationFailure ? error.reason : 'unavailable';
      setLocationError(describeLocationError(reason));
      setLocationDenied(reason === 'denied');
      setLocationPrompt('open');
    }
  };

  const handleChooseCityMyself = () => {
    setLocationPrompt('closed');
    setLocationPromptAnswered(true);
    setLocationError(null);
    cityInputElRef.current?.focus();
    setShowCitySuggestions(selectedCountryCode !== '');
  };

  const handleCityFocus = () => {
    if (disabled) return;
    if (!locationPromptAnswered && !isUsingGps && locationPrompt === 'closed') {
      setLocationPrompt('open');
      setShowCitySuggestions(false);
      return;
    }
    if (locationPrompt === 'closed') {
      setShowCitySuggestions(cityInput.length >= 2 || selectedCountryCode !== '');
    }
  };

  // Leaving the field with a name typed but not picked: if it matches exactly one listed town, pick that one
  // (saves a tap); otherwise the field asks them to choose from the list.
  const handleCityBlur = async () => {
    const typed = cityInput.trim();
    if (disabled || gpsCoordsRef.current || typed.length < 2 || !selectedCountryCode || pickedCity) return;
    const nq = normalizePlaceQuery(typed);
    const found = (await searchWorldPlaces(selectedCountryCode, typed, { limit: 15 })) ?? suggestedCities;
    const exact = found.filter((c) => normalizePlaceQuery(c.name) === nq || normalizePlaceQuery(placeLabel(c)) === nq);
    // Ignore if the user has since picked/typed something else.
    if (latestRef.current.cityInput.trim() !== typed || latestRef.current.hasCoords || gpsCoordsRef.current) return;
    if (exact.length === 1 || (exact.length > 1 && exact.every((c) => c.state === exact[0].state))) {
      handleCitySelect(exact[0]);
    }
  };

  // Close the pop-up when tapping anywhere outside the city field.
  useEffect(() => {
    if (locationPrompt !== 'open') return;
    const onPointerDown = (e: PointerEvent) => {
      if (cityFieldRef.current && !cityFieldRef.current.contains(e.target as Node)) {
        setLocationPrompt('closed');
        setLocationPromptAnswered(true);
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [locationPrompt]);

  latestRef.current = { cityInput, hasCoords: coordinates.lat != null && coordinates.lng != null };

  const typedQuery = cityInput.trim();
  const showingPopular = !typedQuery || (!!pickedCity && typedQuery === pickedCity);
  const filteredCities = showingPopular
    ? suggestedCities.slice(0, 10)
    : suggestionsFor === typedQuery
      ? suggestedCities.slice(0, 25)
      : [];
  const awaitingResults = !showingPopular && suggestionsFor !== typedQuery;
  const cityNeedsPick = !!selectedCountryCode && !!cityInput.trim() && !pickedCity && !isUsingGps;

  const selectedCountryData = getCountryByCode(selectedCountryCode);

  return (
    <div className="space-y-4">
      {guard?.blocked && (
        <div role="alert" className="rounded-xl border border-amber-400/40 bg-amber-500/10 p-3 text-sm text-amber-100">
          <p className="font-medium">{t('location.vpnTitle', 'VPN or proxy detected')}</p>
          <p className="mt-1 text-amber-100/90">{t('location.vpnBody', locationGuardMessage(guard.reason))}</p>
          <Button type="button" size="sm" variant="outline" className="mt-2" onClick={recheckGuard} disabled={guardChecking}>
            {guardChecking ? t('location.checking', 'Checking…') : t('location.tryAgain', 'Try again')}
          </Button>
        </div>
      )}
      {/* Upgrade note for free users */}
      {/* Checking location indicator for profile edit */}
      {/* Message when country is unlocked (user is outside their profile country) */}
      {isProfileEdit && outsideCountryStatus.isOutside && outsideCountryStatus.checked && !isCheckingOutsideCountry && (
        <div className="flex items-center justify-between gap-3 p-2 bg-green-50 dark:bg-green-950/30 rounded-lg border border-green-200 dark:border-green-800 text-xs">
          <span className="flex items-center gap-1.5 text-sm font-medium text-green-800 dark:text-green-200">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            You're in {outsideCountryStatus.currentLocation || 'a different country'}
          </span>
          {/* Only show Change button when in edit mode (not disabled) */}
          {!disabled && (
            <Button
              type="button"
              size="sm"
              onClick={handleAutoChangeCountry}
              disabled={isChangingCountry}
              className="h-7 min-h-0 text-xs px-1.5 py-0 bg-green-600 hover:bg-green-700 text-white shrink-0"
            >
              {isChangingCountry ? <Loader2 className="w-4 h-4 animate-spin" /> : 'Change'}
            </Button>
          )}
        </div>
      )}

      {/* Detecting location indicator for new users */}
      {!isProfileEdit && isDetecting && (
        <div className={ui.detecting}>
          <Loader2 className={`w-4 h-4 animate-spin ${isDark ? 'text-pink-400' : 'text-blue-600'}`} />
          <span className={ui.detectingText}>Finding your location…</span>
        </div>
      )}

      {/* Country Display/Selection */}
      <div className="space-y-2">
        <Label className={ui.label}>
          <MapPin className="w-4 h-4" />
          Country
          {isProfileEdit && (
            <span className={`flex items-center gap-1 text-xs ${isDark ? "text-white/45" : "text-black"}`} aria-label="Location locked">
              <Lock className="w-3 h-3" />
              <span className="text-[10px]">Auto-detect only</span>
            </span>
          )}
        </Label>
        
        {/* Show read-only display when country is locked */}
        {isCountryLocked && selectedCountryCode ? (
          <>
            <div className={ui.readOnlyBox}>
              <div className="flex items-center gap-2">
                <span className="font-medium">{country || 'Detecting...'}</span>
                {!isDark && selectedCountryData?.continent === 'Africa' && (
                  <span className="text-xs text-green-600">Africa</span>
                )}
              </div>
              <Lock className={`w-4 h-4 ${isDark ? 'text-white/45' : 'text-muted-foreground'}`} aria-hidden="true" />
            </div>
            {isDark && !isProfileEdit && detectionMethod && (
              <p className={ui.warn}>Based on where you are now.</p>
            )}
          </>
        ) : !isCountryLocked && !isDetecting ? (
          /* Show manual selection dropdown when detection failed or not locked yet */
          <div className="relative">
            <Select 
              value={selectedCountryCode} 
              onValueChange={handleCountryChange} 
              disabled={loadingCountries || disabled}
            >
              <SelectTrigger
                className={ui.trigger(!!errors.country)}
              >
                <SelectValue placeholder={loadingCountries ? "Loading…" : isDark ? "Choose your country" : "Select your country (cannot be changed later)"} />
              </SelectTrigger>
              <SelectContent className={ui.selectContent}>
                {countries.map((countryItem) => (
                  <SelectItem key={countryItem.code} value={countryItem.code}>
                    <div className="flex items-center justify-between w-full">
                      <span>{countryItem.name}</span>
                      {!isDark && countryItem.continent === 'Africa' && (
                        <span className="text-xs ml-2 text-green-600">Africa</span>
                      )}
                    </div>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {!selectedCountryCode && (
              <p className={ui.warn}>
                {detectNote ? `${detectNote} ` : ''}Choose the country you live in. You can't change it later.
              </p>
            )}
          </div>
        ) : (
          /* Show loading state when detecting */
          <div className={ui.readOnlyBox}>
            <div className="flex items-center gap-2">
              <span className="font-medium">
                Finding your location…
              </span>
            </div>
            <Loader2 className={`w-4 h-4 animate-spin ${isDark ? 'text-white/45' : 'text-muted-foreground'}`} />
          </div>
        )}
        
        {errors.country && (
          <p role="alert" className={ui.error}>{errors.country}</p>
        )}
      </div>

      {/* City + ZIP/Postal layout - both wait for a country to be chosen first, same
          reasoning the city suggestions logic above already uses ("User MUST select a
          country first before seeing cities"): without a country, city.name lookups/
          suggestions/coordinates have nothing to match against, so the field just sat
          there typable but functionally directionless until a country appeared. */}
      {selectedCountryCode && (
      <div className={`grid grid-cols-1 ${isDark ? 'sm:grid-cols-2 gap-4' : 'min-[390px]:grid-cols-2 gap-3 sm:gap-4'}`}>
      {/* City Selection */}
      <div className="space-y-2">
        <div className="flex h-5 items-center justify-between gap-2">
          <Label className={`${ui.label} h-5`}>
            <Search className="w-4 h-4" />
            Town or city {required && <span className={isDark ? formRequired : 'text-red-500'}>*</span>}
          </Label>
          {!disabled && locationPromptAnswered && locationPrompt === 'closed' && (
            <button
              type="button"
              onClick={handleUseCurrentLocation}
              className={`-my-3 -mr-2 flex min-h-[44px] items-center gap-1 px-2 text-[13px] font-medium ${ui.link}`}
            >
              <LocateFixed className="h-3.5 w-3.5" aria-hidden="true" />
              Use current location
            </button>
          )}
        </div>
        
        <div className="relative" ref={cityFieldRef}>
          <Input
            ref={cityInputElRef}
            value={cityInput}
            onChange={(e) => !disabled && handleCityInputChange(e.target.value)}
            onFocus={handleCityFocus}
            onBlur={(e) => {
              const next = e.relatedTarget as Node | null;
              if (!next || !cityFieldRef.current?.contains(next)) setShowCitySuggestions(false);
              void handleCityBlur();
            }}
            placeholder={selectedCountryData?.name ? `Search towns in ${selectedCountryData.name}` : 'Search your town'}
            autoComplete="off"
            role="combobox"
            aria-expanded={locationPrompt === 'closed' && showCitySuggestions}
            aria-autocomplete="list"
            className={ui.field(!!errors.city)}
            disabled={disabled}
          />

            {/* "Use my current location?" pop-up */}
            {locationPrompt !== 'closed' && (
              <div className={`${ui.prompt} dl-fade-in`} role="dialog" aria-label="Set your location">
                {locationPrompt === 'locating' ? (
                  <div className="flex items-center gap-3 py-2">
                    <Loader2 className="h-5 w-5 animate-spin text-pink-500" />
                    <div>
                      <p className="text-sm font-semibold">Finding your location…</p>
                      <p className={`text-xs ${ui.promptMuted}`}>If your phone asks, tap Allow.</p>
                    </div>
                  </div>
                ) : (
                  <>
                    <div className="mb-3 flex items-start gap-3">
                      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-pink-500/15">
                        <Navigation className="h-4 w-4 text-pink-500" />
                      </span>
                      <div>
                        <p className="text-sm font-semibold">Use your current location?</p>
                        <p className={`mt-0.5 text-xs leading-relaxed ${ui.promptMuted}`}>
                          We'll fill in your city and show accurate distances to people near you.
                        </p>
                      </div>
                    </div>
                    {locationError && (
                      <div className="mb-3">
                        <p className={`text-xs leading-relaxed ${isDark ? 'text-amber-300' : 'text-amber-700'}`}>{locationError}</p>
                        {locationDenied && canOpenAppSettings() && (
                          <button
                            type="button"
                            onClick={() => void openAppSettings()}
                            className={`mt-1 min-h-[44px] text-xs font-semibold underline underline-offset-2 ${isDark ? 'text-pink-300' : 'text-pink-700'}`}
                          >
                            {t('permissions.openSettings')}
                          </button>
                        )}
                      </div>
                    )}
                    <div className="space-y-2">
                      <Button type="button" onClick={handleUseCurrentLocation} className={ui.promptPrimary}>
                        <LocateFixed className="h-4 w-4" />
                        Use my current location
                      </Button>
                      <Button type="button" variant="outline" onClick={handleChooseCityMyself} className={ui.promptSecondary}>
                        I'll choose my city
                      </Button>
                    </div>
                  </>
                )}
              </div>
            )}

            {/* Town suggestions: pick one (every town, city and village in the country) */}
            {locationPrompt === 'closed' && showCitySuggestions && !!selectedCountryCode && (filteredCities.length > 0 || cityInput.trim().length > 0) && (
              <Card className={ui.suggestions}>
                <CardContent className="p-1.5" role="listbox" aria-label={`Towns in ${selectedCountryData?.name || 'your country'}`}>
                  <div className={`flex items-center justify-between px-2 pb-1.5 pt-1 text-[11px] font-semibold uppercase tracking-wide ${ui.muted}`}>
                    <span>{showingPopular ? `Popular in ${selectedCountryData?.name || "your country"}` : `In ${selectedCountryData?.name || "your country"}`}</span>
                    {(isSearchingCities || awaitingResults) && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-label="Searching" />}
                  </div>
                  {filteredCities.map((c, index) => (
                    <button
                      key={`${c.name}|${c.state || ''}|${index}`}
                      type="button"
                      role="option"
                      aria-selected={pickedCity === c.name}
                      // pointerdown, not click: picking must win over the input's blur
                      onPointerDown={(e) => { e.preventDefault(); handleCitySelect(c); }}
                      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); handleCitySelect(c); } }}
                      className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors ${isDark ? 'hover:bg-white/10 focus-visible:bg-white/10' : 'hover:bg-pink-50 focus-visible:bg-pink-50'} focus-visible:outline-none`}
                    >
                      <MapPin className={`h-4 w-4 shrink-0 ${isDark ? 'text-pink-300/80' : 'text-pink-500'}`} aria-hidden="true" />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[15px] font-medium">{c.name}</span>
                        {(c.state || selectedCountryData?.name) && (
                          <span className={`block truncate text-xs ${ui.muted}`}>
                            {[c.state, selectedCountryData?.name].filter(Boolean).join(', ')}
                          </span>
                        )}
                      </span>
                    </button>
                  ))}
                  {awaitingResults && (
                    <p className={`px-2.5 py-2 text-sm ${ui.muted}`}>Searching…</p>
                  )}
                  {cityInput.trim().length >= 2 && !awaitingResults && !isSearchingCities && filteredCities.length === 0 && (
                    <p className={`px-2.5 py-2 text-sm ${ui.muted}`}>No towns found for "{cityInput.trim()}".</p>
                  )}
                  {cityInput.trim().length >= 2 && !awaitingResults && !isSearchingCities && moreSearch !== 'done' && (
                    <button
                      type="button"
                      onPointerDown={(e) => { e.preventDefault(); void handleSearchMorePlaces(); }}
                      className={`mt-1 flex w-full items-center gap-2 border-t px-2.5 pb-1.5 pt-2.5 text-left text-[13px] font-semibold ${isDark ? 'border-white/10 text-pink-300' : 'border-gray-100 text-pink-600'}`}
                    >
                      {moreSearch === 'loading' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />}
                      Can't find your town? Search more places
                    </button>
                  )}
                  {/* GeoNames data is CC BY 4.0: credit required */}
                  <p className={`px-2.5 pb-0.5 pt-1.5 text-right text-[10px] ${ui.muted}`}>Places: GeoNames</p>
                </CardContent>
              </Card>
            )}
          </div>

          {errors.city && (
            <p role="alert" className={ui.error}>{errors.city}</p>
          )}
        </div>

      {/* ZIP/Postal Code */}
      {selectedCountryCode && (
        <div className="space-y-2">
          <Label className={isDark ? `${formLabel} flex h-5 items-center` : 'flex h-5 items-center'}>
            {selectedCountryData?.code === 'US' ? 'ZIP code' :
             selectedCountryData?.code === 'GB' ? 'Postcode' :
             'Postal code'}
            {selectedCountryData?.continent === 'Africa' && (
              <span className={`text-xs ml-1 ${ui.muted}`}>(optional)</span>
            )}
          </Label>
          <Input
            value={zipCode}
            onChange={(e) => !disabled && handleZipCodeChange(e.target.value)}
            placeholder={
              selectedCountryData?.code === 'US' ? '12345' :
              selectedCountryData?.code === 'GB' ? 'SW1A 1AA' :
              selectedCountryData?.code === 'NG' ? '101001' :
              selectedCountryData?.code === 'GH' ? 'GA-123-4567' :
              selectedCountryData?.code === 'DE' ? '10115' :
              selectedCountryData?.code === 'FR' ? '75001' :
              selectedCountryData?.code === 'ES' ? '28001' :
              selectedCountryData?.code === 'IT' ? '00118' :
              selectedCountryData?.code === 'NL' ? '1012' :
              'Enter postal code'
            }
            autoComplete="postal-code"
            className={ui.field(!!errors.zipCode)}
            disabled={disabled}
          />
          {errors.zipCode && (
            <p role="alert" className={ui.error}>{errors.zipCode}</p>
          )}
        </div>
      )}
      </div>
      )}

      {/* City status shown below the row to keep City/ZIP aligned */}
      {locationPrompt === 'closed' && locationError && (
        <div className="mt-1">
          <p className={`text-xs ${isDark ? 'text-amber-300' : 'text-amber-700'}`}>{locationError}</p>
          {locationDenied && canOpenAppSettings() && (
            <button
              type="button"
              onClick={() => void openAppSettings()}
              className={`min-h-[44px] text-xs font-semibold underline underline-offset-2 ${isDark ? 'text-pink-300' : 'text-pink-700'}`}
            >
              {t('permissions.openSettings')}
            </button>
          )}
        </div>
      )}
      {selectedCountryCode && cityInput && (
        <div className="mt-1 flex items-center gap-2 text-xs">
          {isUsingGps ? (
            <span className={`flex items-center gap-1 ${ui.success}`}>
              <LocateFixed className="w-3 h-3" />
              Using your current location
            </span>
          ) : coordinates.lat && coordinates.lng ? (
            <span className={`flex items-center gap-1 ${isDark ? 'text-emerald-400' : 'text-green-600'}`}>
              <Check className="w-3 h-3" />
              Exact location found
            </span>
          ) : cityNeedsPick && !errors.city ? (
            <span className={`flex items-center gap-1 ${isDark ? 'text-amber-300/90' : 'text-orange-600'}`}>
              <MapPin className="w-3 h-3" />
              Choose your town from the list
            </span>
          ) : null}
        </div>
      )}
    </div>
  );
};

export default LocationInput;

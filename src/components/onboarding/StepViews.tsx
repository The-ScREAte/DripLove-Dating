import React, { Suspense, lazy, useRef, useState } from 'react';
import { MapPin as MapPinIcon, AlertTriangle, CheckCircle, ChevronDown, Heart, Link as LinkIcon, Music2, Clock, Eye, EyeOff, Gift, Lock, Mail, Pencil, Plus, ShieldCheck, User, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Capacitor } from '@capacitor/core';
import { Button } from '@/components/ui/button';
import { IconButton } from '@/components/ui/icon-button';
import { Textarea } from '@/components/ui/textarea';
import { Switch } from '@/components/ui/switch';
import { COMPACT_SWITCH } from '@/components/profile/FeelSettings';
import { bindNotificationPrefsUser, chooseDiscreetDuringSignup, isDiscreetChosenDuringSignup, isDiscreetEnabled } from '@/services/notificationPrefs';
import { Chip } from '@/components/ui/chip';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import FaceVerification from '@/components/FaceVerification';
import LocationInput from '@/components/forms/LocationInput';
import AdinkraSymbolSelector from '@/components/forms/AdinkraSymbolSelector';
import PromoCodeInput from '@/components/forms/PromoCodeInput';
import InviteCodeField from '@/components/invite/InviteCodeField';
import { formError, formInput, formSelectContent, formSelectTrigger } from '@/components/forms/formTheme';
import { occupationOptions, industryOptions } from '@/constants/professionOptions';
import { getPhotoAcceptAttribute } from '@/utils/imageNormalizer';
import { composeDob, digitsOnly, splitDob, type DobParts } from './dob';
import { ChipGroup, ChoiceGroup, Field, MultiChips, PasswordMeter } from './OnboardingChrome';
import { DriftingHearts, FaceDemo } from './Illustrations';
import { PREDEFINED_INTERESTS } from '@/components/InterestsEditor';
import { LANGUAGE_OPTIONS } from '@/constants/languages';
import { COMMUNICATION_STYLE_OPTIONS, FAMILY_PLANS_OPTIONS, LOVE_STYLE_OPTIONS, PETS_OPTIONS, SOCIAL_MEDIA_OPTIONS, localizeOptions } from '@/constants/profileTraits';
import PromptEditor from '@/components/prompts/PromptEditor';
import { DIET_OPTIONS, FAITH_OPTIONS, MAX_HOMETOWN, MAX_PRONOUNS, PRONOUN_OPTIONS, optionLabel as aboutOptionLabel, sanitizeHometown } from '@/constants/aboutMe';
import { formatHeightLabel } from '@/utils/profileFormat';
import { useBackClose } from '@/utils/backStack';
import { sanitizeBio } from '@/utils/inputSanitization';
import PhotoTipsSheet from './PhotoTipsSheet';
import { markPhotoGuideSeen, shouldOfferGuideFirst } from './photoGuide';
import { BubbleCluster, SelectedPill } from './Bubbles';
import {
  GENRE_OPTIONS,
  MAX_ARTIST_LENGTH,
  MAX_GENRES,
  MAX_VALUES,
  SUGGESTED_MIN_GENRES,
  SUGGESTED_MIN_INTERESTS,
  SUGGESTED_MIN_VALUES,
  VALUE_OPTIONS,
  vibeLabel,
} from '@/constants/vibe';
import { MAX_INTERESTS_PICKED, MAX_LANGUAGES_PICKED } from './steps';
import type { ImageUpload, OnboardingFormData, OnboardingMode, StepErrors } from './types';
import type { useOnboardingFace } from './useOnboardingFace';
import type { useOnboardingPhotos } from './useOnboardingPhotos';

const PhotoCropModal = lazy(() => import('@/components/profile/PhotoCropModal'));

export interface LocationValue {
  country: string;
  countryCode: string;
  city: string;
  zipCode: string;
  latitude?: number;
  longitude?: number;
  isCustomCity?: boolean;
}

export interface StepViewProps {
  mode: OnboardingMode;
  formData: OnboardingFormData;
  errors: StepErrors;
  onInput: (e: React.ChangeEvent<HTMLInputElement>) => void;
  setField: (field: string, value: string) => void;
  setFormData: React.Dispatch<React.SetStateAction<OnboardingFormData>>;
  onLocationChange: (location: LocationValue) => void;
  face: ReturnType<typeof useOnboardingFace>;
  photos: ReturnType<typeof useOnboardingPhotos>;
  maxPhotos: number;
  photoCount: number;
  promoEnabled: boolean;
  userId: string | null;
  /** sign-up: this email already has an account (and how it signs in) */
  emailTaken?: 'email' | 'google' | 'apple' | null;
  checkingEmail?: boolean;
  resetState?: 'idle' | 'sending' | 'sent' | 'error';
  onSignIn?: () => void;
  onReset?: () => void;
}

/**
 * Labels in sentence case. English gets the new, warmer wording; every other
 * language keeps its existing translation (those keys are already translated).
 */
const useLabel = () => {
  const { t, i18n } = useTranslation();
  const english = (i18n.resolvedLanguage || i18n.language || 'en').toLowerCase().startsWith('en');
  return (key: string, en: string) => (english ? en : t(key));
};

/* ------------------------------ account ------------------------------ */
export const AccountView = ({ formData, errors, onInput, emailTaken, resetState, onSignIn, onReset }: StepViewProps) => {
  const { t } = useTranslation();
  const label = useLabel();
  const [show, setShow] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const toggle = (shown: boolean, set: (v: boolean) => void) => (
    <IconButton
      onClick={() => set(!shown)}
      aria-label={shown ? t('onboarding.hidePassword') : t('onboarding.showPassword')}
    >
      {shown ? <EyeOff /> : <Eye />}
    </IconButton>
  );
  return (
    <div className="space-y-5">
      <Field
        id="email"
        name="email"
        type="email"
        inputMode="email"
        autoComplete="email"
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        label={t('auth.email')}
        icon={<Mail />}
        placeholder="name@example.com"
        value={formData.email}
        onChange={onInput}
        error={emailTaken ? ' ' : errors.email}
        required
      />
      {emailTaken && (
        <div className="ob-card" role="alert" style={{ marginTop: -8 }}>
          <p className="text-[14px] font-medium text-white">
            {emailTaken === 'google'
              ? t('onboarding.account.usesGoogle', 'This email already uses Google sign-in.')
              : emailTaken === 'apple'
                ? t('onboarding.account.usesApple', 'This email already uses Apple sign-in.')
                : t('onboarding.account.exists', 'This email already has an account.')}
          </p>
          {resetState === 'sent' ? (
            <p className="mt-2 text-[13px] text-green-300">{t('onboarding.account.resetSent', 'Reset link sent. Check your email.')}</p>
          ) : (
            <>
              <div className="mt-3 flex gap-2">
                <Button type="button" variant="primary" size="md" className="flex-1" onClick={onSignIn}>
                  {t('auth.signIn')}
                </Button>
                {emailTaken === 'email' && (
                  <Button type="button" variant="line" size="md" className="flex-1 text-white" loading={resetState === 'sending'} onClick={onReset}>
                    {t('onboarding.account.reset', 'Reset password')}
                  </Button>
                )}
              </div>
              {resetState === 'error' && (
                <p className="mt-2 text-[13px] text-red-300">{t('onboarding.account.resetError', "Couldn't send the link. Try again in a minute.")}</p>
              )}
            </>
          )}
        </div>
      )}
      <Field
        id="password"
        name="password"
        type={show ? 'text' : 'password'}
        autoComplete="new-password"
        label={t('auth.password')}
        icon={<Lock />}
        value={formData.password}
        onChange={onInput}
        error={errors.password}
        trailing={toggle(show, setShow)}
        required
      >
        <PasswordMeter password={formData.password} />
      </Field>
      <Field
        id="confirmPassword"
        name="confirmPassword"
        type={showConfirm ? 'text' : 'password'}
        autoComplete="new-password"
        label={label('auth.confirmPassword', 'Confirm password')}
        icon={<Lock />}
        value={formData.confirmPassword}
        onChange={onInput}
        error={errors.confirmPassword}
        trailing={toggle(showConfirm, setShowConfirm)}
        required
      />
    </div>
  );
};

/* -------------------- you: name + birthday + gender -------------------- */
/**
 * Date of birth as Day / Month / Year. The phone's calendar picker opens on
 * today and makes people scroll back decades (worst on Android); typing two
 * numbers and picking a month is quicker. Stored as one YYYY-MM-DD string, so
 * the real-date and 18+ checks run exactly as before (the moment it's complete).
 */
const DobField = ({ value, error, onInput, label }: { value: string; error?: string; onInput: StepViewProps['onInput']; label: string }) => {
  const { t, i18n } = useTranslation();
  const [parts, setParts] = useState<DobParts>(() => splitDob(value));
  const months = React.useMemo(() => {
    let fmt: Intl.DateTimeFormat;
    try {
      fmt = new Intl.DateTimeFormat(i18n.language || 'en', { month: 'long', timeZone: 'UTC' });
    } catch {
      fmt = new Intl.DateTimeFormat('en', { month: 'long', timeZone: 'UTC' });
    }
    return Array.from({ length: 12 }, (_, i) => fmt.format(new Date(Date.UTC(2000, i, 1))));
  }, [i18n.language]);

  const update = (patch: Partial<DobParts>) => {
    const next = { ...parts, ...patch };
    setParts(next);
    const composed = composeDob(next);
    if (composed !== value) {
      // same path as typing into a field: the wizard checks the date (real, 18+) right away
      onInput({ target: { name: 'dateOfBirth', value: composed } } as React.ChangeEvent<HTMLInputElement>);
    }
  };
  const describedBy = error ? 'dateOfBirth-err' : undefined;
  const box = `${formInput(!!error)} h-[52px] text-center tabular-nums`;
  return (
    <fieldset>
      <legend className="ob-label">
        {label}
        <span className="ob-required"> *</span>
      </legend>
      <div className="mt-1.5 grid grid-cols-[minmax(0,1fr)_minmax(0,1.9fr)_minmax(0,1.3fr)] gap-2.5">
        <input
          id="dobDay"
          name="dobDay"
          inputMode="numeric"
          autoComplete="bday-day"
          enterKeyHint="next"
          placeholder={t('onboarding.dob.day', 'Day')}
          aria-label={t('onboarding.dob.day', 'Day')}
          aria-invalid={!!error}
          aria-describedby={describedBy}
          value={parts.day}
          onChange={(e) => update({ day: digitsOnly(e.target.value, 2) })}
          className={box}
        />
        <div className="relative">
          <select
            id="dobMonth"
            name="dobMonth"
            autoComplete="bday-month"
            aria-label={t('onboarding.dob.month', 'Month')}
            aria-invalid={!!error}
            aria-describedby={describedBy}
            value={parts.month}
            onChange={(e) => update({ month: e.target.value })}
            className={`${formInput(!!error)} h-[52px] appearance-none pr-9 [color-scheme:dark] ${parts.month ? '' : 'text-white/40'}`}
          >
            <option value="" disabled>
              {t('onboarding.dob.month', 'Month')}
            </option>
            {months.map((name, i) => (
              <option key={name} value={String(i + 1)} className="text-white">
                {name}
              </option>
            ))}
          </select>
          <ChevronDown className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-white/50" aria-hidden="true" />
        </div>
        <input
          id="dobYear"
          name="dobYear"
          inputMode="numeric"
          autoComplete="bday-year"
          enterKeyHint="done"
          placeholder={t('onboarding.dob.year', 'Year')}
          aria-label={t('onboarding.dob.year', 'Year')}
          aria-invalid={!!error}
          aria-describedby={describedBy}
          value={parts.year}
          onChange={(e) => update({ year: digitsOnly(e.target.value, 4) })}
          className={box}
        />
      </div>
      {error && (
        <p id="dateOfBirth-err" role="alert" className="ob-error">
          {error}
        </p>
      )}
    </fieldset>
  );
};

export const YouView = ({ formData, errors, onInput, setField }: StepViewProps) => {
  const { t } = useTranslation();
  const label = useLabel();
  return (
    <div className="space-y-5">
      <div className="grid grid-cols-1 gap-5 min-[380px]:grid-cols-2 min-[380px]:gap-3">
        <Field
          id="firstName"
          name="firstName"
          type="text"
          autoComplete="given-name"
          autoCapitalize="words"
          label={label('registration.firstName', 'First name')}
          icon={<User />}
          value={formData.firstName}
          onChange={onInput}
          error={errors.firstName}
          required
        />
        <Field
          id="lastName"
          name="lastName"
          type="text"
          autoComplete="family-name"
          autoCapitalize="words"
          label={label('registration.lastName', 'Last name')}
          icon={<User />}
          value={formData.lastName}
          onChange={onInput}
          error={errors.lastName}
          required
        />
      </div>
      {!errors.firstName && !errors.lastName && (
        <p className="-mt-2 text-xs text-white/60">Use your real name. Other members will see it.</p>
      )}
      <DobField value={formData.dateOfBirth} error={errors.dateOfBirth} onInput={onInput} label={label('registration.dateOfBirth', 'Date of birth')} />
      <ChoiceGroup
        name="gender"
        layout="row"
        label={t('registration.iAm')}
        value={formData.gender}
        onChange={(v) => setField('gender', v)}
        error={errors.gender}
        required
        options={[
          { value: 'male', label: t('registration.male') },
          { value: 'female', label: t('registration.female') },
          { value: 'other', label: t('registration.other') },
        ]}
      />
      <InviteCodeField value={formData.inviteCode} onChange={(code) => setField('inviteCode', code)} />
    </div>
  );
};

/* ------------------ looking for (+ relationship intent) ------------------ */
export const LookingView = ({ formData, errors, setField }: StepViewProps) => {
  const { t } = useTranslation();
  const label = useLabel();
  return (
    <div className="space-y-7">
      <ChoiceGroup
        name="preference"
        layout="row"
        label={label('registration.lookingFor', "I'd like to meet")}
        value={formData.preference}
        onChange={(v) => setField('preference', v)}
        error={errors.preference}
        required
        options={[
          { value: 'male', label: label('registration.male', 'Men') },
          { value: 'female', label: label('registration.female', 'Women') },
          { value: 'everyone', label: t('registration.everyone') },
        ]}
      />
      <ChoiceGroup
        name="relationshipIntent"
        label={label('registration.relationshipIntent', 'What are you looking for?')}
        value={formData.relationshipIntent}
        onChange={(v) => setField('relationshipIntent', v)}
        error={errors.relationshipIntent}
        required
        options={[
          { value: 'casual', label: t('registration.casual') },
          { value: 'serious', label: t('registration.serious') },
          { value: 'open_to_anything', label: label('registration.openToAnything', 'Open to anything') },
        ]}
      />
    </div>
  );
};

/* ------------- "You're in!" - the buttons live in the wizard footer ------------- */
export const CelebrateView = ({ userId }: { userId?: string | null }) => {
  const { t } = useTranslation();
  // Discreet notifications: offered once, off by default, never required. Before the account exists the choice waits on the
  // phone and the new member picks it up when they sign in; with an account (finishing a profile) it applies at once.
  const [discreet, setDiscreet] = useState(() => isDiscreetChosenDuringSignup() || isDiscreetEnabled());
  const onDiscreet = (on: boolean) => {
    setDiscreet(on);
    if (userId) bindNotificationPrefsUser(userId);
    chooseDiscreetDuringSignup(on);
  };
  const rows = [
    { Icon: ShieldCheck, text: t('onboarding.celebrate.real', 'Real, verified people') },
    { Icon: Heart, text: t('onboarding.celebrate.match', 'Matches built on what matters to you') },
    { Icon: Lock, text: t('onboarding.celebrate.private', 'Your details stay private') },
  ];
  return (
    <>
      <DriftingHearts />
      <div className="ob-celebrate-stack">
        <ul className="ob-assure">
          {rows.map(({ Icon, text }) => (
            <li key={text}>
              <Icon aria-hidden="true" />
              <span>{text}</span>
            </li>
          ))}
        </ul>
        <label className="ob-discreet">
          <span className="ob-discreet-text">
            <span className="ob-discreet-title">{t('onboarding.discreet.title', 'Discreet notifications')}</span>
            <span className="ob-discreet-hint">{t('onboarding.discreet.hint', 'Your lock screen only says "DripLove · You have a new notification". You can change this any time.')}</span>
          </span>
          <Switch className={COMPACT_SWITCH} checked={discreet} onCheckedChange={onDiscreet} aria-label={t('onboarding.discreet.title', 'Discreet notifications')} />
        </label>
      </div>
    </>
  );
};

/* ------------------------------ location ----------------------------- */
export const LocationView = ({ formData, errors, onLocationChange }: StepViewProps) => (
  <LocationInput
    country={formData.country}
    city={formData.city}
    zipCode={formData.zipCode}
    onLocationChange={onLocationChange}
    errors={{ country: errors.country, city: errors.city, zipCode: errors.zipCode }}
    required={false}
    autoDetect={true}
    tone="dark"
  />
);

/* -------------------------------- work ------------------------------- */
export const WorkView = ({ formData, errors, setField }: StepViewProps) => {
  const { t } = useTranslation();
  const label = useLabel();
  const required = true;
  const labelFor = (text: string) => (
    <label className="ob-label">
      {text}
      {required && <span className="ob-required"> *</span>}
    </label>
  );
  return (
    <div className="space-y-6">
      <div className="space-y-1.5">
        {labelFor(t('profile.occupation'))}
        <Select value={formData.occupation} onValueChange={(v) => setField('occupation', v)}>
          <SelectTrigger className={`${formSelectTrigger(!!errors.occupation)} h-[52px]`} aria-label={t('profile.occupation')}>
            <SelectValue placeholder={t('onboarding.select')} />
          </SelectTrigger>
          <SelectContent className={formSelectContent}>
            {occupationOptions.map((o) => (
              <SelectItem key={o} value={o}>
                {o}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {errors.occupation && <p role="alert" className="ob-error">{errors.occupation}</p>}
      </div>
      <div className="space-y-1.5">
        {labelFor(t('profile.industry'))}
        <Select value={formData.industry} onValueChange={(v) => setField('industry', v)}>
          <SelectTrigger className={`${formSelectTrigger(!!errors.industry)} h-[52px]`} aria-label={t('profile.industry')}>
            <SelectValue placeholder={t('onboarding.select')} />
          </SelectTrigger>
          <SelectContent className={formSelectContent}>
            {industryOptions.map((o) => (
              <SelectItem key={o} value={o}>
                {o}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {errors.industry && <p role="alert" className="ob-error">{errors.industry}</p>}
      </div>
      <ChipGroup
        name="educationLevel"
        label={label('registration.educationLevel', 'Education')}
        value={formData.educationLevel}
        onChange={(v) => setField('educationLevel', v)}
        error={errors.educationLevel}
        required={required}
        options={[
          { value: 'High School', label: t('registration.highSchool') },
          { value: 'Some College', label: t('registration.someCollege') },
          { value: 'Associate Degree', label: t('registration.associateDegree') },
          { value: "Bachelor's Degree", label: t('registration.bachelorsDegree') },
          { value: "Master's Degree", label: t('registration.mastersDegree') },
          { value: 'Doctorate', label: t('registration.doctorate') },
          { value: 'Other', label: t('registration.other') },
        ]}
      />
    </div>
  );
};

/* ------------------------------- signs ------------------------------- */
export const SignsView = ({ formData, errors, setFormData }: StepViewProps) => (
  // the selector shows its own "n / max" counter, and the error right under it (not below a long grid)
  <AdinkraSymbolSelector
    selectedSymbols={formData.adinkraSymbols}
    onChange={(symbols) => setFormData((prev) => ({ ...prev, adinkraSymbols: symbols }))}
    userCountry={formData.country}
    // gone as soon as one is picked
    error={formData.adinkraSymbols.length > 0 ? undefined : errors.adinkraSymbols}
  />
);

/* -------------------------------- face ------------------------------- */
export const FaceView = ({ mode, errors, face }: StepViewProps) => {
  const { t } = useTranslation();
  if (face.faceVerified) {
    return (
      <div className="ob-card-success" role="status">
        <CheckCircle className="h-6 w-6 shrink-0" aria-hidden="true" />
        <div>
          <p>{t('onboarding.face.done')}</p>
          <p className="mt-0.5 text-[13px] font-normal text-white/70">
            {mode === 'register'
              ? t('onboarding.face.doneSubRegister', "We'll save it when you finish signing up.")
              : t('onboarding.face.doneSubComplete', "We'll save it when you finish your profile.")}
          </p>
        </div>
      </div>
    );
  }
  // Capturing: the intro is gone (the wizard hides title + footer too) - just the camera.
  if (face.capturing) {
    return (
      <div className="ob-face-cam">
        <FaceVerification onVerified={face.handleFaceVerified} autoStart />
        {errors.faceVerification && <p role="alert" className={formError}>{errors.faceVerification}</p>}
      </div>
    );
  }
  // Intro: the animated "face in the oval" - the footer's "Verify" button starts the camera.
  return (
    <div className="ob-face-intro">
      <FaceDemo />
      {errors.faceVerification && <p role="alert" className={formError}>{errors.faceVerification}</p>}
    </div>
  );
};

/* ------------------------------- photos ------------------------------ */
const PhotoStatus = ({ image, mode }: { image: ImageUpload; mode: OnboardingMode }) => {
  const { t } = useTranslation();
  switch (image.status) {
    case 'moderating':
      return (
        <div className="ob-photo-overlay">
          <ShieldCheck className="h-5 w-5 animate-pulse" aria-hidden="true" />
          {t('profileCompletion.moderating')}
        </div>
      );
    case 'approved':
      return (
        <span className="ob-photo-status" data-tone="ok">
          <CheckCircle className="h-4 w-4" aria-label={t('onboarding.photos.approved')} />
        </span>
      );
    case 'pending': {
      // Nothing is wrong: in sign-up every photo is checked when the account is created.
      const label =
        mode === 'register'
          ? t('onboarding.photos.checkedAtEnd', "We'll check this photo when you finish")
          : t('onboarding.photos.inReview', 'Waiting for a quick review');
      return (
        <span className="ob-photo-status" data-tone="calm" title={label}>
          <Clock className="h-3.5 w-3.5" aria-label={label} />
        </span>
      );
    }
    case 'rejected':
      return (
        <div className="ob-photo-overlay" data-tone="bad">
          <AlertTriangle className="h-5 w-5" aria-hidden="true" />
          {t('profileCompletion.rejected')}
        </div>
      );
    default:
      return null;
  }
};

export const PhotosView = ({ mode, formData, errors, setFormData, photos, maxPhotos, promoEnabled, userId }: StepViewProps) => {
  const { t } = useTranslation();
  const inputRef = useRef<HTMLInputElement>(null);
  const [tipsOpen, setTipsOpen] = useState(false);
  const [promoOpen, setPromoOpen] = useState(!!formData.promoCode);
  const { images, croppingImage, setCroppingImage } = photos;

  // Android hardware back closes the tips sheet / crop editor before it steps back.
  useBackClose(tipsOpen, () => setTipsOpen(false), { escape: false });
  useBackClose(!!croppingImage, () => setCroppingImage(null), { escape: false });

  const openPicker = () => inputRef.current?.click();
  const openGuide = () => setTipsOpen(true);
  // First "Add photo" tap: the tips come first; "Okay" closes them and opens the picker. They count as
  // seen only once "Okay" is tapped (closed any other way, they show again on the next tap). After that,
  // "Add photo" goes straight to the picker; "Photo tips" reopens them any time.
  const onTipsOkay = () => {
    markPhotoGuideSeen();
    openPicker();
  };
  const pickedCount = images.filter((img) => !img.suggestedFrom).length;
  const onAddClick = () => (shouldOfferGuideFirst(pickedCount) ? openGuide() : openPicker());

  const atMax = images.length >= maxPhotos;
  // Slot 1 may be pre-filled from the email's profile picture (Google / Gravatar). It's an ordinary
  // photo tile - remove it with its X like any other.

  return (
    <div className="space-y-3">
      <input
        ref={inputRef}
        id="photos"
        type="file"
        accept={getPhotoAcceptAttribute(Capacitor.isNativePlatform())}
        multiple
        onChange={photos.handleImageUpload}
        className="hidden"
        tabIndex={-1}
        aria-hidden="true"
      />
      {/* One grid, like the profile page: photos first, then an "Add photo" tile right beside them, then
          quiet empty slots so the row always reads as "room for more". */}
      <div className="ob-photo-grid">
        {images.map((image, index) => (
          <div key={image.preview} className="ob-photo">
            <img src={image.preview} alt={t('onboarding.photos.alt', { n: index + 1 })} width={400} height={500} decoding="async" />
            <button
              type="button"
              className="ob-photo-action"
              data-pos="top"
              onClick={() => photos.removeImage(image.preview)}
              aria-label={t('onboarding.photos.remove')}
            >
              <span>
                <X aria-hidden="true" />
              </span>
            </button>
            <button
              type="button"
              className="ob-photo-action"
              data-pos="bottom"
              onClick={() => setCroppingImage({ preview: image.preview })}
              aria-label={t('onboarding.photos.crop')}
            >
              <span>
                <Pencil aria-hidden="true" />
              </span>
            </button>
            <PhotoStatus image={image} mode={mode} />
            {index === 0 && image.status !== 'rejected' && image.status !== 'moderating' && (
              <span className="ob-photo-badge">{t('onboarding.photos.main')}</span>
            )}
          </div>
        ))}
        {!atMax && (
          <button type="button" className="ob-photo-add" onClick={onAddClick}>
            <span className="ob-photo-add-icon" aria-hidden="true">
              <Plus />
            </span>
            <span>{t('onboarding.photos.addOne', 'Add photo')}</span>
          </button>
        )}
        {Array.from({ length: Math.max(0, 3 - images.length - (atMax ? 0 : 1)) }).map((_, i) => (
          <button
            key={`empty-${i}`}
            type="button"
            className="ob-photo-empty"
            onClick={onAddClick}
            aria-label={t('onboarding.photos.addOne', 'Add photo')}
          />
        ))}
      </div>


      <div className="flex justify-center">
        <Button type="button" variant="link" onClick={openGuide} className="h-11 px-5">
          {t('onboarding.photos.tipsLink')}
        </Button>
      </div>
      {errors.images && <p role="alert" className="ob-error">{errors.images}</p>}

      {promoEnabled && (
        <div className="ob-card">
          <button
            type="button"
            className="flex w-full items-center justify-between gap-3 text-left text-[15px] font-medium"
            aria-expanded={promoOpen}
            onClick={() => setPromoOpen((o) => !o)}
          >
            <span className="flex items-center gap-2">
              <Gift className="h-4 w-4 text-pink-300" aria-hidden="true" />
              {t('onboarding.promo.toggle')}
            </span>
            <ChevronDown className={`h-4 w-4 transition-transform ${promoOpen ? 'rotate-180' : ''}`} aria-hidden="true" />
          </button>
          {promoOpen && (
            <div className="mt-4">
              <PromoCodeInput
                value={formData.promoCode}
                onChange={(value, promoCodeId) =>
                  setFormData((prev) => ({ ...prev, promoCode: value, promoCodeId }))
                }
              />
            </div>
          )}
        </div>
      )}

      <PhotoTipsSheet open={tipsOpen} onOpenChange={setTipsOpen} onContinue={onTipsOkay} maxPhotos={maxPhotos} />

      {croppingImage && (
        <Suspense fallback={null}>
          <PhotoCropModal
            imageUrl={croppingImage.preview}
            cropFromUrl={images.find((img) => img.preview === croppingImage.preview)?.sourcePreview}
            userId={userId || ''}
            onClose={() => setCroppingImage(null)}
            onApply={photos.handleCroppedImage}
          />
        </Suspense>
      )}
    </div>
  );
};

/* ---------------------- optional: about me (bio) ---------------------- */
const BIO_STARTERS = ['starter1', 'starter2', 'starter3', 'starter4'] as const;

export const BioView = ({ formData, setFormData }: StepViewProps) => {
  const { t } = useTranslation();
  const addStarter = (text: string) =>
    setFormData((prev) => ({ ...prev, bio: sanitizeBio(prev.bio.trim() ? `${prev.bio.trim()} ${text} ` : `${text} `) }));
  return (
    <div className="space-y-5">
      <div>
        <label htmlFor="bio" className="sr-only">
          {t('profile.bio')}
        </label>
        <Textarea
          tone="dark"
          id="bio"
          name="bio"
          className="ob-bio-box mt-1.5"
          value={formData.bio}
          onChange={(e) => setFormData((prev) => ({ ...prev, bio: sanitizeBio(e.target.value) }))}
          placeholder={t('onboarding.bio.placeholder')}
          maxLength={500}
        />
        <p className="ob-help" aria-live="polite">{formData.bio.length} / 500</p>
      </div>
      {/* tap a starter to begin - no extra instructions */}
      <div className="ob-chips">
        {BIO_STARTERS.map((k) => (
          <Chip key={k} onClick={() => addStarter(t(`onboarding.bio.${k}`))}>
            {t(`onboarding.bio.${k}`)}
          </Chip>
        ))}
      </div>
    </div>
  );
};

/* ------------------- optional: height + languages ------------------- */
const HEIGHTS_CM = Array.from({ length: 213 - 137 + 1 }, (_, i) => 137 + i);
const POPULAR_LANGUAGES = ['English', 'French', 'Spanish', 'Portuguese', 'Arabic', 'Swahili', 'Twi', 'Yoruba', 'Igbo', 'Hausa', 'Zulu', 'Amharic', 'Akan', 'Wolof'];

const toggleIn = (list: string[], value: string, max?: number) =>
  list.includes(value) ? list.filter((v) => v !== value) : max !== undefined && list.length >= max ? list : [...list, value];

export const DetailsView = ({ formData, setFormData }: StepViewProps) => {
  const { t } = useTranslation();
  const [more, setMore] = useState(false);
  const popular = POPULAR_LANGUAGES.filter((l) => LANGUAGE_OPTIONS.includes(l));
  const visible = more ? LANGUAGE_OPTIONS : popular;
  // keep anything already picked visible even when the list is collapsed
  const shown = [...new Set([...visible, ...formData.languages])];
  return (
    <div className="space-y-7">
      <div className="space-y-1.5">
        <label className="ob-label">
          {t('profile.height')}
        </label>
        <Select
          value={formData.heightCm ? String(formData.heightCm) : undefined}
          onValueChange={(v) => setFormData((prev) => ({ ...prev, heightCm: Number(v) }))}
        >
          <SelectTrigger className={`${formSelectTrigger(false)} h-[52px]`} aria-label={t('profile.height')}>
            <SelectValue placeholder={t('profile.selectHeight')} />
          </SelectTrigger>
          <SelectContent className={`${formSelectContent} max-h-72`}>
            {HEIGHTS_CM.map((cm) => (
              <SelectItem key={cm} value={String(cm)}>
                {formatHeightLabel(cm)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div>
        <MultiChips
          label={t('onboarding.details.languages', { max: MAX_LANGUAGES_PICKED })}
          options={shown.map((l) => ({ value: l, label: l }))}
          selected={formData.languages}
          max={MAX_LANGUAGES_PICKED}
          onToggle={(v) => setFormData((prev) => ({ ...prev, languages: toggleIn(prev.languages, v, MAX_LANGUAGES_PICKED) }))}
        />
        <Button type="button" variant="link" className="ob-more" onClick={() => setMore((m) => !m)}>
          {more ? t('onboarding.showFewer') : t('onboarding.showMore')}
        </Button>
      </div>
    </div>
  );
};

/* ------------------------ optional: lifestyle ------------------------ */
export const LifestyleView = ({ formData, setFormData }: StepViewProps) => {
  const { t } = useTranslation();
  const yns = [
    { value: 'yes', label: t('common.yes') },
    { value: 'no', label: t('common.no') },
    { value: 'socially', label: t('profile.socially') },
  ];
  const pick = (key: 'drinking' | 'smoking' | 'exerciseLevel' | 'sleepingSchedule' | 'socialMedia') => (v: string) =>
    setFormData((prev) => ({ ...prev, [key]: prev[key] === v ? '' : v }));
  return (
    <div className="space-y-7">
      <ChipGroup name="drinking" label={t('profile.drinking')} value={formData.drinking} options={yns} onChange={pick('drinking')} />
      <ChipGroup name="smoking" label={t('profile.smoking')} value={formData.smoking} options={yns} onChange={pick('smoking')} />
      <ChipGroup
        name="exercise"
        label={t('profile.exercise')}
        value={formData.exerciseLevel}
        onChange={pick('exerciseLevel')}
        options={[
          { value: 'active', label: t('profile.exerciseOptions.active') },
          { value: 'moderate', label: t('profile.exerciseOptions.moderate') },
          { value: 'inactive', label: t('profile.exerciseOptions.inactive') },
        ]}
      />
      <ChipGroup
        name="sleep"
        label={t('profile.sleepingSchedule')}
        value={formData.sleepingSchedule}
        onChange={pick('sleepingSchedule')}
        options={[
          { value: 'early_bird', label: t('profile.sleepOptions.earlyBird') },
          { value: 'night_owl', label: t('profile.sleepOptions.nightOwl') },
          { value: 'flexible', label: t('profile.sleepOptions.flexible') },
        ]}
      />
      <MultiChips
        label={t('onboarding.lifestyle.pets')}
        options={localizeOptions(PETS_OPTIONS, (k, d) => t(k, d))}
        selected={formData.pets}
        onToggle={(v) => setFormData((prev) => ({ ...prev, pets: toggleIn(prev.pets, v) }))}
      />
      <ChipGroup
        name="social"
        label={t('onboarding.lifestyle.social')}
        value={formData.socialMedia}
        onChange={pick('socialMedia')}
        options={localizeOptions(SOCIAL_MEDIA_OPTIONS, (k, d) => t(k, d))}
      />
    </div>
  );
};

/* ------------------------ optional: interests ------------------------ */
const POPULAR_INTERESTS = ['Travel', 'Music', 'Movies', 'Fitness', 'Cooking', 'Photography', 'Dancing', 'Foodie', 'Reading', 'Gaming', 'Hiking', 'Art', 'Coffee', 'Fashion', 'Yoga', 'Football', 'Basketball', 'Concerts', 'Nature', 'Netflix', 'Wellness', 'Technology', 'Spirituality', 'Beach Life', 'Brunch', 'Podcasts', 'Volunteering', 'Gardening', 'Languages', 'Comedy'];

export const InterestsView = ({ formData, setFormData }: StepViewProps) => {
  const { t } = useTranslation();
  const [more, setMore] = useState(false);
  const base = more ? PREDEFINED_INTERESTS : POPULAR_INTERESTS.filter((i) => PREDEFINED_INTERESTS.includes(i)).slice(0, 24);
  const shown = [...new Set([...base, ...formData.interests])];
  return (
    <div className="ob-vibe-stack">
      <SelectedPill count={formData.interests.length} min={SUGGESTED_MIN_INTERESTS} max={MAX_INTERESTS_PICKED} text={t('onboarding.vibe.selected', 'selected')} />
      <BubbleCluster
        label={t('onboarding.steps.interests.title')}
        options={shown.map((i) => ({ value: i, label: i }))}
        selected={formData.interests}
        max={MAX_INTERESTS_PICKED}
        onToggle={(v) => setFormData((prev) => ({ ...prev, interests: toggleIn(prev.interests, v, MAX_INTERESTS_PICKED) }))}
      />
      <Button type="button" variant="link" className="ob-more" onClick={() => setMore((m) => !m)}>
        {more ? t('onboarding.showFewer') : t('onboarding.showMore')}
      </Button>
    </div>
  );
};

/* --------------- optional: what matters most in a relationship --------------- */
export const ValuesView = ({ formData, setFormData }: StepViewProps) => {
  const { t } = useTranslation();
  const tr = (key: string, fallback: string) => t(key, fallback);
  return (
    <div className="ob-vibe-stack">
      <SelectedPill count={formData.values.length} min={SUGGESTED_MIN_VALUES} max={MAX_VALUES} text={t('onboarding.vibe.selected', 'selected')} />
      <BubbleCluster
        label={t('onboarding.steps.values.title')}
        options={VALUE_OPTIONS.map((o) => ({ value: o.id, label: vibeLabel('values', o.id, tr), emoji: o.emoji }))}
        selected={formData.values}
        max={MAX_VALUES}
        onToggle={(v) => setFormData((prev) => ({ ...prev, values: toggleIn(prev.values, v, MAX_VALUES) }))}
      />
    </div>
  );
};

/* ------------------------------ optional: music ------------------------------ */
export const MusicView = ({ formData, setFormData, errors }: StepViewProps) => {
  const { t } = useTranslation();
  const tr = (key: string, fallback: string) => t(key, fallback);
  const setArtist = (index: number, value: string) =>
    setFormData((prev) => {
      const next = [...prev.musicArtists];
      while (next.length <= index) next.push('');
      next[index] = value.slice(0, MAX_ARTIST_LENGTH);
      return { ...prev, musicArtists: next };
    });
  return (
    <div className="ob-vibe-stack">
      <SelectedPill count={formData.musicGenres.length} min={SUGGESTED_MIN_GENRES} max={MAX_GENRES} text={t('onboarding.vibe.selected', 'selected')} />
      <BubbleCluster
        label={t('onboarding.steps.music.title')}
        options={GENRE_OPTIONS.map((o) => ({ value: o.id, label: vibeLabel('genres', o.id, tr), emoji: o.emoji }))}
        selected={formData.musicGenres}
        max={MAX_GENRES}
        onToggle={(v) => setFormData((prev) => ({ ...prev, musicGenres: toggleIn(prev.musicGenres, v, MAX_GENRES) }))}
      />
      <div className="w-full space-y-4 pt-2">
        {[0, 1, 2].map((i) => (
          <Field
            key={i}
            id={`musicArtist${i}`}
            name={`musicArtist${i}`}
            label={i === 0 ? t('onboarding.music.artists', 'Favorite artists') : t('onboarding.music.artistN', { n: i + 1, defaultValue: 'Artist {{n}}' })}
            optional={i === 0}
            icon={<Music2 />}
            autoComplete="off"
            autoCapitalize="words"
            enterKeyHint="next"
            maxLength={MAX_ARTIST_LENGTH}
            placeholder={t('onboarding.music.artistPlaceholder', 'e.g. Burna Boy')}
            value={formData.musicArtists[i] ?? ''}
            onChange={(e) => setArtist(i, e.target.value)}
          />
        ))}
        <Field
          id="musicLink"
          name="musicLink"
          type="url"
          inputMode="url"
          autoComplete="off"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          label={t('onboarding.music.link', 'Share a song or playlist')}
          optional
          icon={<LinkIcon />}
          placeholder="Spotify, Apple Music, YouTube or SoundCloud"
          help={t('onboarding.music.linkHelp', 'It plays right on your profile.')}
          value={formData.musicLink}
          onChange={(e) => setFormData((prev) => ({ ...prev, musicLink: e.target.value.slice(0, 300) }))}
          error={errors.musicLink}
        />
      </div>
    </div>
  );
};

/* -------------------- optional: love & relationship -------------------- */
export const LoveView = ({ formData, setFormData }: StepViewProps) => {
  const { t } = useTranslation();
  return (
    <div className="space-y-7">
      <MultiChips
        label={t('onboarding.love.loveStyle')}
        options={localizeOptions(LOVE_STYLE_OPTIONS, (k, d) => t(k, d))}
        selected={formData.loveStyle}
        onToggle={(v) => setFormData((prev) => ({ ...prev, loveStyle: toggleIn(prev.loveStyle, v) }))}
      />
      <MultiChips
        label={t('onboarding.love.communication')}
        options={localizeOptions(COMMUNICATION_STYLE_OPTIONS, (k, d) => t(k, d))}
        selected={formData.communicationStyle}
        onToggle={(v) => setFormData((prev) => ({ ...prev, communicationStyle: toggleIn(prev.communicationStyle, v) }))}
      />
      <ChipGroup
        name="familyPlans"
        label={t('onboarding.love.family')}
        value={formData.familyPlans}
        options={localizeOptions(FAMILY_PLANS_OPTIONS, (k, d) => t(k, d))}
        onChange={(v) => setFormData((prev) => ({ ...prev, familyPlans: prev.familyPlans === v ? '' : v }))}
      />
    </div>
  );
};

/* ------------------- optional: prompts (conversation starters) ------------------- */
export const PromptsView = ({ formData, setFormData }: StepViewProps) => (
  <div className="space-y-4">
    <PromptEditor answers={formData.prompts} onChange={(prompts) => setFormData((prev) => ({ ...prev, prompts }))} />
  </div>
);

/* ------------------- optional: faith, diet, pronouns, hometown ------------------- */
export const AboutView = ({ formData, setFormData }: StepViewProps) => {
  const { t } = useTranslation();
  const tr = (key: string, fallback: string) => t(key, fallback);
  const pickOne = (key: 'faith' | 'diet') => (v: string) => setFormData((prev) => ({ ...prev, [key]: prev[key] === v ? '' : v }));
  return (
    <div className="space-y-7">
      <Field
        id="hometown"
        name="hometown"
        label={t('aboutMe.hometown', 'Hometown')}
        optional
        icon={<MapPinIcon />}
        autoComplete="off"
        autoCapitalize="words"
        enterKeyHint="next"
        maxLength={MAX_HOMETOWN}
        placeholder={t('aboutMe.hometownPlaceholder', 'e.g. Kumasi, Ghana')}
        value={formData.hometown}
        onChange={(e) => setFormData((prev) => ({ ...prev, hometown: sanitizeHometown(e.target.value) }))}
      />
      <ChipGroup
        name="faith"
        label={t('aboutMe.faith', 'Faith')}
        value={formData.faith}
        options={FAITH_OPTIONS.map((o) => ({ value: o.id, label: aboutOptionLabel('faith', o.id, tr) }))}
        onChange={pickOne('faith')}
      />
      <ChipGroup
        name="diet"
        label={t('aboutMe.diet', 'Diet')}
        value={formData.diet}
        options={DIET_OPTIONS.map((o) => ({ value: o.id, label: aboutOptionLabel('diet', o.id, tr) }))}
        onChange={pickOne('diet')}
      />
      <MultiChips
        label={`${t('aboutMe.pronouns', 'Pronouns')} · ${t('aboutMe.pronounsHint', { max: MAX_PRONOUNS, defaultValue: 'Pick up to {{max}}' })}`}
        options={PRONOUN_OPTIONS.map((o) => ({ value: o.id, label: o.label }))}
        selected={formData.pronouns}
        max={MAX_PRONOUNS}
        heart={false}
        onToggle={(v) => setFormData((prev) => ({ ...prev, pronouns: toggleIn(prev.pronouns, v, MAX_PRONOUNS) }))}
      />
    </div>
  );
};

export const STEP_VIEWS = {
  account: AccountView,
  you: YouView,
  looking: LookingView,
  location: LocationView,
  work: WorkView,
  signs: SignsView,
  face: FaceView,
  photos: PhotosView,
  celebrate: CelebrateView,
  bio: BioView,
  prompts: PromptsView,
  about: AboutView,
  details: DetailsView,
  lifestyle: LifestyleView,
  interests: InterestsView,
  values: ValuesView,
  music: MusicView,
  love: LoveView,
} as const;

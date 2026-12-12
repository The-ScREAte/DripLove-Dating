import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { getNameError } from '@/utils/nameValidation';
import { oneSign } from '@/utils/signCompatibility';
import { Capacitor } from '@capacitor/core';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
// import { PushNotifications } from '@capacitor/push-notifications'; // Uncomment if you use PushNotifications
import { Button } from '@/components/ui/button';
import { Crown, MessageCircle, ChevronDown, ChevronRight, Trash2, Gamepad2, Camera, Upload, UserRound, Megaphone, SlidersHorizontal, Leaf, Briefcase, Smile, Languages, PawPrint, Share2, Lightbulb, Sparkles, Star, Shapes, Settings2 } from 'lucide-react';
import { getDetailImageUrl } from '@/utils/imageOptimizer';
import { readOwnPhotos, writeOwnPhotos, type OwnPhoto } from '@/utils/ownPhotosCache';
import CachedImage from '@/components/common/CachedImage';
import { PotentialMatch } from '@/types';
import ProfilePreviewModal from './profile/ProfilePreviewModal';
import { supabase } from '@/integrations/supabase/client';
import { upsertOwnProfile } from '@/utils/myProfile';
import type { Database } from '@/integrations/supabase/types';
import { useToast } from '@/hooks/use-toast';
import { useSubscription } from '@/hooks/useSubscription';
import { useAllowScreenshots } from '@/hooks/useAllowScreenshots';
import BasicInfoSection from './profile/BasicInfoSection';
import ProfileBasicsChips from './profile/ProfileBasicsChips';
import LocationSection from './profile/LocationSection';
import { getCapitalCoordinates } from '@/utils/countryCapitals';

import LifestyleSection from './profile/LifestyleSection';
import WorkEducationSection from './profile/WorkEducationSection';
import PersonalitySection from './profile/PersonalitySection';
import PromptsSection from './profile/PromptsSection';
import AboutMeSection from './profile/AboutMeSection';
import { getPromptAnswers, legacyColumnsFor, libraryAnswers, MAX_PROMPTS, type PromptAnswer } from '@/constants/prompts';
import type { AboutMe } from '@/constants/aboutMe';
import { withVibe } from '@/constants/vibe';
import InterestsSection from './profile/InterestsSection';
import FavoritesSection from './profile/FavoritesSection';
import ProfileVibeSection from './profile/ProfileVibeSection';
import AdinkraSection from './profile/AdinkraSection';
import LanguagesSection from './profile/LanguagesSection';
import PetsSection from './profile/PetsSection';
import SocialMediaSection from './profile/SocialMediaSection';
import ImageManagement from './profile/ImageManagement';
import { usePullToRefresh, scrollerOf } from '@/hooks/usePullToRefresh';
import AdvertisementSection from './profile/AdvertisementSection';

import AccountActions from './profile/AccountActions';
import SocialLinks from './profile/SocialLinks';
import ProfileSummaryCard from './ProfileSummaryCard';
import ReportButton from './ReportButton';

import { calculateProfileCompletion } from '@/utils/profileCompletion';
import { openPremiumUpgrade, useIsPopupActive } from '@/popups';
import { profileCrown } from '@/constants/premiumPlans';
import { useMemberTier } from '@/hooks/useGoldMember';
import CollapsibleSection from './ui/CollapsibleSection';
import { SECTION_ACCENTS } from './profile/sectionAccents';
import { getLanguageForCountry } from '@/i18n/config';
import { occupationOptions, industryOptions, educationLevelOptions } from '@/constants/professionOptions';
import { FavoriteEntry, parseFavorites } from '@/constants/favorites';
import { uniqueTopic } from '@/utils/realtime';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';

type UserImageRow = {
  image_url: string | null
  is_approved: boolean | null
  moderation_status: string | null
  label?: string | null
  caption?: string | null
}

// Default preference age range used whenever a profile is missing min_age/
// max_age (a brand-new profile, or one from before these fields existed) -
// was independently re-typed as "18"/"40" in five separate places.
const DEFAULT_PREFERENCE_MIN_AGE = 18;
const DEFAULT_PREFERENCE_MAX_AGE = 40;

type DiscoverCacheWindow = Window & {
  discoverCache?: {
    delete: (userId: string) => void
  },
  discoverForceRefresh?: () => void
}

type ProfileBroadcastMessage = {
  recipient_id: string;
  campaign_id: string;
  title: string;
  message: string;
  created_at: string;
  sent_at: string | null;
  profile_read_at: string | null;
};

interface ProfilePageProps {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  currentUser: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  profile: any;
  onProfileUpdate: () => void;
  onLogout: () => void;
  onShowTerms?: () => void;
  onShowPrivacy?: () => void;
  isPremium?: boolean;
  // Whether the Profile tab is the one currently visible in the bottom nav. Used to
  // reset the preview screen when the user navigates away, so switching back to this
  // tab always lands on the real profile instead of leaving the preview stuck open.
  isActiveTab?: boolean;
  // Bumped by MainApp every time the Profile nav icon is tapped, even if Profile was
  // already the active tab - covers the case of tapping it again while the preview
  // is open (isActiveTab alone wouldn't change in that case).
  profileTabSignal?: number;
  // Bumped by MainApp when the user taps "Advertise" on an ad card elsewhere in the
  // app - jumps straight to the Advertisement section with its create form open.
  advertiseSignal?: number;
  // Bumped by MainApp when the swipe-triggered "Verify Your Identity" prompt is
  // accepted - jumps straight to the Photos section, which shows the Verify card.
  verifySignal?: number;
  // Set by MainApp (see handleNavigateToProfileSection) when a profile summary
  // chip is tapped from Discover's filter sheet - opens and scrolls to the
  // named section. `nonce` changes on every tap so tapping the same section
  // twice in a row still re-triggers the scroll.
  openSectionSignal?: { section: string; nonce: number } | null;
}

const ProfilePage = ({ currentUser, profile, onProfileUpdate, onLogout, onShowTerms, onShowPrivacy, isPremium, isActiveTab = true, profileTabSignal = 0, advertiseSignal = 0, verifySignal = 0, openSectionSignal = null }: ProfilePageProps) => {
  const profileTier = useMemberTier(currentUser?.id, isPremium);
  const crownKind = profileCrown(isPremium, profileTier.loaded, profileTier.silver || profileTier.gold ? { plan: profileTier.gold ? 'gold' : 'silver', period: profileTier.period } : null, profileTier.expiresAt);
  const { t, i18n } = useTranslation();
  // Section titles in sentence case for English; other languages keep their translations.
  const isEnglish = (i18n.resolvedLanguage || i18n.language || 'en').toLowerCase().startsWith('en');
  const sectionTitle = (key: string, en: string) => (isEnglish ? en : t(key));
  const navigate = useNavigate();
  // Screenshots are blocked app-wide by default - Profile is one of the two
  // exemptions (the other is the mini-games), so protection is off for as
  // long as this tab is the one actually showing.
  // The Premium page opens over this tab and is the payment screen: protection goes back on while it is open.
  const premiumPageOpen = useIsPopupActive('premium-upgrade');
  useAllowScreenshots(isActiveTab && !premiumPageOpen);
  const [isEditing, setIsEditing] = useState(false);
  // Photos section header: "2/7" (reported by ImageManagement) and its Verify button.
  const [photoCount, setPhotoCount] = useState<{ count: number; max: number }>({ count: 0, max: 7 });
  const [photoVerifyRequest, setPhotoVerifyRequest] = useState(0);
  const onPhotoCount = useCallback((count: number, max: number) => {
    setPhotoCount((prev) => (prev.count === count && prev.max === max ? prev : { count, max }));
  }, []);
  const [isSaving, setIsSaving] = useState(false);
  const [hideProfileCompletion, setHideProfileCompletion] = useState(false);
  
  // State for collapsible sections - accordion style (only one open at a time)
  const [openSection, setOpenSection] = useState<string | null>(null);
  
  // Helper function to toggle sections (accordion behavior)
  const toggleSection = (sectionName: string) => {
    setOpenSection(prevSection => prevSection === sectionName ? null : sectionName);
  };

  // Scrolls the newly-opened section into view - whether it was opened via its
  // own header or via a ProfileBasicsChips tap further up the page, so the
  // user can actually see what just expanded instead of it opening off-screen.
  useEffect(() => {
    if (!openSection) return;
    const id = setTimeout(() => {
      document.getElementById(`section-${openSection}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 80);
    return () => clearTimeout(id);
  }, [openSection]);
  
  // Computed section states
  const showBasicInfoSection = openSection === 'basicInfo';
  const showLocationSection = openSection === 'location';
  const showLifestyleSection = openSection === 'lifestyle';
  const showWorkEducationSection = openSection === 'workEducation';
  const showPersonalitySection = openSection === 'personality';
  const showFunQuestionsSection = openSection === 'funQuestions';
  const showAboutMeSection = openSection === 'aboutMe';
  const showInterestsSection = openSection === 'interests';
  const showFavoritesSection = openSection === 'favorites';
  const showAdinkraSection = openSection === 'adinkra';
  const showLanguagesSection = openSection === 'languages';
  const showPetsSection = openSection === 'pets';
  const showSocialMediaSection = openSection === 'socialMedia';

  const showAccountActionsSection = openSection === 'accountActions';
  const showAdvertisementSection = openSection === 'advertisement';

  // Jump straight to the Advertisement section (with its create form open)
  // whenever "Advertise" is tapped on an ad card elsewhere in the app.
  const [advertiseFormSignal, setAdvertiseFormSignal] = useState(0);
  useEffect(() => {
    if (advertiseSignal > 0) {
      setOpenSection('advertisement');
      setAdvertiseFormSignal(prev => prev + 1);
    }
  }, [advertiseSignal]);

  // Jump straight to the Photos section (revealing the "Verify Identity" card)
  // whenever the swipe-triggered verify prompt is accepted elsewhere in the app.
  useEffect(() => {
    if (verifySignal > 0) {
      setOpenSection('photos');
      requestAnimationFrame(() => {
        document.getElementById('verify-identity-card')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      });
    }
  }, [verifySignal]);

  // Jump to and open a specific section - triggered by tapping a profile
  // summary chip in Discover's filter sheet (see ProfileBasicsChips /
  // handleNavigateToProfileSection in MainApp). Reuses the same scroll-into-
  // view effect keyed on `openSection` above - no separate scroll needed here.
  useEffect(() => {
    if (openSectionSignal?.section) {
      setOpenSection(openSectionSignal.section);
    }
  }, [openSectionSignal]);

  const { toast } = useToast();
  // Premium status for this page's own UI comes from the `isPremium` prop
  // (set by MainApp) - this call is kept purely for its side effect of
  // refreshing the device's cached premium status (writeCachedPremiumStatus
  // inside useSubscription) whenever Profile is visited, so the cache stays
  // warm for other screens (e.g. Discover) even if the user never opens them
  // this session.
  useSubscription(currentUser?.id);

  const isOwnProfile = !!currentUser?.id && !!profile?.id && currentUser.id === profile.id;
  const [broadcastUnreadCount, setBroadcastUnreadCount] = useState(0);
  const [broadcastMessages, setBroadcastMessages] = useState<ProfileBroadcastMessage[]>([]);
  const [isLoadingBroadcastMessages, setIsLoadingBroadcastMessages] = useState(false);
  const [expandedMessageIds, setExpandedMessageIds] = useState<Set<string>>(new Set());
  const [isProfileMessagesOpen, setIsProfileMessagesOpen] = useState(false);
  const [showProfilePreview, setShowProfilePreview] = useState(false);
  // Preview <-> profile transition: the preview replaces the profile in place (inline, not an
  // overlay), so without this both directions are an instant cut. Closing plays a short exit
  // (dl-preview-out) before unmounting; the profile then fades back in (dl-preview-back).
  const [previewClosing, setPreviewClosing] = useState(false);
  const [returningFromPreview, setReturningFromPreview] = useState(false);
  const previewTimersRef = useRef<number[]>([]);
  useEffect(() => () => { previewTimersRef.current.forEach((id) => window.clearTimeout(id)); }, []);
  const closePreviewAnimated = useCallback(() => {
    if (previewClosing) return;
    setPreviewClosing(true);
    previewTimersRef.current.push(window.setTimeout(() => {
      setShowProfilePreview(false);
      setPreviewClosing(false);
      setReturningFromPreview(true);
      previewTimersRef.current.push(window.setTimeout(() => setReturningFromPreview(false), 400));
    }, 170));
  }, [previewClosing]);
  // Set by ProfilePreviewModal - it has an unsaved crop applied ("OK" but not
  // yet "Save"), which is about to be silently lost below since leaving
  // always unmounts it. There's no button here to intercept and block (the
  // tab has already switched by the time isActiveTab flips), so this is a
  // heads-up after the fact, not a confirm-before-you-leave gate.
  const hasPendingCropRef = useRef(false);

  // Navigating away from the Profile tab, or tapping the Profile nav icon again
  // while already on it, always drops back to the real profile - the preview
  // (and the premium-upgrade screen, if it was open) never gets left open in
  // the background, so coming back to this tab never lands on a stale screen.
  useEffect(() => {
    if (!isActiveTab) {
      if (showProfilePreview && hasPendingCropRef.current) {
        toast({
          title: 'Unsaved crop discarded',
          description: "You left the preview before saving your cropped photo, so it wasn't kept.",
        });
      }
      hasPendingCropRef.current = false;
      setShowProfilePreview(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isActiveTab]);
  useEffect(() => {
    if (showProfilePreview && hasPendingCropRef.current) {
      toast({
        title: 'Unsaved crop discarded',
        description: "You left the preview before saving your cropped photo, so it wasn't kept.",
      });
    }
    hasPendingCropRef.current = false;
    setShowProfilePreview(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profileTabSignal]);

  const refreshBroadcastUnreadCount = async () => {
    if (!isOwnProfile) return;
    try {
      const { data, error } = await supabase.rpc('get_my_profile_broadcast_unread_count');
      if (error) throw error;
      setBroadcastUnreadCount(typeof data === 'number' ? data : Number(data) || 0);
    } catch (err) {
      console.error('[ProfilePage] Failed to fetch broadcast unread count:', err);
    }
  };

  const loadBroadcastMessages = async () => {
    if (!isOwnProfile) return;
    setIsLoadingBroadcastMessages(true);
    try {
      const { data, error } = await supabase.rpc('get_my_profile_broadcast_messages', {
        p_limit: 50,
        p_offset: 0,
      });
      if (error) throw error;
      setBroadcastMessages((data || []) as ProfileBroadcastMessage[]);
    } catch (err) {
      console.error('[ProfilePage] Failed to load broadcast messages:', err);
    } finally {
      setIsLoadingBroadcastMessages(false);
    }
  };

  const openProfileMessages = useCallback(() => {
    if (!isOwnProfile) return;
    // Open immediately for responsiveness
    setIsProfileMessagesOpen(true);
    // Don't mark as read here - badge drops only when user expands each message
  }, [isOwnProfile]);

  const deleteBroadcastMessage = async (recipientId: string) => {
    if (!isOwnProfile) return;
    try {
      const { data, error } = await supabase.rpc('delete_my_profile_broadcast_message', {
        p_recipient_id: recipientId,
      });
      if (error) throw error;
      if (data !== true) {
        throw new Error('Delete failed');
      }
      await loadBroadcastMessages();
      await refreshBroadcastUnreadCount();
      toast({ title: 'Message deleted' });
    } catch (err) {
      console.error('[ProfilePage] Failed to delete broadcast message:', err);
      toast({
        title: "Couldn't delete that message",
        description: 'Check your connection and try again.',
        variant: 'destructive',
      });
    }
  };

  const toggleMessageExpanded = async (recipientId: string) => {
    const isCurrentlyExpanded = expandedMessageIds.has(recipientId);
    
    if (isCurrentlyExpanded) {
      // Collapse
      setExpandedMessageIds(new Set());
    } else {
      // Expand only this one (close others)
      setExpandedMessageIds(new Set([recipientId]));
      
      // Mark this specific message as read
      const message = broadcastMessages.find(m => m.recipient_id === recipientId);
      if (message && !message.profile_read_at) {
        const nowIso = new Date().toISOString();
        // Optimistic UI: mark read instantly + drop badge
        setBroadcastMessages(prev =>
          prev.map(m =>
            m.recipient_id === recipientId
              ? { ...m, profile_read_at: nowIso }
              : m
          )
        );
        setBroadcastUnreadCount(prev => Math.max(0, (Number(prev) || 0) - 1));

        try {
          // Prefer a single-message RPC (handles RLS safely) and fall back to direct update.
          let persisted = false;

          const { data: rpcData, error: rpcError } = await supabase.rpc(
            'mark_my_profile_broadcast_message_read',
            { p_recipient_id: recipientId }
          );

          if (!rpcError && rpcData === true) {
            persisted = true;
          } else {
            // Direct update fallback: request returned rows so we can detect 0-row "no-op" updates.
            const { data: updatedRows, error: updateError } = await supabase
              .from('broadcast_recipients')
              .update({ profile_read_at: nowIso })
              .eq('id', recipientId)
              .is('profile_read_at', null)
              .select('id');

            if (updateError) throw updateError;
            persisted = Array.isArray(updatedRows) && updatedRows.length > 0;
          }

          // If we couldn't persist, re-sync from server (badge may come back).
          if (!persisted) {
            await loadBroadcastMessages();
          }

          await refreshBroadcastUnreadCount();
        } catch (err) {
          console.error('[ProfilePage] Failed to mark message as read:', err);
          // Re-sync from server (optimistic UI already updated)
          await refreshBroadcastUnreadCount();
          await loadBroadcastMessages();
        }
      }
    }
  };

  const [editedProfile, setEditedProfile] = useState({
    first_name: '',
    last_name: '',
    bio: '',
    city: '',
    country: '',
    country_code: '',
    date_of_birth: '',
    height_cm: null as number | null,
    max_distance: 250,
    min_age: DEFAULT_PREFERENCE_MIN_AGE,
    max_age: DEFAULT_PREFERENCE_MAX_AGE,
    gender: '',
    preference: '',
    relationship_intent: '',
    smoking: '',
    drinking: '',
    exercise_level: '',
    sleeping_schedule: '',
    free_tonight: '',
    occupation: '',
    occupationCustom: '',
    industry: '',
    industryCustom: '',
    education_level: '',
    education_level_custom: '',
    zip_code: '',
    latitude: null as number | null,
    longitude: null as number | null,
    is_custom_city: false,
    introvert_extrovert: 50,
    spontaneous_planner: 50,
    messy_organized: 50,
    fun_fact: '',
    perfect_first_date: '',
    last_googled: '',
    interests: [] as string[],
    favorites: [] as FavoriteEntry[],
    adinkra_symbols: [] as string[],
    preferred_language: 'en',
    unlocked_countries: [] as string[],
    languages: [] as string[],
    family_plans: '',
    communication_style: [] as string[],
    love_style: [] as string[],
    pets: [] as string[],
    social_media: '',
  });

  // Initialize userImages state
  // Seeded from this device's copy so the avatar and photos paint at once; the query below refreshes it.
  const [userImages, setUserImages] = useState<UserImageRow[]>(() => readOwnPhotos(currentUser?.id));

  useEffect(() => {
    void refreshBroadcastUnreadCount();
  }, [isOwnProfile]);

  useEffect(() => {
    if (!isOwnProfile) return;
    if (!isProfileMessagesOpen) return;
    (async () => {
      // Load messages when dialog opens
      await loadBroadcastMessages();
    })();
  }, [isOwnProfile, isProfileMessagesOpen]);

  // Real-time subscription for broadcast messages
  useEffect(() => {
    if (!isOwnProfile || !currentUser?.id) return;

    const channel = supabase
      .channel(uniqueTopic(`profile-broadcasts-${currentUser.id}`))
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'broadcast_recipients',
          filter: `user_id=eq.${currentUser.id}`,
        },
        () => {
          void refreshBroadcastUnreadCount();
          if (isProfileMessagesOpen) {
            void loadBroadcastMessages();
          }
        }
      )
      .subscribe();

    return () => {
      void supabase.removeChannel(channel);
    };
  }, [isOwnProfile, currentUser?.id, isProfileMessagesOpen]);

  useEffect(() => {
    if (profile) {
      try {
        // Auto-detect language based on country if not set
        const detectedLanguage = profile.preferred_language || getLanguageForCountry(profile.country) || 'en';
        
        // Update i18n language
        i18n.changeLanguage(detectedLanguage);
        
        setEditedProfile({
          first_name: profile.first_name || '',
          last_name: profile.last_name || '',
          bio: profile.bio || '',
          city: profile.city || '',
          country: profile.country || '',
          country_code: profile.country_code || '',
          date_of_birth: profile.date_of_birth || '',
          height_cm: profile.height_cm ?? null,
          max_distance: profile.max_distance || profile.distance_preference || 250,
          min_age: profile.min_age || DEFAULT_PREFERENCE_MIN_AGE,
          max_age: profile.max_age || DEFAULT_PREFERENCE_MAX_AGE,
          gender: profile.gender || '',
          preference: profile.preference || '',
          relationship_intent: profile.relationship_intent || '',
          smoking: profile.smoking || '',
          drinking: profile.drinking || '',
          exercise_level: profile.exercise_level || '',
          sleeping_schedule: profile.sleeping_schedule || '',
          free_tonight: profile.free_tonight || '',
          occupation: profile.occupation && !occupationOptions.includes(profile.occupation) ? 'Other' : (profile.occupation || ''),
          occupationCustom: profile.occupation && !occupationOptions.includes(profile.occupation) ? profile.occupation : '',
          industry: profile.industry && !industryOptions.includes(profile.industry) ? 'Other' : (profile.industry || ''),
          industryCustom: profile.industry && !industryOptions.includes(profile.industry) ? profile.industry : '',
          education_level: profile.education_level && !educationLevelOptions.includes(profile.education_level) ? 'Other' : (profile.education_level || ''),
          education_level_custom: profile.education_level && !educationLevelOptions.includes(profile.education_level) ? profile.education_level : '',
          zip_code: profile.zip_code || '',
          latitude: profile.latitude || null,
          longitude: profile.longitude || null,
          is_custom_city: profile.is_custom_city || false,
          introvert_extrovert: profile.introvert_extrovert || 50,
          spontaneous_planner: profile.spontaneous_planner || 50,
          messy_organized: profile.messy_organized || 50,
          fun_fact: profile.fun_fact || '',
          perfect_first_date: profile.perfect_first_date || '',
          last_googled: profile.last_googled || '',
          interests: Array.isArray(profile.interests) ? profile.interests : [],
          favorites: parseFavorites(profile.favorites),
          adinkra_symbols: Array.isArray(profile.adinkra_symbols) ? profile.adinkra_symbols : [],
          preferred_language: detectedLanguage,
          unlocked_countries: Array.isArray(profile.unlocked_countries) ? profile.unlocked_countries : [],
          languages: Array.isArray(profile.languages) ? profile.languages : [],
          family_plans: profile.family_plans || '',
          communication_style: Array.isArray(profile.communication_style) ? profile.communication_style : [],
          love_style: Array.isArray(profile.love_style) ? profile.love_style : [],
          pets: Array.isArray(profile.pets) ? profile.pets : [],
          social_media: profile.social_media || '',
        });
      } catch (error) {
        console.error('Error initializing profile data:', error);
        // Set default values if profile data is corrupted
        setEditedProfile({
          first_name: '',
          last_name: '',
          bio: '',
          city: '',
          country: '',
          country_code: '',
          date_of_birth: '',
          height_cm: null,
          max_distance: 250,
          min_age: DEFAULT_PREFERENCE_MIN_AGE,
          max_age: DEFAULT_PREFERENCE_MAX_AGE,
          gender: '',
          preference: '',
          relationship_intent: '',
          smoking: '',
          drinking: '',
          exercise_level: '',
          sleeping_schedule: '',
          free_tonight: '',
          occupation: '',
          occupationCustom: '',
          industry: '',
          industryCustom: '',
          education_level: '',
          education_level_custom: '',
          zip_code: '',
          latitude: null,
          longitude: null,
          is_custom_city: false,
          introvert_extrovert: 50,
          spontaneous_planner: 50,
          messy_organized: 50,
          fun_fact: '',
          perfect_first_date: '',
          last_googled: '',
          interests: [],
          favorites: [],
          adinkra_symbols: [],
          preferred_language: 'en',
          unlocked_countries: [],
          languages: [],
          family_plans: '',
          communication_style: [],
          love_style: [],
          pets: [],
          social_media: '',
        });
      }
    }
  }, [profile]);

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    const { name, value } = e.target;
    setEditedProfile(prev => ({ ...prev, [name]: value }));
  };

  const handleSliderChange = (name: string, value: number[]) => {
    setEditedProfile(prev => ({ ...prev, [name]: value[0] }));
  };

  const handleAgeRangeChange = (range: number[]) => {
    setEditedProfile(prev => ({ ...prev, min_age: range[0], max_age: range[1] }));
  };

  const handleSelectChange = (name: string, value: string) => {
    setEditedProfile(prev => ({ ...prev, [name]: value }));
  };

  // Toggles a single-select field: tapping the already-selected option clears it.
  const handleSingleToggleChange = (name: string, value: string) => {
    setEditedProfile(prev => ({ ...prev, [name]: (prev as Record<string, unknown>)[name] === value ? '' : value }));
  };

  // Toggles a value in/out of an array field (multi-select chips).
  const handleArrayToggleChange = (name: string, value: string) => {
    setEditedProfile(prev => {
      const currentValue = (prev as Record<string, unknown>)[name];
      const current: string[] = Array.isArray(currentValue) ? currentValue : [];
      const next = current.includes(value) ? current.filter(v => v !== value) : [...current, value];
      return { ...prev, [name]: next };
    });
  };

  const handleLocationChange = (location: {
    country: string;
    countryCode: string;
    city: string;
    zipCode: string;
    latitude?: number;
    longitude?: number;
    isCustomCity?: boolean;
  }) => {
    setEditedProfile(prev => ({
      ...prev,
      country: location.country,
      country_code: location.countryCode,
      city: location.city,
      zip_code: location.zipCode,
      latitude: location.latitude,
      longitude: location.longitude,
      is_custom_city: location.isCustomCity || false,
    }));
  };

  const handleDistanceChange = (distance: number[]) => {
    setEditedProfile(prev => ({ ...prev, max_distance: distance[0] }));
  };

  const handleInterestsChange = (interests: string[]) => {
    if (isEditing) {
      setEditedProfile(prev => ({ ...prev, interests }));
    }
  };

  const handleFavoritesChange = (favorites: FavoriteEntry[]) => {
    if (isEditing) {
      setEditedProfile(prev => ({ ...prev, favorites }));
    }
  };

  // Prompts: the three original questions go back to their own columns, every other prompt into the hidden Vibe entry.
  const handlePromptsChange = (answers: PromptAnswer[]) => {
    if (!isEditing) return;
    setEditedProfile(prev => ({
      ...prev,
      ...legacyColumnsFor(answers),
      favorites: withVibe(parseFavorites(prev.favorites), { prompts: libraryAnswers(answers) }),
    }));
  };

  const handleAboutChange = (about: AboutMe) => {
    if (!isEditing) return;
    setEditedProfile(prev => ({ ...prev, favorites: withVibe(parseFavorites(prev.favorites), { about }) }));
  };

  const handleAdinkraChange = (adinkra_symbols: string[]) => {
    if (isEditing) {
      setEditedProfile(prev => ({ ...prev, adinkra_symbols }));
    }
  };

  const handleLanguageChange = async (language: string) => {
    setEditedProfile(prev => ({ ...prev, preferred_language: language }));
    // Immediately change the app language when user selects
    i18n.changeLanguage(language);
    
    // Save to database immediately (no need to wait for "Save" button)
    try {
      const { error } = await supabase
        .from('profiles')
        .update({ preferred_language: language })
        .eq('id', currentUser.id);
      
      if (error) {
        console.error('Error saving language:', error);
        toast({
          title: "Couldn't update language",
          description: "Please try again.",
          variant: "destructive",
        });
      } else {
        toast({
          title: "Language updated",
          duration: 2000,
        });
      }
    } catch (error) {
      console.error('Error saving language:', error);
    }
  };

  const handleSave = async () => {
    if (isSaving) return;

    const nameProblem = getNameError(editedProfile.first_name || '', 'first') || getNameError(editedProfile.last_name || '', 'last');
    if (nameProblem) {
      toast({ title: 'Check your name', description: nameProblem, variant: 'destructive' });
      return;
    }

    // At least one cultural sign is required (same rule as registration) -
    // users can pick as many as they like up to the existing cap of 10, but
    // clearing them all back out here would otherwise leave a profile with
    // none, quietly breaking the "every user has at least one sign" guarantee
    // Sign Match and the info-area chips both depend on.
    if (!Array.isArray(editedProfile.adinkra_symbols) || editedProfile.adinkra_symbols.length === 0) {
      toast({
        title: 'Select at least one sign',
        description: 'Choose at least one cultural sign in Cultural Signs before saving.',
        variant: 'destructive',
      });
      setOpenSection('adinkra');
      return;
    }

    setIsSaving(true);

    try {
      const updateData = {
        first_name: editedProfile.first_name?.trim() || null,
        last_name: editedProfile.last_name?.trim() || null,
        bio: editedProfile.bio?.trim() || null,
        city: editedProfile.city?.trim() || null,
        country: editedProfile.country?.trim() || null,
        country_code: editedProfile.country_code?.trim() || null,
        date_of_birth: profile?.date_of_birth || currentUser?.user_metadata?.date_of_birth || '1990-01-01',
        height_cm: editedProfile.height_cm || null,
        email: currentUser.email,
        max_distance: editedProfile.max_distance || 250,
        min_age: editedProfile.min_age || DEFAULT_PREFERENCE_MIN_AGE,
        max_age: editedProfile.max_age || DEFAULT_PREFERENCE_MAX_AGE,
        gender: editedProfile.gender || 'not_specified',
        preference: editedProfile.preference || 'not_specified',
        relationship_intent: editedProfile.relationship_intent || 'open_to_anything',
        smoking: editedProfile.smoking || 'not_specified',
        drinking: editedProfile.drinking || 'not_specified',
        exercise_level: editedProfile.exercise_level || 'not_specified',
        sleeping_schedule: editedProfile.sleeping_schedule || 'not_specified',
        free_tonight: editedProfile.free_tonight || null,
        occupation: (editedProfile.occupation === 'Other'
          ? editedProfile.occupationCustom?.trim()
          : editedProfile.occupation?.trim()) || null,
        industry: (editedProfile.industry === 'Other'
          ? editedProfile.industryCustom?.trim()
          : editedProfile.industry?.trim()) || null,
        education_level: (editedProfile.education_level === 'Other'
          ? editedProfile.education_level_custom?.trim()
          : editedProfile.education_level) || null,
        zip_code: editedProfile.zip_code?.trim() || null,
        // A custom-typed city that never got geocoded would otherwise save
        // with no coordinates at all, silently dropping this profile out of
        // distance-based discover matching - fall back to the country's
        // capital so there's always at least an approximate location.
        latitude: editedProfile.latitude
          || getCapitalCoordinates(editedProfile.country_code)?.latitude
          || null,
        longitude: editedProfile.longitude
          || getCapitalCoordinates(editedProfile.country_code)?.longitude
          || null,
        is_custom_city: editedProfile.is_custom_city || false,
        unlocked_countries: Array.isArray(editedProfile.unlocked_countries) ? editedProfile.unlocked_countries : [],
        languages: Array.isArray(editedProfile.languages) ? editedProfile.languages : [],
        family_plans: editedProfile.family_plans || null,
        communication_style: Array.isArray(editedProfile.communication_style) ? editedProfile.communication_style : [],
        love_style: Array.isArray(editedProfile.love_style) ? editedProfile.love_style : [],
        pets: Array.isArray(editedProfile.pets) ? editedProfile.pets : [],
        social_media: editedProfile.social_media || null,
        introvert_extrovert:
          typeof editedProfile.introvert_extrovert === 'number' &&
          editedProfile.introvert_extrovert >= 0 &&
          editedProfile.introvert_extrovert <= 100
            ? editedProfile.introvert_extrovert
            : 50,
        spontaneous_planner:
          typeof editedProfile.spontaneous_planner === 'number' &&
          editedProfile.spontaneous_planner >= 0 &&
          editedProfile.spontaneous_planner <= 100
            ? editedProfile.spontaneous_planner
            : 50,
        messy_organized:
          typeof editedProfile.messy_organized === 'number' &&
          editedProfile.messy_organized >= 0 &&
          editedProfile.messy_organized <= 100
            ? editedProfile.messy_organized
            : 50,
        fun_fact: editedProfile.fun_fact?.trim() || null,
        perfect_first_date: editedProfile.perfect_first_date?.trim() || null,
        last_googled: editedProfile.last_googled?.trim() || null,
        interests: Array.isArray(editedProfile.interests) ? editedProfile.interests : [],
        favorites: parseFavorites(editedProfile.favorites),
        // one sign per member (an older multi-sign profile keeps its first)
        adinkra_symbols: oneSign(editedProfile.adinkra_symbols),
        preferred_language: editedProfile.preferred_language || 'en',
        updated_at: new Date().toISOString(),
      };

      const { data: existingProfile } = await supabase
        .from('profiles')
        .select('id')
        .eq('id', currentUser.id)
        .single();

      const profileExists = !!existingProfile;

      const profilePayload = { id: currentUser.id, ...updateData } as unknown as Database['public']['Tables']['profiles']['Insert'];

      if (profileExists) {
        // Not .upsert(): ON CONFLICT DO UPDATE needs SELECT on zip_code, which is locked down.
        const { error } = await upsertOwnProfile(currentUser.id, profilePayload as unknown as Record<string, any>);
        if (error) throw new Error('Update failed: ' + error.message);
      } else {
        const { error } = await supabase
          .from('profiles')
          .insert(profilePayload);
        if (error) throw new Error('Insert failed: ' + error.message);
      }

  setIsEditing(false);
  
  // Detect if preference-related fields changed
  const preferencesChanged = (
    profile.gender !== updateData.gender ||
    profile.preference !== updateData.preference ||
    profile.min_age !== updateData.min_age ||
    profile.max_age !== updateData.max_age ||
    profile.max_distance !== updateData.max_distance ||
    profile.country !== updateData.country ||
    profile.country_code !== updateData.country_code ||
    JSON.stringify(profile.unlocked_countries || []) !== JSON.stringify(updateData.unlocked_countries || [])
  );
  
  // Clear discover cache and trigger refresh if needed
  const win = window as unknown as DiscoverCacheWindow
  if (typeof window !== 'undefined' && currentUser?.id) {
    if (preferencesChanged) {
      // Hard refresh for preference changes
      if (win.discoverCache) {
        win.discoverCache.delete(currentUser.id);
      }
      // Trigger discover page force refresh
      if (win.discoverForceRefresh) {
        win.discoverForceRefresh();
      }
      toast({
        title: "Preferences updated",
        duration: 5000,
      });
    } else {
      // Soft update for other profile changes
      if (win.discoverCache) {
        win.discoverCache.delete(currentUser.id);
      }
      toast({
        title: "Profile updated",
        duration: 3000,
      });
    }
  }
  
  onProfileUpdate();
    } catch (error: unknown) {
      console.error('🚨 Save failed:', error);
      toast({
        title: "Couldn't save changes",
        description: "Please check your connection and try again.",
        variant: 'destructive',
      });
    } finally {
      setIsSaving(false);
    }
  };

  const handleCancel = () => {
    if (profile) {
      const detectedLanguage = profile.preferred_language || getLanguageForCountry(profile.country) || 'en';
      setEditedProfile({
        first_name: profile.first_name || '',
        last_name: profile.last_name || '',
        bio: profile.bio || '',
        city: profile.city || '',
        country: profile.country || '',
        country_code: profile.country_code || '',
        date_of_birth: profile.date_of_birth || '',
        height_cm: profile.height_cm ?? null,
        max_distance: profile.max_distance || profile.distance_preference || 250,
        min_age: profile.min_age || DEFAULT_PREFERENCE_MIN_AGE,
        max_age: profile.max_age || DEFAULT_PREFERENCE_MAX_AGE,
        gender: profile.gender || '',
        preference: profile.preference || '',
        relationship_intent: profile.relationship_intent || '',
        smoking: profile.smoking || '',
        drinking: profile.drinking || '',
        exercise_level: profile.exercise_level || '',
        sleeping_schedule: profile.sleeping_schedule || '',
        free_tonight: profile.free_tonight || '',
        occupation: profile.occupation && !occupationOptions.includes(profile.occupation) ? 'Other' : (profile.occupation || ''),
        occupationCustom: profile.occupation && !occupationOptions.includes(profile.occupation) ? profile.occupation : '',
        industry: profile.industry && !industryOptions.includes(profile.industry) ? 'Other' : (profile.industry || ''),
        industryCustom: profile.industry && !industryOptions.includes(profile.industry) ? profile.industry : '',
        education_level: profile.education_level && !educationLevelOptions.includes(profile.education_level) ? 'Other' : (profile.education_level || ''),
        education_level_custom: profile.education_level && !educationLevelOptions.includes(profile.education_level) ? profile.education_level : '',
        zip_code: profile.zip_code || '',
        latitude: profile.latitude || null,
        longitude: profile.longitude || null,
        is_custom_city: profile.is_custom_city || false,
        introvert_extrovert: profile.introvert_extrovert || 50,
        spontaneous_planner: profile.spontaneous_planner || 50,
        messy_organized: profile.messy_organized || 50,
        fun_fact: profile.fun_fact || '',
        perfect_first_date: profile.perfect_first_date || '',
        last_googled: profile.last_googled || '',
        interests: profile.interests || [],
        favorites: parseFavorites(profile.favorites),
        adinkra_symbols: profile.adinkra_symbols || [],
        preferred_language: detectedLanguage,
        unlocked_countries: Array.isArray(profile.unlocked_countries) ? profile.unlocked_countries : [],
        languages: Array.isArray(profile.languages) ? profile.languages : [],
        family_plans: profile.family_plans || '',
        communication_style: Array.isArray(profile.communication_style) ? profile.communication_style : [],
        love_style: Array.isArray(profile.love_style) ? profile.love_style : [],
        pets: Array.isArray(profile.pets) ? profile.pets : [],
        social_media: profile.social_media || '',
      });
    }
    setIsEditing(false);
  };

  // --- BEGIN: Comprehensive Profile Progress Bar ---
  // Calculate profile completion based on specific criteria
  const getProfileCompletion = () => {
    return calculateProfileCompletion(profile, userImages);
  };

  const { completion, missingFields } = getProfileCompletion();
  // The check next to the name is the face-check badge others see (profiles.is_verified), not the completion percentage.
  const showVerifiedBadge = (profile as { is_verified?: boolean } | null)?.is_verified === true;
  // Photos header (see the Photos section below): count from ImageManagement, verified = a face scan on file.
  const photosVerified = !!(profile as { face_descriptor?: unknown } | null)?.face_descriptor;

  // Fetch user images for photo completion calculation (on load, whenever the profile changes, and on pull-to-refresh)
  const fetchUserImages = useCallback(async () => {
      if (!currentUser?.id) {
        setUserImages([]);
        return;
      }

      try {
        // Only run PushNotifications code on native platforms
        if (Capacitor.getPlatform() !== 'web') {
          // Uncomment and use if you need to register for push notifications
          // await PushNotifications.register();
        }

        // This code always runs on all platforms
        // image_order = -1 marks a rejected/superseded row kept only for the
        // admin audit trail - it no longer occupies a visible profile slot,
        // so it must be excluded here exactly like ImageManagement.tsx does,
        // or a stale "approved but unslotted" row would show up in the
        // preview/completion count without appearing in the real Photos tab.
        const { data: images, error } = await supabase
          .from('user_images')
          .select('id, image_url, is_approved, moderation_status, label, caption')
          .eq('user_id', currentUser.id)
          .neq('image_order', -1)
          .order('image_order', { ascending: true });

        if (error) {
          // Only log non-table existence errors
          if (!error.message.includes('does not exist') && !error.message.includes('relation') && !error.message.includes('table')) {
            console.error('Error fetching user images for progress:', error);
          }
          setUserImages([]);
          return;
        }

        setUserImages(images || []);
        writeOwnPhotos(currentUser.id, (images || []).filter((i) => !!i.image_url) as OwnPhoto[]);
      } catch (error) {
        console.error('Error fetching user images for progress:', error);
        setUserImages([]);
      }
  }, [currentUser?.id]);

  useEffect(() => {
    void fetchUserImages();
  }, [fetchUserImages, profile]);

  // Pull to refresh: a deliberate pull from the very top (never while scrolling) loads the whole page fresh - profile,
  // plan, photos and messages from the team - while the hopping logo stays up for at least 3 s. The page's own box is
  // what scrolls (its overflow-x: hidden makes it a vertical scroller too), so a pull only starts when it is at the top.
  const pullToRefresh = usePullToRefresh({
    onRefresh: async () => {
      await Promise.allSettled([Promise.resolve(onProfileUpdate()), fetchUserImages(), refreshBroadcastUnreadCount()]);
    },
    getScroller: scrollerOf,
    enabled: !showProfilePreview,
  });

  // --- END: Comprehensive Profile Progress Bar ---

  // Maps this user's own profile + approved photos into the same shape
  // Discover/LikedMePage render other users with, so the "preview" modal is an
  // honest rendering of the real card component rather than a hand-built
  // lookalike that could drift from what matches actually see.
  const previewImages = useMemo(
    () => userImages.filter(img => img.is_approved && img.image_url).map(img => img.image_url as string),
    [userImages]
  );
  const previewImageCaptions = useMemo(() => {
    const map: Record<string, { label?: string | null; caption?: string | null }> = {};
    for (const img of userImages) {
      if (img.image_url && (img.label || img.caption)) {
        map[img.image_url] = { label: img.label ?? null, caption: img.caption ?? null };
      }
    }
    return map;
  }, [userImages]);
  const previewMatch = useMemo<(PotentialMatch & { preferred_language?: string }) | null>(() => {
    if (!profile) return null;
    return {
      id: profile.id,
      preferred_language: profile.preferred_language,
      first_name: profile.first_name || '',
      last_name: profile.last_name || '',
      bio: profile.bio || '',
      city: profile.city || '',
      country: profile.country || '',
      country_code: profile.country_code || '',
      occupation: profile.occupation || '',
      education_level: profile.education_level || '',
      date_of_birth: profile.date_of_birth || '',
      interests: profile.interests || [],
      favorites: parseFavorites(profile.favorites),
      images: previewImages,
      is_verified: profile.is_verified,
      gender: profile.gender || '',
      preference: profile.preference || undefined,
      max_distance: profile.max_distance ?? undefined,
      distance_preference: profile.distance_preference ?? undefined,
      fun_fact: profile.fun_fact,
      perfect_first_date: profile.perfect_first_date,
      last_googled: profile.last_googled,
      relationship_intent: profile.relationship_intent,
      smoking: profile.smoking,
      drinking: profile.drinking,
      exercise_level: profile.exercise_level,
      sleeping_schedule: profile.sleeping_schedule,
      introvert_extrovert: profile.introvert_extrovert,
      spontaneous_planner: profile.spontaneous_planner,
      messy_organized: profile.messy_organized,
      adinkra_symbols: profile.adinkra_symbols || [],
      height_cm: profile.height_cm ?? undefined,
      languages: Array.isArray(profile.languages) ? profile.languages : [],
      family_plans: profile.family_plans || undefined,
      communication_style: Array.isArray(profile.communication_style) ? profile.communication_style : [],
      love_style: Array.isArray(profile.love_style) ? profile.love_style : [],
      pets: Array.isArray(profile.pets) ? profile.pets : [],
      social_media: profile.social_media || undefined,
      imageCaptions: previewImageCaptions,
    };
  }, [profile, previewImages, previewImageCaptions]);

  // Renders inline (same as the premium-upgrade screen above) rather than as a
  // full-screen overlay, so it stays inside MainApp's normal header/bottom-nav
  // shell and scrolls the same way every other tab does, instead of covering
  // the whole viewport in its own isolated modal.
  if (showProfilePreview && previewMatch) {
    return (
      <div className={`h-full w-full ${previewClosing ? 'dl-preview-out' : 'dl-preview-in'}`}>
        <ProfilePreviewModal
          profile={previewMatch}
          images={previewImages}
          onClose={closePreviewAnimated}
          onBack={closePreviewAnimated}
          onPhotoUpdated={onProfileUpdate}
          onPendingCropChange={(hasPending) => { hasPendingCropRef.current = hasPending; }}
        />
      </div>
    );
  }

  // Safety check for required data
  if (!currentUser) {
    return (
      <div className="h-full w-full bg-black flex items-center justify-center" style={{ minHeight: '100%' }}>
        <div className="text-center">
          <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-pink-500 mx-auto mb-4"></div>
          <p className="text-white/60">{t('common.loading')}</p>
        </div>
      </div>
    );
  }

  return (
    <>
      {/* The pull-to-refresh badge sits in the gap above the page, which moves down with the finger. */}
      {pullToRefresh.indicator}
      <div ref={pullToRefresh.contentRef} {...pullToRefresh.handlers}
         className={`h-full w-full bg-black overflow-x-hidden${returningFromPreview ? ' dl-preview-back' : ''}`}
         style={{ 
           touchAction: 'pan-y', // allow horizontal gestures (e.g. slider drags) to be handled by child controls
           userSelect: 'none',
           WebkitUserSelect: 'none',
           WebkitTouchCallout: 'none',
           minHeight: '100%',
           position: 'relative'
         }}> 
      {/* Fixed Header with Progress Bar - completely fixed below main header */}
      <div
        // Solid, no backdrop blur: behind a 95% black bar the blur was invisible, but it still made the browser
        // re-blur the content underneath on every scroll frame (costly on budget Android GPUs).
        className="sticky top-0 z-40 bg-black border-b border-white/[0.06]"
        style={{
          // Sticky (not fixed) so it is positioned by the browser relative to the
          // real content area that starts right below MainApp's header, which is a
          // normal flex child of variable height. The old fixed + clamp() offset was
          // a guess at that header's height and fell under it on devices whose
          // header rendered taller (e.g. Samsung tablets).
          paddingTop: '2px',
          width: '100%',
        }}
      
      >
  <div className="px-3 py-1.5">
          <div className="flex items-center justify-between gap-3 w-full">
            {/* Avatar + name + preview link */}
            <div className="flex items-center gap-2.5 min-w-0">
              {previewImages[0] ? (
                <div
                  style={{ width: 44, height: 44, minWidth: 44, minHeight: 44, position: 'relative', borderRadius: 9999, overflow: 'hidden', backgroundColor: '#171717' }}
                  className="shrink-0 ring-2 ring-pink-400/40"
                >
                  <CachedImage
                    loading="eager"
                    fetchPriority="high"
                    decoding="async"
                    src={getDetailImageUrl(previewImages[0])}
                    alt={profile?.first_name || 'Profile photo'}
                    style={{
                      position: 'absolute',
                      top: 0,
                      left: 0,
                      width: '100%',
                      height: '100%',
                      objectFit: 'cover',
                    }}
                  />
                </div>
              ) : (
                <div style={{ width: 44, height: 44, minWidth: 44, minHeight: 44 }} className="rounded-full bg-neutral-800 shrink-0" />
              )}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 5, marginTop: 4 }} className="min-w-0">
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, lineHeight: 1 }}>
                  <h2 style={{ margin: 0, lineHeight: 1 }} className="text-lg font-bold text-white truncate">{profile?.first_name || ''}</h2>
                  {showVerifiedBadge && (
                    <img loading="lazy" decoding="async" src="/images/verified.svg" alt="Verified" className="w-4 h-4 shrink-0" />
                  )}
                </div>
                {isOwnProfile && (
                  <div
                    role="button"
                    tabIndex={previewMatch ? 0 : -1}
                    aria-disabled={!previewMatch}
                    onClick={() => { if (previewMatch) setShowProfilePreview(true); }}
                    onKeyDown={(e) => {
                      if (previewMatch && (e.key === 'Enter' || e.key === ' ')) {
                        e.preventDefault();
                        setShowProfilePreview(true);
                      }
                    }}
                    style={{ height: 22, minHeight: 22, padding: '0 8px' }}
                    className={`dl-hit flex items-center gap-1 rounded-full bg-white/[0.06] text-white/85 text-[11px] leading-none whitespace-nowrap hover:bg-neutral-800 transition-colors shrink-0 cursor-pointer ${
                      previewMatch ? '' : 'opacity-50 pointer-events-none cursor-default'
                    }`}
                    aria-label="Preview my profile"
                  >
                    Preview <ChevronRight className="w-3 h-3" />
                  </div>
                )}
              </div>
            </div>

            {/* Circular icon actions */}
            <div className="flex items-center gap-2 shrink-0">
              {/* Only render the upsell once premium is positively known to be
                  false - `undefined` means "still resolving", and showing the
                  crown then made subscribers briefly think they weren't. */}
              {/* A paid member keeps the crown for as long as there is a plan to move up to (Silver weekly/monthly, Gold weekly):
                  one tap opens the Premium page, which lists only the switches they can make. Gold monthly has none, so no crown. */}
              {crownKind === 'switch' && (
                <Button variant="premium" size="iconSm"
                  onClick={() => openPremiumUpgrade({ plan: 'gold' })}
                  style={{ width: 36, height: 36, minWidth: 36, minHeight: 36, padding: 0, boxShadow: 'none' }}
                  className="rounded-full shadow-sm"
                  aria-label={profileTier.gold ? t('premium.plans.upgradeYourPlan', 'Upgrade your plan') : t('premium.plans.upgradeToGold', 'Upgrade to Gold')}
                >
                  <Crown className="w-4 h-4" />
                </Button>
              )}
              {/* a plan whose end date has passed (still inside the short entitlement grace) is over: the normal crown */}
              {crownKind === 'upgrade' && (
                <Button variant="premium" size="iconSm"
                  onClick={() => openPremiumUpgrade()}
                  style={{ width: 36, height: 36, minWidth: 36, minHeight: 36, padding: 0, boxShadow: 'none' }}
                  className="rounded-full shadow-sm"
                  aria-label={t('premium.upgradeToPremium', 'Upgrade to Premium')}
                >
                  <Crown className="w-4 h-4" />
                </Button>
              )}
              {/* Message button (own profile only) */}
              {isOwnProfile && (
                <div className="relative">
                  <Button variant="quiet" size="iconSm"
                    onClick={openProfileMessages}
                    style={{ width: 36, height: 36, minWidth: 36, minHeight: 36, padding: 0, boxShadow: 'none' }}
                    className="rounded-full bg-pink-500/[0.12] border-0 text-pink-200 hover:bg-pink-500/[0.18]"
                    aria-label="Open profile messages"
                  >
                    <MessageCircle className="w-4 h-4" />
                  </Button>
                  {broadcastUnreadCount > 0 && (
                    <span className="absolute -top-1 -right-1 min-w-[16px] h-[16px] px-1 rounded-full bg-pink-600 text-white text-[9px] flex items-center justify-center">
                      {broadcastUnreadCount}
                    </span>
                  )}
                </div>
              )}

              {/* Games button (own profile only) */}
              {isOwnProfile && (
                <Button variant="quiet" size="iconSm"
                  onClick={() => navigate('/games')}
                  style={{ width: 36, height: 36, minWidth: 36, minHeight: 36, padding: 0, boxShadow: 'none' }}
                  className="rounded-full bg-purple-500/[0.12] border-0 text-purple-200 hover:bg-purple-500/[0.18]"
                  aria-label="Play games"
                >
                  <Gamepad2 className="w-4 h-4" />
                </Button>
              )}
            </div>
          </div>

          {/* Profile completion progress bar (the face-check badge is the check next to the name above) */}
          <div className="mt-2">
            <div className="flex items-center gap-2">
              <div className="flex-1 h-1 bg-white/[0.08] rounded-full overflow-hidden">
                <div
                  className="h-1 transition-all duration-500 rounded-full bg-gradient-to-r from-pink-500 to-purple-500"
                  style={{ width: `${completion}%` }}
                />
              </div>
              <span className="text-xs font-semibold text-white min-w-[32px] text-right flex items-center justify-end gap-2">
                <span>{completion}%</span>
              </span>
            </div>

            {/* Profile completion notice */}
            {completion < 100 && missingFields.length > 0 && !hideProfileCompletion && (
              <div className="mt-3 rounded-xl px-3.5 py-2.5 relative border border-pink-400/[0.14] bg-gradient-to-r from-pink-500/[0.11] via-fuchsia-500/[0.07] to-purple-500/[0.10]">
                <button
                  className="dl-hit absolute top-1.5 right-3 text-white/45 hover:text-white/80 text-lg focus:outline-none"
                  aria-label="Dismiss profile completion"
                  onClick={() => setHideProfileCompletion(true)}
                >
                  ×
                </button>
                <div className="pr-8">
                  <h4 className="text-xs font-medium text-pink-200/80 mb-1">{t('profile.completeProfilePrompt')}</h4>
                  <ul className="text-sm text-white/85 space-y-0.5">
                    {missingFields.slice(0, 3).map((field, index) => (
                      <li key={index}>
                        {t(field)}
                      </li>
                    ))}
                    {missingFields.length > 3 && (
                      <li className="text-white/50">
                        +{missingFields.length - 3} {t('profile.moreItems')}
                      </li>
                    )}
                  </ul>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Scrollable Content - the toolbar above is sticky (in flow), so no
          manual top offset is needed any more on any device. */}
      <div
        className="max-w-4xl mx-auto p-4 pt-4 space-y-8 overflow-x-hidden w-full"
        style={{
          // Clears the two stacked fixed headers above (MainApp's + this page's own),
          // both of which grow with env(safe-area-inset-top) - this needs to grow with
          // it too instead of a single flat guess, or content sits under the headers
          // on devices with a bigger inset (Dynamic Island, etc). The md: bump lives in
          // the .top-pad-clear-headers class (index.css) to match the toolbar's own
          // md: top offset above, so content never sits under the toolbar on tablets.
          //
          // Bottom padding is a flat 10px on every platform - MainApp's bottom nav
          // is already a real flex sibling of this scrollable content box (not an
          // overlay), so the box structurally can't extend past the nav's top edge
          // in the first place. The old platform branch (a much larger clamp() on
          // native vs 30px on web) was clearing space that was already reserved by
          // that layout, and relied on Capacitor.getPlatform() - which only reports
          // 'ios'/'android' inside the actual native app shell, not a mobile browser
          // on those devices, so testing via Safari/Chrome silently got the "web"
          // value regardless of the real platform.
          paddingBottom: '10px',
        }}
      >
        <div className="w-full max-w-full overflow-hidden">
          <div className="flex flex-col items-center gap-2 mb-2">
            <ProfileSummaryCard currentUser={currentUser} />
            {/* Show report button for other users' profiles only */}
            {currentUser?.id && profile?.id && currentUser.id !== profile.id && (
              <ReportButton
                reporterId={currentUser.id}
                reportedUserId={profile.id}
                contentType="profile"
                contentId={profile.id}
                className="mt-2"
              />
            )}
          </div>

          {isOwnProfile && (
            <Dialog open={isProfileMessagesOpen} onOpenChange={setIsProfileMessagesOpen}>
              <DialogContent className="sm:max-w-[550px] max-h-[85dvh] p-0 gap-0 overflow-hidden bg-black border-pink-500/30">
                <DialogHeader className="px-6 py-4 border-b border-pink-500/20 bg-gradient-to-r from-pink-950/40 to-purple-950/40">
                  <DialogTitle className="text-xl font-semibold text-white flex items-center gap-2">
                    <MessageCircle className="w-5 h-5 text-pink-400" />
                    {t('profile.updatesTitle', 'Profile Updates')}
                  </DialogTitle>
                </DialogHeader>

                <div className="px-6 py-4 overflow-y-auto" style={{ maxHeight: 'calc(85dvh - 80px)' }}>
                  {isLoadingBroadcastMessages ? (
                    <div className="flex items-center justify-center py-12">
                      <div className="text-center">
                        <div className="animate-spin rounded-full h-10 w-10 border-b-2 border-pink-500 mx-auto mb-3"></div>
                        <p className="text-sm text-white/60">{t('profile.loadingUpdates', 'Loading updates...')}</p>
                      </div>
                    </div>
                  ) : broadcastMessages.length === 0 ? (
                    <div className="flex flex-col items-center justify-center py-16">
                      <div className="w-20 h-20 bg-gradient-to-br from-green-900/40 to-emerald-900/40 rounded-full flex items-center justify-center mb-4">
                        <span className="text-4xl">😊</span>
                      </div>
                      <p className="text-xl font-semibold text-white mb-2">{t('profile.allCaughtUp', 'All caught up')}</p>
                      <p className="text-sm text-white/60">{t('profile.noNewUpdates', 'No new updates right now.')}</p>
                    </div>
                  ) : (
                    <div className="space-y-3">
                      {broadcastMessages.map((msg) => {
                        const isExpanded = expandedMessageIds.has(msg.recipient_id);
                        const isUnread = !msg.profile_read_at;
                        
                        return (
                          <div 
                            key={msg.recipient_id} 
                            className={`border-2 rounded-xl transition-all duration-200 shadow-sm hover:shadow-md ${
                              isUnread
                                ? 'border-pink-400/70 bg-gradient-to-br from-pink-950/40 to-purple-950/40'
                                : 'border-pink-500/20 bg-black hover:border-pink-500/40'
                            }`}
                          >
                            {/* Message Header - Clickable */}
                            <div
                              className="flex items-start justify-between p-4 cursor-pointer"
                              onClick={() => toggleMessageExpanded(msg.recipient_id)}
                            >
                              <div className="flex-1 min-w-0 pr-3">
                                <div className="flex items-center gap-2 mb-1.5">
                                  <h3 className={`text-base truncate ${isUnread ? 'font-bold text-white' : 'font-semibold text-white/80'}`}>
                                    {msg.title}
                                  </h3>
                                  {isUnread && (
                                    <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold bg-gradient-to-r from-pink-500 to-purple-600 text-white shadow-sm">
                                      New
                                    </span>
                                  )}
                                </div>
                                <p className={`text-xs ${isUnread ? 'font-semibold text-pink-300' : 'text-white/60'}`}>
                                  {new Date(msg.sent_at || msg.created_at).toLocaleDateString('en-US', {
                                    year: 'numeric',
                                    month: 'short',
                                    day: 'numeric',
                                    hour: '2-digit',
                                    minute: '2-digit'
                                  })}
                                </p>
                              </div>
                              <ChevronDown
                                className={`w-5 h-5 flex-shrink-0 transition-all duration-300 ${
                                  isUnread ? 'text-pink-400' : 'text-white/40'
                                } ${isExpanded ? 'transform rotate-180' : ''}`}
                              />
                            </div>

                            {/* Expanded Message Body */}
                            {isExpanded && (
                              <div className="px-4 pb-4 border-t border-pink-500/20">
                                <div className="mt-4 text-sm text-white whitespace-pre-wrap leading-relaxed bg-black/60 rounded-lg p-4 border border-pink-500/20">
                                  {msg.message}
                                </div>
                                <div className="mt-4 flex justify-end">
                                  <Button variant="dangerSoft" size="sm"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      deleteBroadcastMessage(msg.recipient_id);
                                    }}
                                  >
                                    <Trash2 className="w-4 h-4 mr-2" />
                                    Delete Message
                                  </Button>
                                </div>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </DialogContent>
            </Dialog>
          )}

          <ProfileBasicsChips editedProfile={editedProfile} onOpenSection={toggleSection} />

          {/* Photos: always open, no edit/collapse controls (photos save as you go; hold a photo to reorder).
              Header: the verified badge after the title; on the right, Verify (until verified) and the count -
              tapping the count adds a photo. */}
          <CollapsibleSection
            title={t('profile.photos')}
            accent={SECTION_ACCENTS.photos}
            icon={Camera}
            isOpen
            onToggle={() => {}}
            className="mt-3"
            hideChevron
            titleAdornment={photosVerified ? (
              <img src="/images/verified.svg" alt="Verified" title="Verified" className="h-[18px] w-[18px] shrink-0" decoding="async" />
            ) : null}
            headerRight={
              <div className="flex items-center gap-2">
                {!photosVerified && (
                  <button
                    type="button"
                    onClick={(e) => { e.stopPropagation(); setPhotoVerifyRequest((n) => n + 1); }}
                    className="relative flex h-6 min-h-0 items-center gap-1 rounded-full px-2.5 text-[11px] font-semibold text-white after:absolute after:-inset-2.5 after:content-['']"
                    style={{ backgroundImage: 'linear-gradient(to right, #9333ea, #db2777)' }}
                  >
                    <Camera className="h-3 w-3" aria-hidden="true" />
                    {t('profile.verify', 'Verify')}
                  </button>
                )}
                <button
                  type="button"
                  disabled={photoCount.count >= photoCount.max}
                  onClick={(e) => { e.stopPropagation(); (document.getElementById('image_upload') as HTMLInputElement | null)?.click(); }}
                  aria-label={t('profile.addPhotoCount', { count: photoCount.count, max: photoCount.max, defaultValue: 'Add a photo ({{count}} of {{max}})' })}
                  className="relative flex h-8 min-h-0 items-center gap-1.5 rounded-full bg-white/[0.06] px-2.5 text-[13px] font-semibold tabular-nums text-white/85 after:absolute after:-inset-1.5 after:content-[''] active:bg-white/10 disabled:opacity-60"
                >
                  <Upload className="h-3.5 w-3.5 text-pink-400" aria-hidden="true" />
                  {photoCount.count}/{photoCount.max}
                </button>
              </div>
            }
          >
            <ImageManagement
              currentUser={currentUser}
              profile={profile}
              onProfileUpdate={onProfileUpdate}
              isEditing={isEditing}
              onCountChange={onPhotoCount}
              verifyRequest={photoVerifyRequest}
            />
          </CollapsibleSection>

          <CollapsibleSection
            title={sectionTitle('profile.basicInfo', 'Basic info')}
            isOpen={showBasicInfoSection}
            onToggle={() => toggleSection('basicInfo')}
            id="section-basicInfo"
            accent={SECTION_ACCENTS.basicInfo}
            icon={UserRound}
            className="mt-3"
            showEditButton
            isEditing={isEditing}
            isSaving={isSaving}
            onEdit={() => setIsEditing(true)}
            onSave={handleSave}
            onCancel={handleCancel}
          >
            <BasicInfoSection
              editedProfile={editedProfile}
              isEditing={isEditing}
              onInputChange={handleInputChange}
            />
          </CollapsibleSection>
          <CollapsibleSection
            title={sectionTitle('profile.advertisement', 'Advertisement')}
            isOpen={showAdvertisementSection}
            onToggle={() => toggleSection('advertisement')}
            id="section-advertisement"
            accent={SECTION_ACCENTS.advertisement}
            icon={Megaphone}
            className="mt-3"
          >
            <AdvertisementSection
              currentUser={currentUser}
              startWithForm={advertiseFormSignal > 0}
            />
          </CollapsibleSection>
          <CollapsibleSection
            title={t('profile.preferences')}
            isOpen={showLocationSection}
            onToggle={() => toggleSection('location')}
            id="section-location"
            accent={SECTION_ACCENTS.location}
            icon={SlidersHorizontal}
            className="mt-3"
            showEditButton
            isEditing={isEditing}
            isSaving={isSaving}
            onEdit={() => setIsEditing(true)}
            onSave={handleSave}
            onCancel={handleCancel}
          >
            <LocationSection 
              editedProfile={editedProfile} 
              isEditing={isEditing} 
              onInputChange={handleInputChange}
              onLocationChange={handleLocationChange}
              onDistanceChange={handleDistanceChange}
              onSelectChange={handleSelectChange}
              onAgeRangeChange={handleAgeRangeChange}
              isPremium={isPremium}
              userId={currentUser?.id}
              onUnlockedCountriesChange={(countries) => {
                setEditedProfile(prev => ({ ...prev, unlocked_countries: countries }));
                onProfileUpdate();
              }}
              onUpgradeClick={() => openPremiumUpgrade()}
            />
          </CollapsibleSection>
          <CollapsibleSection
            title={t('profile.lifestyle')}
            isOpen={showLifestyleSection}
            onToggle={() => toggleSection('lifestyle')}
            id="section-lifestyle"
            accent={SECTION_ACCENTS.lifestyle}
            icon={Leaf}
            className="mt-3"
            showEditButton
            isEditing={isEditing}
            isSaving={isSaving}
            onEdit={() => setIsEditing(true)}
            onSave={handleSave}
            onCancel={handleCancel}
          >
            <LifestyleSection
              editedProfile={editedProfile}
              isEditing={isEditing}
              onSelectChange={handleSelectChange}
              onFamilyPlansToggle={(value) => handleSingleToggleChange('family_plans', value)}
            />
          </CollapsibleSection>
          <CollapsibleSection
            title={sectionTitle('profile.workEducation', 'Work & education')}
            isOpen={showWorkEducationSection}
            onToggle={() => toggleSection('workEducation')}
            id="section-workEducation"
            accent={SECTION_ACCENTS.workEducation}
            icon={Briefcase}
            className="mt-3"
            showEditButton
            isEditing={isEditing}
            isSaving={isSaving}
            onEdit={() => setIsEditing(true)}
            onSave={handleSave}
            onCancel={handleCancel}
          >
            <WorkEducationSection 
              editedProfile={editedProfile} 
              isEditing={isEditing} 
              onInputChange={handleInputChange} 
            />
          </CollapsibleSection>
          <CollapsibleSection
            title={sectionTitle('aboutMe.title', 'More about me')}
            isOpen={showAboutMeSection}
            onToggle={() => toggleSection('aboutMe')}
            id="section-aboutMe"
            accent={SECTION_ACCENTS.aboutMe}
            icon={UserRound}
            className="mt-3"
            showEditButton
            isEditing={isEditing}
            isSaving={isSaving}
            onEdit={() => setIsEditing(true)}
            onSave={handleSave}
            onCancel={handleCancel}
          >
            <AboutMeSection
              editedProfile={editedProfile}
              isEditing={isEditing}
              onAboutChange={handleAboutChange}
            />
          </CollapsibleSection>
          <CollapsibleSection
            title={t('profile.personality')}
            isOpen={showPersonalitySection}
            onToggle={() => toggleSection('personality')}
            id="section-personality"
            accent={SECTION_ACCENTS.personality}
            icon={Smile}
            className="mt-3"
            showEditButton
            isEditing={isEditing}
            isSaving={isSaving}
            onEdit={() => setIsEditing(true)}
            onSave={handleSave}
            onCancel={handleCancel}
          >
            <PersonalitySection
              editedProfile={editedProfile}
              isEditing={isEditing}
              onSliderChange={handleSliderChange}
              onCommunicationStyleToggle={(value) => handleArrayToggleChange('communication_style', value)}
              onLoveStyleToggle={(value) => handleArrayToggleChange('love_style', value)}
            />
          </CollapsibleSection>

          <CollapsibleSection
            title={sectionTitle('profile.languages', 'Languages')}
            isOpen={showLanguagesSection}
            onToggle={() => toggleSection('languages')}
            id="section-languages"
            accent={SECTION_ACCENTS.languages}
            icon={Languages}
            className="mt-3"
            showEditButton
            isEditing={isEditing}
            isSaving={isSaving}
            onEdit={() => setIsEditing(true)}
            onSave={handleSave}
            onCancel={handleCancel}
          >
            <LanguagesSection
              editedProfile={editedProfile}
              isEditing={isEditing}
              onToggleLanguage={(value) => handleArrayToggleChange('languages', value)}
            />
          </CollapsibleSection>

          <CollapsibleSection
            title={sectionTitle('profile.pets', 'Pets')}
            isOpen={showPetsSection}
            onToggle={() => toggleSection('pets')}
            id="section-pets"
            accent={SECTION_ACCENTS.pets}
            icon={PawPrint}
            className="mt-3"
            showEditButton
            isEditing={isEditing}
            isSaving={isSaving}
            onEdit={() => setIsEditing(true)}
            onSave={handleSave}
            onCancel={handleCancel}
          >
            <PetsSection
              editedProfile={editedProfile}
              isEditing={isEditing}
              onTogglePet={(value) => handleArrayToggleChange('pets', value)}
            />
          </CollapsibleSection>

          <CollapsibleSection
            title={sectionTitle('profile.socialMedia', 'Social media')}
            isOpen={showSocialMediaSection}
            onToggle={() => toggleSection('socialMedia')}
            id="section-socialMedia"
            accent={SECTION_ACCENTS.socialMedia}
            icon={Share2}
            className="mt-3"
            showEditButton
            isEditing={isEditing}
            isSaving={isSaving}
            onEdit={() => setIsEditing(true)}
            onSave={handleSave}
            onCancel={handleCancel}
          >
            <SocialMediaSection
              editedProfile={editedProfile}
              isEditing={isEditing}
              onToggleSocialMedia={(value) => handleSingleToggleChange('social_media', value)}
            />
          </CollapsibleSection>
          <CollapsibleSection
            title={sectionTitle('prompts.title', 'Prompts')}
            isOpen={showFunQuestionsSection}
            onToggle={() => toggleSection('funQuestions')}
            id="section-funQuestions"
            accent={SECTION_ACCENTS.funQuestions}
            icon={Lightbulb}
            className="mt-3"
            headerRight={<span className="text-xs tabular-nums text-white/55">{getPromptAnswers(editedProfile).length}/{MAX_PROMPTS}</span>}
            showEditButton
            isEditing={isEditing}
            isSaving={isSaving}
            onEdit={() => setIsEditing(true)}
            onSave={handleSave}
            onCancel={handleCancel}
          >
            <PromptsSection
              editedProfile={editedProfile}
              isEditing={isEditing}
              onPromptsChange={handlePromptsChange}
            />
          </CollapsibleSection>
          <CollapsibleSection
            title={t('profile.interests')}
            isOpen={showInterestsSection}
            onToggle={() => toggleSection('interests')}
            id="section-interests"
            accent={SECTION_ACCENTS.interests}
            icon={Sparkles}
            className="mt-3"
            showEditButton
            isEditing={isEditing}
            isSaving={isSaving}
            onEdit={() => setIsEditing(true)}
            onSave={handleSave}
            onCancel={handleCancel}
          >
            <InterestsSection
              editedProfile={editedProfile}
              profile={profile}
              isEditing={isEditing}
              onInterestsChange={handleInterestsChange}
            />
          </CollapsibleSection>
          <CollapsibleSection
            title={t('profile.favorites')}
            isOpen={showFavoritesSection}
            onToggle={() => toggleSection('favorites')}
            id="section-favorites"
            accent={SECTION_ACCENTS.favorites}
            icon={Star}
            className="mt-3"
            showEditButton
            isEditing={isEditing}
            isSaving={isSaving}
            onEdit={() => setIsEditing(true)}
            onSave={handleSave}
            onCancel={handleCancel}
          >
            <FavoritesSection
              editedProfile={editedProfile}
              profile={profile}
              isEditing={isEditing}
              onFavoritesChange={handleFavoritesChange}
            />
            <div className="mt-4 border-t border-white/10 pt-4">
              <ProfileVibeSection
                editedProfile={editedProfile}
                profile={profile}
                isEditing={isEditing}
                onFavoritesChange={handleFavoritesChange}
              />
            </div>
          </CollapsibleSection>
          <CollapsibleSection
            title={sectionTitle('profile.adinkra', 'Cultural signs')}
            isOpen={showAdinkraSection}
            onToggle={() => toggleSection('adinkra')}
            id="section-adinkra"
            accent={SECTION_ACCENTS.adinkra}
            icon={Shapes}
            className="mt-3"
            showEditButton
            isEditing={isEditing}
            isSaving={isSaving}
            onEdit={() => setIsEditing(true)}
            onSave={handleSave}
            onCancel={handleCancel}
          >
            <AdinkraSection 
              editedProfile={editedProfile} 
              profile={profile} 
              isEditing={isEditing} 
              onAdinkraChange={handleAdinkraChange} 
            />
          </CollapsibleSection>
          <CollapsibleSection
            title={sectionTitle('profile.accountActions', 'Account')}
            isOpen={showAccountActionsSection}
            onToggle={() => toggleSection('accountActions')}
            id="section-accountActions"
            accent={SECTION_ACCENTS.accountActions}
            icon={Settings2}
            className="mt-3"
          >
            {/* Account reads top to bottom: Rating, Notifications, Language, subscription notices, Manage account, Log out
                (AccountActions owns the order). Log out is the last item; terms/privacy links stay hidden. */}
            <AccountActions
              currentUser={currentUser} 
              hideLogoutTermsPrivacy={true} // Hides the terms/privacy links only
              onLogout={onLogout}
              preferredLanguage={editedProfile.preferred_language}
              onLanguageChange={handleLanguageChange}
            />
          </CollapsibleSection>
          <SocialLinks />
        </div>
      </div>
    </div>
    </>
  );
};

export default React.memo(ProfilePage);
 
import React, { useState, useEffect, useLayoutEffect, Suspense, lazy } from 'react';
import { hideLaunchSplash } from '@/utils/launchSplash';
import WelcomeScreen from '@/components/WelcomeScreen';
import AuthDialog from '@/components/AuthDialog';
import ErrorBoundary from '@/components/ErrorBoundary';
import HoppingLogo from '@/components/HoppingLogo';
import { useToast } from '@/hooks/use-toast';
import { supabase } from '@/integrations/supabase/client';
import { preloadPricingConfig } from '@/hooks/usePricingConfig';
import { preloadExchangeRates } from '@/services/exchangeRateService';
import { enablePrivacyScreen, disablePrivacyScreen } from '@/utils/privacyScreenBridge';
import { FORM_PAGE_BG } from '@/components/forms/formTheme';
import OnboardingTransition from '@/components/forms/OnboardingTransition';
import HandoffWelcome from '@/components/HandoffWelcome';
import { HANDOFF_MAX_MS, handoffLeaveDelay } from '@/utils/handoff';
import { useBackClose } from '@/utils/backStack';
import { onAppContentReady, resetAppContentReady } from '@/utils/appContentReady';

// Lazy load AdminPage (54KB) - only loads when admin features are accessed
const LazyAdminPage = lazy(() => import('@/components/AdminPage'));
const ProfileCompletionPage = lazy(() => import('@/components/ProfileCompletionPage'));
const TermsAcceptance = lazy(() => import('@/components/TermsAcceptance'));
const MainApp = lazy(() => import('@/components/MainApp'));
const TermsOfService = lazy(() => import('@/components/TermsOfService'));
const PrivacyPolicy = lazy(() => import('@/components/PrivacyPolicy'));
// RegistrationForm/AboutUs used to load eagerly as part of the very first
// bundle, on every cold start, for every user, even though none of them are
// needed until the user actually taps past the welcome screen. Only
// WelcomeScreen (the one screen genuinely needed instantly) and the tiny
// AuthDialog shell stay eager (the email form itself is lazy inside it).
const RegistrationForm = lazy(() => import('@/components/RegistrationForm'));
const AboutUs = lazy(() => import('@/components/AboutUs'));

// Loading component for lazy-loaded pages - minimal spinner
const PageLoader = () => null;

const Index = ({
  user,
  isAuthenticated,
}: {
  user: ({
    id: string;
    email?: string | null;
    app_metadata?: { provider?: string };
    user_metadata?: Record<string, unknown>;
  } & Record<string, unknown>) | null;
  isAuthenticated: boolean;
}) => {
  const [currentView, setCurrentView] = useState<'welcome' | 'register' | 'profile-completion' | 'terms-acceptance' | 'app' | 'admin' | 'about' | 'terms' | 'privacy'>(
    isAuthenticated ? 'app' : 'welcome'
  );
  // Starts true, matching currentView above, for an already-authenticated
  // cold start: the effect below always sets this true anyway for that same
  // case (to run checkUserTypeAndRedirect), but effects only run AFTER the
  // first paint - so starting this false meant the real app tree (MainApp)
  // painted once, then got swapped out for the loading screen a moment
  // later, then swapped back in again once redirect-checking finished. That
  // extra flash of real content sandwiched between two loading screens was
  // one of the "blinks" on cold start. Starting already-loading here means
  // the loading screen is what actually paints first, with no flash of the
  // app in between.
  const [loading, setLoading] = useState(isAuthenticated);
  const [showAuthDialog, setShowAuthDialog] = useState(false);
  const { toast } = useToast();
  const didRouteRef = React.useRef(false);
  // Registration creates the auth account (via supabase.auth.signUp) BEFORE
  // it's actually done - it still has profile fields to save and, above all,
  // photos to upload. But signUp() firing a SIGNED_IN event is exactly what
  // the auto-route effect below reacts to, and a DB trigger creates a full
  // `profiles` row (with terms_accepted defaulting false) in the very same
  // signUp transaction - so that effect would see a real, terms-not-accepted
  // profile the instant signUp resolves and immediately switch the whole app
  // to 'terms-acceptance', unmounting RegistrationForm mid-photo-upload. The
  // rest of its submit handler keeps running in the background regardless
  // (unmounting doesn't cancel an in-flight async function), which is why
  // photos trickled in unpredictably instead of all landing together - the
  // user was already on a different screen while they were still uploading.
  // RegistrationForm flips this on the moment signUp succeeds and off right
  // before it calls onSubmit, so this effect defers to it for that window
  // instead of racing it. The timeout is a failsafe in case that flow is
  // ever abandoned mid-way (crash, force-quit) so auto-routing can't get
  // stuck off forever.
  const suppressAutoRouteRef = React.useRef(false);
  const suppressAutoRouteTimeoutRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const setRegistrationInProgress = React.useCallback((inProgress: boolean) => {
    suppressAutoRouteRef.current = inProgress;
    if (suppressAutoRouteTimeoutRef.current) {
      clearTimeout(suppressAutoRouteTimeoutRef.current);
      suppressAutoRouteTimeoutRef.current = null;
    }
    if (inProgress) {
      suppressAutoRouteTimeoutRef.current = setTimeout(() => {
        suppressAutoRouteRef.current = false;
        suppressAutoRouteTimeoutRef.current = null;
      }, 60_000);
    }
  }, []);

  const setViewIfChanged = React.useCallback((nextView: typeof currentView) => {
    setCurrentView((prev) => (prev === nextView ? prev : nextView));
  }, []);

  const checkUserTypeAndRedirect = React.useCallback(async (userId: string) => {
    try {
      // Fast-path: check sessionStorage for OAuth profile first
      let profile: (Record<string, unknown> & {
        is_admin?: boolean;
        account_status?: string;
        terms_accepted?: boolean;
      }) | null = null;

      try {
        if (typeof window !== 'undefined') {
          const raw = sessionStorage.getItem('oauth_profile');
          if (raw) {
            profile = JSON.parse(raw);
            try { sessionStorage.removeItem('oauth_profile'); } catch { /* ignore storage cleanup errors */ }
          }
        }
      } catch {
        // ignore profile cache parsing/storage errors and continue with DB fetch
      }

      if (!profile) {
        // Single fast query with retry logic built-in
        const result = await supabase
          .from('profiles')
          .select('is_admin, account_status, first_name, last_name, date_of_birth, country, city, gender, preference, relationship_intent, occupation, industry, education_level, terms_accepted')
          .eq('id', userId)
          .maybeSingle();
        profile = result.data;
        
        // If no profile found, send authenticated user to profile completion.
        // This avoids race/provider edge-cases where OAuth metadata is delayed.
        if (!profile) {
          setLoading(false);
          setViewIfChanged('profile-completion');
          return;
        }
      }

      // Check account status
      if (profile.account_status === 'blocked') {
        await supabase.auth.signOut();
        toast({
          title: "Account suspended",
          description: "Your account has been suspended. If you think this is a mistake, contact support.",
          variant: "destructive",
        });
        setViewIfChanged('welcome');
        setLoading(false);
        return;
      }

      if (profile.account_status === 'on_hold') {
        await supabase.auth.signOut();
        toast({
          title: "Account on hold",
          description: "Your account is on hold for now. Please contact support.",
          variant: "destructive",
        });
        setViewIfChanged('welcome');
        setLoading(false);
        return;
      }

      // Check if profile is incomplete (missing required fields)
      // Only redirect to profile completion for OAuth users (Google)
      // Manual registration users get basic profiles and can update later
      const requiredFields = ['first_name', 'last_name', 'date_of_birth', 'country', 'city', 'gender', 'preference', 'relationship_intent', 'occupation', 'industry', 'education_level'];
      const isIncomplete = requiredFields.some(field => !profile[field]);

      // Check if this is an OAuth user by looking at the auth provider
      const provider = user?.app_metadata?.provider;
      const isOAuthUser = provider === 'google' || provider === 'apple';

      // For OAuth users with incomplete profiles, redirect to profile completion
      // ProfileCompletionPage will handle showing terms acceptance after completion
      if (isIncomplete && isOAuthUser) {
        setViewIfChanged('profile-completion');
        setLoading(false);
        return;
      }

      // For complete profiles, check if user has accepted terms
      if (!profile.terms_accepted) {
        setViewIfChanged('terms-acceptance');
        setLoading(false);
        return;
      }

      // Redirect based on user type
      if (profile?.is_admin) {
        setViewIfChanged('admin');
      } else {
        setViewIfChanged('app');
      }
    } catch (error) {
      console.error('Error checking user type:', error);
      // If we're authenticated but offline / profile fetch fails, do NOT force logout.
      // Keep the user in the app to avoid the "logged out" flash/offline-stuck behavior.
      if (isAuthenticated) {
        setViewIfChanged('app');
      } else {
        setViewIfChanged('welcome');
      }
    } finally {
      setLoading(false);
    }
  }, [isAuthenticated, setViewIfChanged, toast, user?.app_metadata?.provider]);

  // Screenshot/recording protection tracks auth state directly, fired here
  // rather than waiting on MainApp (lazy-loaded, only mounts once routing +
  // a profile DB round-trip below have both finished) to mount and run its
  // own enable() effect. Real content was rendering and screenshot-able for
  // a real, user-visible stretch in that gap - this closes it as tight as
  // the JS side can. MainApp keeps its own enable/disable-on-mount/unmount
  // effect too, as a harmless (idempotent) defensive backup.
  useLayoutEffect(() => {
    if (isAuthenticated && user) {
      void enablePrivacyScreen();
    } else {
      void disablePrivacyScreen();
    }
  }, [isAuthenticated, user]);

  // React to global auth state (single source of truth lives in AppWrapper)
  useEffect(() => {
    if (!isAuthenticated || !user) {
      setLoading(false);
      setViewIfChanged('welcome');
      didRouteRef.current = false;
      return;
    }

    if (didRouteRef.current) return;
    if (suppressAutoRouteRef.current) return;
    didRouteRef.current = true;

    // If user is authenticated, run app-specific profile routing
    setLoading(true);
    preloadPricingConfig(user.id);
    preloadExchangeRates(); // Preload exchange rates for currency conversion
    checkUserTypeAndRedirect(user.id);
  }, [checkUserTypeAndRedirect, isAuthenticated, setViewIfChanged, user]);

  // While someone is signing up / completing their profile / reading the
  // terms, fetch the code for the screens that come next, so each hand-off
  // (form -> terms -> Discover) renders immediately instead of waiting on a
  // chunk download behind a blank frame.
  useEffect(() => {
    if (currentView !== 'register' && currentView !== 'profile-completion' && currentView !== 'terms-acceptance') return;
    const warm = () => {
      void import('@/components/TermsAcceptance');
      void import('@/components/MainApp');
    };
    const w = window as Window & { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number; cancelIdleCallback?: (id: number) => void };
    if (w.requestIdleCallback) {
      const id = w.requestIdleCallback(warm, { timeout: 2000 });
      return () => w.cancelIdleCallback?.(id);
    }
    const id = window.setTimeout(warm, 600);
    return () => window.clearTimeout(id);
  }, [currentView]);
  const handleShowRegister = () => {
    setCurrentView('register');
  };

  const handleBackToLogin = () => {
    setCurrentView('welcome');
  };

  const handleBackToWelcome = () => {
    setCurrentView('welcome');
  };

  const handleShowAbout = () => {
    setCurrentView('about');
  };

  const handleShowTerms = () => {
    setCurrentView('terms');
  };

  const handleShowPrivacy = () => {
    setCurrentView('privacy');
  };

  const handleManualLogin = () => {
    setShowAuthDialog(true);
  };

  const handleAuthDialogToggle = () => {
    // Close the dialog and navigate to registration page
    setShowAuthDialog(false);
    setCurrentView('register');
  };
  // Shortest possible registration: essentials only
  const handleRegister = async (formData: unknown) => {
    // Registration passes user directly - use it immediately
    if (typeof formData === 'object' && formData && 'user' in formData) {
      setCurrentView('terms-acceptance');
      return;
    }
    
    // Fallback: if auth is already established, proceed
    if (isAuthenticated && user) {
      setCurrentView('terms-acceptance');
    }
  };
  const handleLogout = async () => {
    // Remove push token before logging out
    if (user?.id) {
      const { removePushToken } = await import('@/services/pushNotifications');
      await removePushToken(user.id);
    }
    
    // Clear all IAP state to prevent it leaking to next logged-in user
    const { clearAllIapState } = await import('@/iap-google');
    clearAllIapState();
    
    await supabase.auth.signOut();

    // Clear the remembered "last active tab" so the next login/registration
    // always lands on Discover instead of wherever this account happened to
    // leave off - it was only ever meant to survive a trip to the mini-games
    // and back, not a full logout.
    try {
      sessionStorage.removeItem('mainapp_active_tab');
    } catch {
      // ignore
    }

    // Reset the routing ref so re-auth can properly route again
    didRouteRef.current = false;
    setCurrentView('welcome');
  };

  // Android hardware Back from the state-based info views returns to Welcome
  // instead of leaving the app (they aren't routes, so history can't do it).
  useBackClose(
    currentView === 'about' || currentView === 'terms' || currentView === 'privacy',
    handleBackToWelcome,
    { escape: false }
  );
  // Back on the sign-up screen goes to Welcome - unless the account is being
  // created right now (photos uploading), when Back is swallowed rather than
  // abandoning a half-finished registration. Steps inside the wizard register
  // their own handler on top of this one.
  useBackClose(
    currentView === 'register',
    () => {
      if (suppressAutoRouteRef.current) return;
      handleBackToLogin();
    },
    { escape: false }
  );

  // Hand-off from sign-up/terms into the app: keep the branded "Getting
  // Discover ready" screen up until the first tab's content is actually ready
  // (not just until the MainApp chunk has loaded), then fade it out. A normal
  // cold start keeps its existing fallback. `max` is a failsafe so the screen
  // can never get stuck.
  const [handoffPhase, setHandoffPhase] = useState<'off' | 'on' | 'leaving'>('off');
  // First name for the "Welcome, {name}" moment (from the terms screen / profile).
  const [handoffName, setHandoffName] = useState<string | null>(null);
  const [handoffContinued, setHandoffContinued] = useState(false);

  // The welcome moment is held just long enough to register (HANDOFF_MIN_MS) and then only
  // until Discover's first content is ready; HANDOFF_MAX_MS is the failsafe, after which the
  // app shows its own card-shaped skeleton (never an empty screen) instead of waiting longer.
  const handleTermsAccept = (info?: { firstName?: string | null; continued?: boolean }) => {
    resetAppContentReady();
    setHandoffName(info?.firstName?.trim() || null);
    setHandoffContinued(info?.continued === true);
    setHandoffPhase('on');
    setCurrentView('app');
  };

  useEffect(() => {
    if (handoffPhase !== 'on') return undefined;
    const startedAt = Date.now();
    let settle: ReturnType<typeof setTimeout> | undefined;
    const leave = () => {
      // Honour the minimum, plus one short beat so the first content frame has painted underneath.
      const wait = handoffLeaveDelay(startedAt, Date.now());
      settle = setTimeout(() => setHandoffPhase('leaving'), wait);
    };
    const unsubscribe = onAppContentReady(leave);
    const max = setTimeout(() => setHandoffPhase('leaving'), HANDOFF_MAX_MS);
    return () => {
      unsubscribe();
      clearTimeout(max);
      if (settle) clearTimeout(settle);
    };
  }, [handoffPhase]);

  useEffect(() => {
    if (handoffPhase !== 'leaving') return undefined;
    const id = setTimeout(() => setHandoffPhase('off'), 300);
    return () => clearTimeout(id);
  }, [handoffPhase]);

  // Launch splash: the app view dismisses it itself (DripCheck's first photo / MainApp); every other first
  // screen here (welcome, sign-up, profile completion, terms...) is ready as soon as it renders.
  useEffect(() => {
    if (!loading && currentView !== 'app') hideLaunchSplash();
  }, [loading, currentView]);

  if (loading) {
    return (
      <div className="w-full h-screen flex flex-col items-center justify-center gap-4 bg-gradient-to-br from-[#33042e] via-[#6a0a58] to-[#8f12e6]">
        <HoppingLogo size={68} />
      </div>
    );
  }
  
  return (
    <div className="w-full h-fill flex justify-center bg-transparent" style={{ margin: 0, padding: 0 }}>
      <div className="w-full h-fill" style={{ margin: 0, padding: 0 }}>

        {currentView === 'welcome' && (
          <>
            <WelcomeScreen
              onAbout={handleShowAbout}
              onTerms={handleShowTerms}
              onPrivacy={handleShowPrivacy}
              onManualLogin={handleManualLogin}
            />
            <AuthDialog
              open={showAuthDialog}
              onOpenChange={setShowAuthDialog}
              onToggle={handleAuthDialogToggle}
            />
          </>
        )}

        {currentView === 'about' && (
          <Suspense fallback={<PageLoader />}>
            <AboutUs onBack={handleBackToWelcome} />
          </Suspense>
        )}

        {currentView === 'terms' && (
          <Suspense fallback={<PageLoader />}>
            <TermsOfService onBack={handleBackToWelcome} />
          </Suspense>
        )}

        {currentView === 'privacy' && (
          <Suspense fallback={<PageLoader />}>
            <PrivacyPolicy onBack={handleBackToWelcome} />
          </Suspense>
        )}

        {currentView === 'register' && (
          // One solid background for the whole sign-up flow (no video/gradient
          // behind the form) - the form sets the colour itself, see formTheme.
          <div className="h-fill flex items-start justify-center overflow-y-auto relative" style={{ minHeight: '100dvh', background: FORM_PAGE_BG }}>
            <Suspense fallback={<PageLoader />}>
              <RegistrationForm
                onSubmit={handleRegister}
                onBackToLogin={handleBackToLogin}
                onRegistrationInProgressChange={setRegistrationInProgress}
              />
            </Suspense>
          </div>
        )}

        {currentView === 'profile-completion' && user && (
          <div className="h-fill flex items-start justify-center overflow-y-auto relative" style={{ minHeight: '100dvh', background: FORM_PAGE_BG }}>
            <Suspense fallback={<PageLoader />}>
              <ProfileCompletionPage onComplete={handleTermsAccept} />
            </Suspense>
          </div>
        )}

        {currentView === 'terms-acceptance' && user && (
          <Suspense fallback={<OnboardingTransition />}>
            <TermsAcceptance
              user={user}
              onAccept={handleTermsAccept}
            />
          </Suspense>
        )}

        {currentView === 'app' && user && (
          <ErrorBoundary>
            <Suspense fallback={handoffPhase !== 'off' ? null : <PageLoader />}>
              <MainApp user={user} onLogout={handleLogout} />
            </Suspense>
          </ErrorBoundary>
        )}

        {currentView === 'app' && user && handoffPhase !== 'off' && (
          // Above the app's own bottom nav (z-[99999]); fades out once Discover is ready.
          <div
            style={{
              position: 'fixed',
              inset: 0,
              zIndex: 100002,
              opacity: handoffPhase === 'leaving' ? 0 : 1,
              transition: 'opacity 260ms cubic-bezier(0.22, 1, 0.36, 1)',
              pointerEvents: handoffPhase === 'leaving' ? 'none' : 'auto',
            }}
          >
            <HandoffWelcome firstName={handoffName} continued={handoffContinued} />
          </div>
        )}

        {currentView === 'admin' && (
          <Suspense fallback={null}>
            <LazyAdminPage currentUser={user} onLogout={handleLogout} />
          </Suspense>
        )}
      </div>
    </div>
  );
};

export default Index;
 
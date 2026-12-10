import React, { useEffect, useState } from 'react';
import { useMemberTier } from '@/hooks/useGoldMember';
import { Switch } from '@/components/ui/switch';
import { useTranslation } from 'react-i18next';
import { Capacitor } from '@capacitor/core';
import { Browser } from '@capacitor/browser';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from '@/components/ui/alert-dialog';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { LogOut, AlertTriangle, Mail, Loader2, MessageCircle, ChevronDown, Settings2, Sparkles } from 'lucide-react';
import { supabase } from '@/integrations/supabase/client';
import { useToast } from '@/hooks/use-toast';
import RateUsCard from '@/rating/RateUsCard';
import LanguageSelector from '@/components/LanguageSelector';
import LiveChat from '@/components/LiveChat';
import { COMPANY } from '@/components/legal/legalInfo';

import { useEnhancedSubscription } from '@/hooks/useEnhancedSubscription';
import { useNavigate } from 'react-router-dom';

interface AccountActionsProps {
  currentUser: any;
  onLogout: () => void;
  onShowTerms?: () => void;
  onShowPrivacy?: () => void;
  /** Hides the Terms/Privacy links. (Log out is always shown, last.) */
  hideLogoutTermsPrivacy?: boolean;
  preferredLanguage?: string;
  onLanguageChange?: (language: string) => void;
}

const DELETE_CONFIRMATION_PHRASE = 'DELETE MY ACCOUNT';

const AccountActions = ({ currentUser, onLogout, onShowTerms, onShowPrivacy, hideLogoutTermsPrivacy, preferredLanguage, onLanguageChange }: AccountActionsProps) => {
  // The plan's own name in the renewal text (Silver / Gold; a member from before the tiers is just "Premium")
  const memberTier = useMemberTier(currentUser?.id);
  const planLabel = memberTier.gold ? 'Gold' : memberTier.silver ? 'Silver' : 'Premium';
  const { t } = useTranslation();
  const [deletingAccount, setDeletingAccount] = useState(false);
  const [showDeleteConfirmDialog, setShowDeleteConfirmDialog] = useState(false);
  const [deleteConfirmText, setDeleteConfirmText] = useState('');
  const [deleteError, setDeleteError] = useState('');
  const [showLiveChat, setShowLiveChat] = useState(false);
  // "Smart suggestions" pushes (send_smart_suggestions): on unless the person turns them off.
  const [smartSuggestions, setSmartSuggestions] = useState<boolean | null>(null);
  useEffect(() => {
    if (!currentUser?.id) return;
    let cancelled = false;
    supabase
      .from('profiles')
      .select('smart_suggestions_enabled' as never)
      .eq('id', currentUser.id)
      .maybeSingle()
      .then(({ data }) => {
        if (!cancelled) setSmartSuggestions((data as { smart_suggestions_enabled?: boolean } | null)?.smart_suggestions_enabled ?? true);
      });
    return () => {
      cancelled = true;
    };
  }, [currentUser?.id]);
  const toggleSmartSuggestions = async (on: boolean) => {
    const before = smartSuggestions;
    setSmartSuggestions(on);
    const { error } = await supabase.from('profiles').update({ smart_suggestions_enabled: on } as never).eq('id', currentUser.id);
    if (error) {
      setSmartSuggestions(before);
      toast({ title: t('settings.smartSuggestions.error', "Couldn't save that"), description: t('common.tryAgain', 'Please try again.'), variant: 'destructive' });
    }
  };
  const { toast } = useToast();
  const { isPremium, subscriptionStatus, loading, refetch: refetchSubscription } = useEnhancedSubscription();
  const navigate = useNavigate();
  
  const isNativePlatform = Capacitor.isNativePlatform();
  const isAndroidNative = isNativePlatform && Capacitor.getPlatform() === 'android';

  const openStoreSubscriptionManagement = async () => {
    const platform = Capacitor.getPlatform();
    try {
      if (platform === 'ios') {
        await Browser.open({ url: 'itms-apps://apps.apple.com/account/subscriptions', windowName: '_system' });
        return;
      }
      if (platform === 'android') {
        await Browser.open({ url: 'https://play.google.com/store/account/subscriptions', windowName: '_system' });
        return;
      }
    } catch (e) {
      // Web fallback
      const url = platform === 'ios'
        ? 'https://apps.apple.com/account/subscriptions'
        : 'https://play.google.com/store/account/subscriptions';
      window.open(url, '_blank');
    }
  };

  const [isLoggingOut, setIsLoggingOut] = useState(false);
  // Delete Account sits behind this collapsed "Manage account" row, so it
  // can't be tapped by accident while scrolling settings.
  const [showManageAccount, setShowManageAccount] = useState(false);

  // Same condition the old always-visible Cancel button used.
  const canCancelSubscription =
    (isPremium || (subscriptionStatus && subscriptionStatus.plan_name === 'premium' && subscriptionStatus.is_active)) &&
    subscriptionStatus?.status === 'active';

  const handleLogout = async () => {
    if (isLoggingOut) return;
    setIsLoggingOut(true);
    try {
      // Clear chat caches before sign-out to prevent cross-account stale render.
      const { clearChatCache } = await import('@/cache/chatCache');
      clearChatCache();
      if (typeof window !== 'undefined') {
        const w = window as Window & {
          chatMatchesCache?: Map<string, unknown>;
          chatMessagesCache?: Map<string, unknown>;
        };
        w.chatMatchesCache?.clear();
        w.chatMessagesCache?.clear();
      }
    } catch (error) {
      console.error('Error clearing chat cache on logout:', error);
    }
    try {
      // The app-level logout (push token removal, IAP reset, sign-out and
      // routing back to the welcome screen) - the same one the old
      // standalone Log Out button at the bottom of the profile called.
      await Promise.resolve(onLogout());
    } finally {
      setIsLoggingOut(false);
    }
  };

  const handleDeleteAccountRequest = () => {
    setShowDeleteConfirmDialog(true);
    setDeleteConfirmText('');
    setDeleteError('');
  };

  const handleDeleteAccount = async () => {
    if (deleteConfirmText.trim().toUpperCase() !== DELETE_CONFIRMATION_PHRASE) {
      setDeleteError(`Please type "${DELETE_CONFIRMATION_PHRASE}" to confirm`);
      return;
    }

    setDeletingAccount(true);
    setDeleteError('');

    try {
      // Deactivate all payment methods first
      try {
        await supabase.functions.invoke('deactivate-user-payments', {
          body: { user_id: currentUser.id }
        });
      } catch (paymentError) {
        console.error('Error deactivating payment methods:', paymentError);
        // Non-fatal: continue with deletion even if this fails
      }

      // Delete every Rekognition face tied to this user. Looked up server-side by
      // user ID rather than trusting a single locally-known faceId, so it still
      // works even if profiles.face_descriptor is stale/missing, and cleans up
      // every face if the user ever re-verified more than once.
      try {
        await supabase.functions.invoke('face-verify', {
          body: {
            action: 'delete_user_faces',
            userId: currentUser.id,
          }
        });
      } catch (faceError) {
        console.error('Error deleting face from Rekognition:', faceError);
        // Continue with account deletion even if face deletion fails
      }

      // Delete the user's photo files from Storage. delete_user_and_data only
      // removes the user_images rows (metadata) - the actual files are never
      // freed unless we remove them here first.
      try {
        const { data: files, error: listError } = await supabase.storage
          .from('user-photos')
          .list(currentUser.id);

        if (!listError && files && files.length > 0) {
          const filePaths = files.map((file) => `${currentUser.id}/${file.name}`);
          await supabase.storage.from('user-photos').remove(filePaths);
        }
        // Photo thumbnails live in a thumbs/ sub-folder, which the listing
        // above doesn't descend into.
        const { data: thumbFiles } = await supabase.storage
          .from('user-photos')
          .list(`${currentUser.id}/thumbs`, { limit: 1000 });
        if (thumbFiles && thumbFiles.length > 0) {
          await supabase.storage.from('user-photos').remove(thumbFiles.map((file) => `${currentUser.id}/thumbs/${file.name}`));
        }
      } catch (storageError) {
        console.error('Error deleting photos from storage:', storageError);
        // Continue with account deletion even if storage cleanup fails
      }

      // Proceed with account deletion
      const { error } = await supabase.rpc('delete_user_and_data', {
        user_id_to_delete: currentUser.id
      });

      if (error) throw error;

      toast({
        title: "Account deleted",
        description: "Your account and all associated data have been permanently deleted.",
      });

      // Remove push token before logging out
      if (currentUser?.id) {
        const { removePushToken } = await import('@/services/pushNotifications');
        await removePushToken(currentUser.id);
      }

      await supabase.auth.signOut();
      onLogout();
    } catch (error: any) {
      console.error('Delete account error:', error);
      toast({
        title: "Couldn't delete your account",
        description: "Nothing was deleted. Check your connection and try again.",
        variant: "destructive",
      });
    } finally {
      setDeletingAccount(false);
      setShowDeleteConfirmDialog(false);
    }
  };

  return (
    <div className={isAndroidNative ? 'space-y-3' : 'space-y-4'}>
        {/* 1. Support & Help - Most important for users */}
        <div className="bg-black border border-pink-500/30 p-4 rounded-lg">
          <div className="flex items-center space-x-2 mb-3">
            <MessageCircle className="w-5 h-5 text-pink-500" />
            <span className="font-semibold text-white">{t('settings.needHelp')}</span>
          </div>

          <Button variant="primary" size={isAndroidNative ? 'sm' : 'md'} className="w-full mb-3"
            onClick={() => setShowLiveChat(true)}
           
           
          >
            <MessageCircle className="w-4 h-4 mr-2" />
            Chat with support
          </Button>

          <div className="flex items-center gap-2 text-sm text-white/80">
            <Mail className="w-4 h-4 text-white/60" />
            <a
              href={`mailto:${COMPANY.email}`}
              className="text-pink-400 hover:text-pink-300 underline"
            >
              {COMPANY.email}
            </a>
          </div>
        </div>
        
        <LiveChat open={showLiveChat} onOpenChange={setShowLiveChat} />

        {/* 2. Language Selector - Common setting */}
        {preferredLanguage && onLanguageChange && (
          <div className="bg-black p-4 rounded-lg border border-pink-500/20 text-white">
            <LanguageSelector
              value={preferredLanguage}
              onChange={onLanguageChange}
              isEditing={true}
              showLabel={true}
            />
          </div>
        )}

        {/* Smart suggestions pushes - people you might like, about every 3 hours while you're awake */}
        <div className="flex items-center justify-between gap-3 rounded-lg border border-pink-500/20 bg-black p-4 text-white">
          <div className="flex min-w-0 items-start gap-2.5">
            <Sparkles className="mt-0.5 h-5 w-5 shrink-0 text-pink-400" aria-hidden="true" />
            <div className="min-w-0">
              <div id="smart-suggestions-label" className="font-semibold">{t('settings.smartSuggestions.title', 'Smart suggestions')}</div>
              <div className="mt-0.5 text-[13px] leading-snug text-white/60">
                {t('settings.smartSuggestions.body', 'Notifications about people you might like, a few times a day.')}
              </div>
            </div>
          </div>
          <Switch
            checked={smartSuggestions ?? true}
            disabled={smartSuggestions === null}
            onCheckedChange={(on) => void toggleSmartSuggestions(on)}
            aria-labelledby="smart-suggestions-label"
            className="shrink-0 data-[state=checked]:bg-pink-500 data-[state=unchecked]:bg-white/20"
          />
        </div>

        {/* 3. Rate / feedback - user-initiated: opens the store review page (no reward) */}
        <RateUsCard />

        {/* 4. Legal Links - Reference info */}
        {!hideLogoutTermsPrivacy && (onShowTerms || onShowPrivacy) && (
          <div className="bg-black p-4 rounded-lg border border-pink-500/20">
            <p className="text-xs text-white/60 mb-2 font-medium">Legal</p>
            <div className={isAndroidNative ? 'flex flex-wrap justify-center gap-3 text-xs' : 'flex flex-wrap justify-center gap-4 text-sm'}>
              {onShowTerms && (
                <button
                  onClick={onShowTerms}
                  className="text-pink-400 hover:text-pink-300 hover:underline transition-colors"
                >
                  {t('settings.termsOfService')}
                </button>
              )}
              {onShowTerms && onShowPrivacy && (
                <span className="text-white/40">•</span>
              )}
              {onShowPrivacy && (
                <button
                  onClick={onShowPrivacy}
                  className="text-pink-400 hover:text-pink-300 hover:underline transition-colors"
                >
                  {t('settings.privacyPolicy')}
                </button>
              )}
            </div>
          </div>
        )}

        {/* 6. Subscription Management - Cancel or Resume */}
        {(isPremium || (subscriptionStatus && subscriptionStatus.plan_name === 'premium' && subscriptionStatus.is_active)) && (
          <div className="space-y-3">
            {/* Show subscription status if cancellation requested but still active until expiration */}
            {subscriptionStatus && subscriptionStatus.status === 'cancelled' && subscriptionStatus.expires_at && (
              <div className="p-4 bg-amber-400/10 border border-amber-400/30 rounded-lg">
                <div className="flex items-center gap-2 mb-2">
                  <AlertTriangle className="w-4 h-4 text-amber-300" aria-hidden="true" />
                  <span className="font-semibold text-amber-200">{planLabel} won't renew</span>
                </div>
                <p className="text-sm text-white/70 mb-1">
                  You keep {planLabel} until
                </p>
                <p className="text-base font-bold text-white">
                  {new Date(subscriptionStatus.expires_at).toLocaleDateString('en-US', { 
                    weekday: 'long', 
                    year: 'numeric', 
                    month: 'long', 
                    day: 'numeric' 
                  })}
                </p>
                <p className="text-xs text-white/60 mt-2">
                  You won't be charged again.
                </p>
              </div>
            )}

            {/* Renewal date for active subscriptions. (Cancel lives under
                "Manage account" below, alongside Delete account.) */}
            {subscriptionStatus && subscriptionStatus.status === 'active' && (
              <>
                {/* Show expiration date for active subscriptions */}
                {subscriptionStatus.expires_at && (
                  <div className="p-3 bg-white/[0.04] border border-white/10 rounded-lg">
                    <p className="text-xs text-white/60 mb-1">
                      {planLabel} renews on
                    </p>
                    <p className="text-sm font-semibold text-white">
                      {new Date(subscriptionStatus.expires_at).toLocaleDateString('en-US', { 
                        weekday: 'long', 
                        year: 'numeric', 
                        month: 'long', 
                        day: 'numeric' 
                      })}
                    </p>
                  </div>
                )}
              </>
            )}

            {/* Reactivation buttons for cancelled subscriptions */}
            {subscriptionStatus && subscriptionStatus.status === 'cancelled' && (
              <>
                {/* Paystack - Direct reactivation via button */}
                {subscriptionStatus.payment_method === 'paystack' && (
                  <Button variant="soft" size={isAndroidNative ? 'sm' : 'md'} className="w-full"
                   
                   
                   
                    onClick={async () => {
                      try {
                        const { data: { user } } = await supabase.auth.getUser();
                        if (!user) return;

                        const { data, error } = await supabase.functions.invoke('reactivate-subscription', {
                          body: { user_id: user.id }
                        });

                        if (error) throw error;

                        if (data.charged_immediately) {
                          toast({
                            title: 'Premium is back on',
                            description: `Your card was charged. Premium now runs until ${new Date(data.new_expires_at).toLocaleDateString()}.`,
                          });
                        } else {
                          toast({
                            title: 'Premium is back on',
                            description: `It renews on ${new Date(data.will_renew_on).toLocaleDateString()}.`,
                          });
                        }

                        // Refresh the page to update UI
                        window.location.reload();
                      } catch (err: unknown) {
                        console.error('Reactivate subscription failed:', err);
                        toast({
                          title: "Couldn't turn Premium back on",
                          description: 'Nothing was charged. Check your connection and try again.',
                          variant: 'destructive',
                        });
                      }
                    }}
                  >
                    Keep Premium
                  </Button>
                )}

                {/* Non-store subscriptions (e.g., admin/manual) - allow undo in-app */}
                {subscriptionStatus.payment_method !== 'paystack' &&
                  subscriptionStatus.payment_method !== 'apple' &&
                  subscriptionStatus.payment_method !== 'google' &&
                  subscriptionStatus.payment_method !== 'iap' && (
                    <Button variant="soft" size={isAndroidNative ? 'sm' : 'md'} className="w-full"
                     
                     
                     
                      onClick={async () => {
                        try {
                          const { data: { user } } = await supabase.auth.getUser();
                          if (!user) return;

                          const { error } = await supabase
                            .from('user_subscriptions')
                            .update({
                              status: 'active',
                              auto_renew: true,
                              updated_at: new Date().toISOString(),
                            })
                            .eq('user_id', user.id)
                            .eq('plan_name', 'premium')
                            .eq('status', 'cancelled');

                          if (error) throw error;

                          toast({
                            title: 'Premium is back on',
                            description: 'It will renew as usual.',
                          });

                          window.location.reload();
                        } catch (err: unknown) {
                          console.error('Reactivate subscription failed:', err);
                          toast({
                            title: "Couldn't turn Premium back on",
                            description: 'Check your connection and try again.',
                            variant: 'destructive',
                          });
                        }
                      }}
                    >
                      Keep Premium
                    </Button>
                  )}

                {/* iOS - Redirect to App Store */}
                {subscriptionStatus.payment_method === 'apple' && (
                  <div className="p-4 bg-blue-50 border border-blue-200 rounded-lg">
                    <p className="text-sm text-blue-700 mb-2">
                      To reactivate your subscription, please go to:
                    </p>
                    <p className="text-xs font-mono text-blue-900">
                      iPhone Settings → [Your Name] → Subscriptions → DripLove → Turn on Auto-Renew
                    </p>
                    <div className="mt-3 space-y-2">
                      <Button variant="soft" size={isAndroidNative ? 'sm' : 'md'} className="w-full"
                       
                       
                       
                        onClick={async () => {
                          await openStoreSubscriptionManagement();
                        }}
                      >
                        Keep Premium
                      </Button>
                      <Button variant="line" size={isAndroidNative ? 'sm' : 'md'} className="w-full"
                       
                       
                       
                        onClick={async () => {
                          await refetchSubscription();
                          toast({ title: 'Refreshed', description: 'We re-checked your subscription status.' });
                        }}
                      >
                        I've turned it back on
                      </Button>
                    </div>
                  </div>
                )}

                {/* Android - Redirect to Play Store */}
                {subscriptionStatus.payment_method === 'google' && (
                  <div className="p-4 bg-green-50 border border-green-200 rounded-lg">
                    <p className="text-sm text-green-700 mb-2">
                      To reactivate your subscription, please go to:
                    </p>
                    <p className="text-xs font-mono text-green-900">
                      Play Store → Menu → Subscriptions → DripLove → Resubscribe
                    </p>
                    <div className="mt-3 space-y-2">
                      <Button variant="soft" size={isAndroidNative ? 'sm' : 'md'} className="w-full"
                       
                       
                       
                        onClick={async () => {
                          await openStoreSubscriptionManagement();
                        }}
                      >
                        Keep Premium
                      </Button>
                      <Button variant="line" size={isAndroidNative ? 'sm' : 'md'} className="w-full"
                       
                       
                       
                        onClick={async () => {
                          await refetchSubscription();
                          toast({ title: 'Refreshed', description: 'We re-checked your subscription status.' });
                        }}
                      >
                        I've turned it back on
                      </Button>
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        )}
        {/* Manage account - collapsed by default. Delete Account lives in here
            (plus its two confirmation steps) instead of sitting out in the open. */}
        <div className="rounded-lg border border-white/10 bg-black">
          <button
            type="button"
            onClick={() => setShowManageAccount(v => !v)}
            aria-expanded={showManageAccount}
            className="flex w-full items-center justify-between px-4 py-3 text-left text-sm text-white/60 hover:text-white/80"
          >
            <span className="flex items-center gap-2">
              <Settings2 className="h-4 w-4" />
              Manage account
            </span>
            <ChevronDown className={`h-4 w-4 transition-transform duration-200 ${showManageAccount ? 'rotate-180' : ''}`} />
          </button>
          {showManageAccount && (
            <div className="space-y-3 border-t border-white/10 px-4 pb-4 pt-3 dl-fade-in">
              {canCancelSubscription && (
                <div className="space-y-2 border-b border-white/10 pb-3">
                  <p className="text-xs leading-relaxed text-white/50">
                    Cancelling stops auto-renew. You keep Premium until the end of your current billing period.
                  </p>
                  <Button variant="line" size="md" className="w-full"
                    type="button"
                    onClick={() => navigate('/unsubscribe')}
                  >
                    {t('settings.cancelSubscription')}
                  </Button>
                </div>
              )}
              <p className="text-xs leading-relaxed text-white/50">
                Deleting your account permanently removes your profile, photos, matches and chats. Taking a break? Just log out instead - your profile stays safe.
              </p>
              <AlertDialog>
                <AlertDialogTrigger asChild>
                  <Button variant="dangerSoft" size="md" className="w-full"
                    type="button"
                  >
                    Delete account
                  </Button>
                </AlertDialogTrigger>
                <AlertDialogContent className="sm:max-w-lg bg-black border border-pink-500/30 text-white">
                  <AlertDialogHeader>
                    <AlertDialogTitle className="text-white">Delete your account?</AlertDialogTitle>
                    <AlertDialogDescription asChild>
                      <div className="text-white/80">
                        <p>
                          This permanently removes:
                        </p>
                        <ul className="list-disc ml-6 mt-2 space-y-1">
                          <li>Your profile and personal details</li>
                          <li>Your photos</li>
                          <li>Your matches and conversations</li>
                          <li>Likes you gave and received</li>
                        </ul>
                        <p className="mt-2">
                          <strong className="text-white">
                            It can't be undone.
                          </strong>
                        </p>
                      </div>
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel>Keep my account</AlertDialogCancel>
                    <AlertDialogAction variant="danger"
                      onClick={handleDeleteAccountRequest}
                     
                    >
                      Delete my account
                    </AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            </div>
          )}
        </div>

        {/* Log out - always the last item */}
        <button
          type="button"
          onClick={handleLogout}
          disabled={isLoggingOut}
          className="flex h-12 w-full items-center justify-center gap-2 rounded-full border border-white/10 bg-white/[0.04] text-[15px] font-semibold text-red-500 transition-colors hover:bg-red-500/10 disabled:opacity-60"
        >
          {isLoggingOut ? <Loader2 className="h-4 w-4 animate-spin" /> : <LogOut className="h-4 w-4" />}
          {t('common.logout')}
        </button>

        {/* Delete Account Confirmation Dialog */}
        <Dialog open={showDeleteConfirmDialog} onOpenChange={setShowDeleteConfirmDialog}>
          <DialogContent className="sm:max-w-md bg-black border border-pink-500/30 text-white">
            <DialogHeader>
              <DialogTitle className="text-white">One last check</DialogTitle>
              <DialogDescription className="text-white/80">
                Type <strong className="text-white">{DELETE_CONFIRMATION_PHRASE}</strong> below to delete your account for good.
              </DialogDescription>
            </DialogHeader>
            <div>
              <Input
                type="text"
                placeholder={`Type "${DELETE_CONFIRMATION_PHRASE}" to confirm`}
                value={deleteConfirmText}
                onChange={(e) => {
                  setDeleteConfirmText(e.target.value);
                  setDeleteError('');
                }}
                className={`bg-black/40 border-pink-500/30 text-white placeholder:text-white/40 ${deleteError ? 'border-red-500' : ''}`}
                autoCapitalize="characters"
                autoComplete="off"
              />
              {deleteError && (
                <p className="text-red-500 text-sm mt-1">{deleteError}</p>
              )}
            </div>
            <DialogFooter>
              <Button variant="line" size="md" className="text-white"
                onClick={() => {
                  setShowDeleteConfirmDialog(false);
                  setDeleteConfirmText('');
                  setDeleteError('');
                }}
                disabled={deletingAccount}
              >
                Keep my account
              </Button>
              <Button variant="danger" size="md"
                onClick={handleDeleteAccount}
                disabled={deletingAccount || deleteConfirmText.trim().toUpperCase() !== DELETE_CONFIRMATION_PHRASE}
              >
                {deletingAccount ? (
                  <>
                    <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                    Deleting…
                  </>
                ) : 'Delete my account'}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
    </div>
  );
};

export default AccountActions;

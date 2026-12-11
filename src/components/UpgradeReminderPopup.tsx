import { useEffect } from 'react';
import FreeTrialBanner from '@/components/FreeTrialBanner';
import UpgradeReminderCard from '@/components/UpgradeReminderCard';
import { useFreeTrialOffer } from '@/hooks/useFreeTrialOffer';
import { openPremiumUpgrade } from '@/popups';

interface UpgradeReminderPopupProps {
  userId: string | undefined;
  onClose: () => void;
  /** The member tapped the main button ("See plans"): counted as taking the offer. */
  onConvert: () => void;
}

/**
 * The upgrade reminder for members on the free plan. WHEN it appears (first after 10 minutes on the app, then every few
 * days, never over another popup) is decided by the coordinator - see src/popups/registry.tsx. WHAT it says is decided here,
 * live from the store: the free-trial pitch when the App Store / Google Play really offers a trial to this account right now,
 * otherwise a plain "get more with Silver" card with the real price. Nothing here promises a trial the store does not give.
 */
const UpgradeReminderPopup = ({ userId, onClose, onConvert }: UpgradeReminderPopupProps) => {
  const { loading, isPremium, eligibleForTrial } = useFreeTrialOffer(userId);

  // Bought it somewhere else (or on another device) while this was queued or open: nothing left to sell.
  useEffect(() => {
    if (!loading && isPremium) onClose();
  }, [loading, isPremium, onClose]);

  if (loading || isPremium) return null;

  const seePlans = () => {
    onConvert(); // the reminder closes first, then the plans page opens on its own
    openPremiumUpgrade();
  };

  return (
    <div className="fixed inset-0 z-[9998] flex items-center justify-center px-3" role="dialog" aria-modal="true">
      {/* Shared pop-up motion (src/motion.css): the scrim fades opacity only (a blurred backdrop that fades is
          re-blurred every frame, which is expensive on Android, so the tint is a touch deeper instead) and the
          card rises + settles with the same 220ms ease-out as every dialog. */}
      <div className="absolute inset-0 bg-black/75 dl-scrim-in" onClick={onClose} />
      <div className="relative w-full max-w-md dl-modal-in">
        {eligibleForTrial ? (
          <FreeTrialBanner userId={userId} dismissible onDismiss={onClose} />
        ) : (
          <UpgradeReminderCard onDismiss={onClose} onSeePlans={seePlans} />
        )}
      </div>
    </div>
  );
};

export default UpgradeReminderPopup;

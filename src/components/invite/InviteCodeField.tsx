import { useEffect } from 'react';
import { Check, Gift } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Field } from '@/components/onboarding/OnboardingChrome';
import { clearPendingInviteCode, normalizeInviteCode, readPendingInviteCode, storePendingInviteCode } from '@/services/invite';

const VALID = /^[A-Z0-9]{6,12}$/;

/**
 * The optional "Invite code" row in the sign-up steps (the 'You' step, shared by Registration and Complete-your-profile).
 * Prefilled when the friend came from an invite link. A valid-looking code is kept right away for redeem_invite (MainApp
 * hands it to the server once the account exists); it never blocks the form, whether empty or not.
 */
const InviteCodeField = ({ value, onChange }: { value: string; onChange: (code: string) => void }) => {
  const { t } = useTranslation();

  useEffect(() => {
    if (value) return;
    const pending = readPendingInviteCode();
    if (pending) onChange(pending);
    // once, on mount: the form owns the value afterwards
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const set = (raw: string) => {
    const code = normalizeInviteCode(raw).slice(0, 12);
    onChange(code);
    if (VALID.test(code)) storePendingInviteCode(code);
    else if (!code) clearPendingInviteCode();
  };

  const valid = VALID.test(value);
  const warn = !!value && !valid;

  return (
    <Field
      id="inviteCode"
      name="inviteCode"
      type="text"
      label={t('invite.field.label', 'Invite code')}
      optional
      icon={<Gift />}
      value={value}
      onChange={(e) => set(e.target.value)}
      placeholder={t('invite.field.placeholder', 'e.g. UPYZA4HZ')}
      autoCapitalize="characters"
      autoComplete="off"
      autoCorrect="off"
      spellCheck={false}
      maxLength={14}
      error={warn ? t('invite.field.warn', 'Codes have 6 to 12 letters or numbers.') : undefined}
      trailing={valid ? <Check className="mr-2 h-5 w-5 text-emerald-300" aria-label={t('invite.field.ok', 'Code added')} /> : undefined}
    />
  );
};

export default InviteCodeField;

-- APPLIED 2026-11-29 after review (written by the final sweep, agent "rules"; the lead applies it after review).
-- Applied after the iap-receipt-validator change below was deployed (definitive Apple statuses only, grace period kept).
--
-- handle_payment_failure() (google-play-webhook EXPIRED / REVOKED - refund or chargeback) NEVER worked:
--    its audit-log insert used admin_id '00000000-...', which is not in auth.users, so the foreign key
--    failed, the function's EXCEPTION WHEN OTHERS swallowed it (returning false, which the webhook does
--    not check) and the downgrade was rolled back with it. There is not one 'payment_failure' row in
--    admin_actions. The log now uses admin_id NULL inside its own exception block, and the downgrade
--    also covers cancelled / payment_pending rows (a refund ends those too).
--
-- WHY IT MUST WAIT: because this function has never worked, every caller's downgrade has been a silent
-- no-op. Making it work turns them all on at once. Google EXPIRED/REVOKED (google-play-webhook) and the
-- Paystack 3-failed-charges paths are right to downgrade, but supabase/functions/iap-receipt-validator
-- calls it on ANY non-zero Apple verifyReceipt status (index.ts ~line 150-160) - including 21005
-- (Apple's receipt server temporarily unavailable), 21009 / 21100-21199 (Apple internal errors) and 21004
-- (our shared secret misconfigured) - which would strip Premium from paying iPhone members on a
-- transient Apple error. Restrict that call to definitive answers first (e.g. 21006 expired, 21010
-- account not found), then apply this.

CREATE OR REPLACE FUNCTION public.handle_payment_failure(p_user_id uuid, p_reason text DEFAULT 'Payment failed'::text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  -- Update subscription to failed status and downgrade to free
  -- (every entitled state: a refund/chargeback also ends a cancelled or in-grace subscription)
  UPDATE public.user_subscriptions
  SET
    status = 'payment_failed',
    plan_name = 'free',
    updated_at = NOW()
  WHERE
    user_id = p_user_id
    AND status IN ('active', 'cancelled', 'payment_pending');

  -- Log the failure reason. admin_id used to be the all-zero "system user", which is not in auth.users:
  -- the insert always failed admin_actions_admin_id_fkey, the EXCEPTION below swallowed it and rolled
  -- the downgrade back too. Now a system action (no admin) that can never undo the downgrade.
  BEGIN
    INSERT INTO public.admin_actions (admin_id, action_type, target_user_id, details)
    VALUES (
      NULL, -- system action
      'payment_failure',
      p_user_id,
      json_build_object('reason', p_reason, 'timestamp', NOW())
    );
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;

  RETURN true;
EXCEPTION
  WHEN OTHERS THEN
    RETURN false;
END;
$function$;


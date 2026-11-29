-- Sign-up said "This email already uses Apple sign-in" for an email whose account had been deleted
-- (2026-11-29). The account was gone; what was left was a half-finished sign-up: a sign-in record (auth user)
-- made by an Apple sign-in that never got as far as creating a profile. 3,779 such records exist. Sign-up
-- checked only "is there a sign-in record", so the email looked taken and the person couldn't start again.
--
-- clear_abandoned_signup(email): called by check-auth-provider when (and only when) the request is a
-- sign-up check. It removes that email's sign-in record if it is really abandoned:
--   * no profile (never finished sign-up, or the profile was deleted),
--   * no subscription record of any kind (never paid),
--   * created more than 10 minutes ago, and no session used in the last 10 minutes (nobody is in the
--     middle of signing up with it right now).
-- A real account (with a profile) is never touched. Service role only.
CREATE OR REPLACE FUNCTION public.clear_abandoned_signup(p_email text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_user_id uuid;
BEGIN
  IF p_email IS NULL OR btrim(p_email) = '' THEN
    RETURN false;
  END IF;

  SELECT u.id INTO v_user_id
  FROM auth.users u
  WHERE lower(u.email) = lower(btrim(p_email))
    AND u.created_at < now() - interval '10 minutes'
    AND NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = u.id)
    AND NOT EXISTS (SELECT 1 FROM public.user_subscriptions s WHERE s.user_id = u.id)
    AND NOT EXISTS (
      SELECT 1 FROM auth.sessions se
      WHERE se.user_id = u.id
        AND greatest(se.created_at, coalesce(se.updated_at, se.created_at), coalesce(se.refreshed_at::timestamptz, se.created_at))
            > now() - interval '10 minutes'
    )
  LIMIT 1;

  IF v_user_id IS NULL THEN
    RETURN false;
  END IF;

  BEGIN
    DELETE FROM auth.users WHERE id = v_user_id;
  EXCEPTION WHEN foreign_key_violation THEN
    -- Something real still points at this sign-in record: leave it.
    RETURN false;
  END;
  RETURN true;
END;
$function$;

REVOKE ALL ON FUNCTION public.clear_abandoned_signup(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.clear_abandoned_signup(text) TO service_role;

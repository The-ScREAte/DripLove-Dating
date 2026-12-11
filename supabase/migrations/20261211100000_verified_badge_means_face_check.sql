-- The "Verified" badge means ONE thing: the member passed the face check.
--
-- Until now the badge on cards was drawn from profile completion (>= 85%) on the device, while the real face check
-- (the face-verify edge function, which stores profiles.face_descriptor with the service role after Rekognition
-- matches the selfie to the profile photos) was only a private flag. profiles.is_verified - the public column every
-- card and chat row reads - was a dead column: false for all 5,134 active profiles.
--
-- This makes profiles.is_verified the public, DERIVED face-check flag:
--   is_verified = (face_descriptor is present).
-- face_descriptor itself is not readable by other members (staged column privacy), so is_verified is the carrier.
--
--  1. sync_is_verified_from_face() + trigger ad_sync_is_verified_from_face (BEFORE INSERT OR UPDATE, sorts after
--     aa_protect_profile_privileged_columns): derives is_verified from face_descriptor on every write, and - for a
--     member's own client request (role anon/authenticated, not an admin; same test as the protect trigger) - keeps
--     face_descriptor exactly as it was (NULL on insert), so no client can write it and give itself the badge.
--     The face-verify edge function runs as service_role and is unaffected.
--  2. Backfill: every profile that already holds a face descriptor (4,269 of 5,134 active at the time of writing)
--     gets is_verified = true. Other row effects of that UPDATE: none (the coordinates trigger only touches rows
--     missing lat/lon/country - none of these rows - and the other profiles triggers fire on other columns).
--  3. is_circle_verified_profile(p) - the Circle "Verified" tile's single definition, used by
--     get_circle_category_profiles and count_circle_verified_profiles - now returns p.is_verified instead of
--     recomputing the 85% completion formula (count_circle_profiles already used p.is_verified).
--
-- One batch, idempotent: running it again changes nothing.
--
-- ROLLBACK (if ever needed):
--   DROP TRIGGER IF EXISTS ad_sync_is_verified_from_face ON public.profiles;
--   DROP FUNCTION IF EXISTS public.sync_is_verified_from_face();
--   UPDATE public.profiles SET is_verified = false WHERE is_verified;      -- it was false for everyone before this
--   -- and restore the old is_circle_verified_profile body from
--   -- supabase/migrations/20260914050000_circle_verified_uses_real_completion.sql (the >= 85% completion formula).

CREATE OR REPLACE FUNCTION public.sync_is_verified_from_face()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
BEGIN
  -- A member's own request (not service role / cron / auth admin / postgres, not an admin account) can never set or
  -- clear the face check: it is only ever written by the face-verify edge function.
  IF auth.role() IN ('anon', 'authenticated')
     AND (TG_OP = 'INSERT' OR NEW.face_descriptor IS DISTINCT FROM OLD.face_descriptor)
     AND NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND is_admin IS TRUE) THEN
    IF TG_OP = 'INSERT' THEN
      NEW.face_descriptor := NULL;
    ELSE
      NEW.face_descriptor := OLD.face_descriptor;
    END IF;
  END IF;

  NEW.is_verified := (NEW.face_descriptor IS NOT NULL AND btrim(NEW.face_descriptor) <> '');
  RETURN NEW;
END
$function$;

DROP TRIGGER IF EXISTS ad_sync_is_verified_from_face ON public.profiles;
CREATE TRIGGER ad_sync_is_verified_from_face
  BEFORE INSERT OR UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.sync_is_verified_from_face();

-- Backfill (the trigger above also fires for these rows and sets the same value).
UPDATE public.profiles
SET is_verified = true
WHERE face_descriptor IS NOT NULL
  AND btrim(face_descriptor) <> ''
  AND is_verified IS NOT TRUE;

CREATE OR REPLACE FUNCTION public.is_circle_verified_profile(p public.profiles)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path TO ''
AS $function$
  SELECT p.is_verified IS TRUE;
$function$;

-- APPLIED 2026-11-29 after review (written by the final sweep, agent "rules"; the lead applies it after review).
--
-- The free 50-a-day DripCheck limit is enforced on EVERY way a like can be made, not only discover_swipe.
--
-- Before: discover_swipe() checked and counted the limit in one transaction, but a free member could
-- skip it by inserting into likes directly (RLS only checks liker_id = auth.uid()) or by calling
-- like_and_usage_batched() directly - neither looked at user_usage. Round-1 test D3/D4: like #51 and
-- #52 were saved for a free account at 50/50.
--
-- Now a BEFORE INSERT trigger on likes (ab_likes_daily_limit, runs after aa_likes_skip_blocked_or_cooldown
-- so a dropped like is never counted) counts a free member's own like against user_usage.swipes_used
-- and refuses it (P0001 'Daily like limit reached', hint daily_like_limit) once 50 are used.
-- It does NOT count (and never refuses):
--   * likes made by discover_swipe() - it counts them itself (app.like_counted = 'deck');
--   * Circle likes - circle_like_and_usage_batched() has its own 20/100 allowance (app.like_counted = 'circle');
--   * Break the ice hellos - send_icebreaker() already sets app.icebreaker_send (10/week allowance);
--   * Premium members (unlimited, _is_premium_now incl. payment_pending and the 30-minute grace);
--   * re-likes of someone already liked (ON CONFLICT drops them anyway);
--   * anything not made by the member's own session: service role / cron jobs / admin tools that insert
--     likes for other accounts (auth.uid() <> liker_id).
-- (app.* settings cannot be set by an app session: PostgREST only exposes request.* settings.)
--
-- No double counting for installed app versions: they like first (like_and_usage_batched, or a direct
-- insert as fallback) and then call update_user_usage('swipe', 1). The trigger leaves a credit in the new
-- user_usage.likes_precounted column and update_user_usage spends that credit instead of counting again.
-- The credit can't be raised by the app (protect_user_usage_counters keeps it on client writes).
-- The current app's normal path (discover_swipe) is unchanged: one call, counted once.

ALTER TABLE public.user_usage ADD COLUMN IF NOT EXISTS likes_precounted integer NOT NULL DEFAULT 0;

CREATE OR REPLACE FUNCTION public.likes_enforce_daily_limit()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_used integer;
  v_limit constant integer := 50;  -- same as discover_swipe / update_user_usage
BEGIN
  -- only a member's own app session liking as themself
  IF coalesce(auth.role(), '') <> 'authenticated' OR v_uid IS NULL OR v_uid IS DISTINCT FROM NEW.liker_id THEN
    RETURN NEW;
  END IF;
  -- counted elsewhere / own allowance: DripCheck (discover_swipe), Circle, Break the ice
  IF coalesce(current_setting('app.like_counted', true), '') <> ''
     OR coalesce(current_setting('app.icebreaker_send', true), '') = '1' THEN
    RETURN NEW;
  END IF;
  -- a re-like is dropped by ON CONFLICT (or fails the unique key): nothing to count
  IF EXISTS (SELECT 1 FROM public.likes l WHERE l.liker_id = NEW.liker_id AND l.liked_id = NEW.liked_id) THEN
    RETURN NEW;
  END IF;
  IF public._is_premium_now(v_uid) THEN
    RETURN NEW;
  END IF;

  INSERT INTO public.user_usage (user_id, date, swipes_used, reverse_dislikes_used)
  VALUES (v_uid, CURRENT_DATE, 0, 0) ON CONFLICT (user_id, date) DO NOTHING;
  SELECT swipes_used INTO v_used FROM public.user_usage WHERE user_id = v_uid AND date = CURRENT_DATE FOR UPDATE;

  IF coalesce(v_used, 0) >= v_limit THEN
    RAISE EXCEPTION 'Daily like limit reached'
      USING ERRCODE = 'P0001', HINT = 'daily_like_limit',
            DETAIL = format('%s of %s swipes used today. Upgrade to Premium for unlimited likes.', v_used, v_limit);
  END IF;

  UPDATE public.user_usage
     SET swipes_used = swipes_used + 1, likes_precounted = likes_precounted + 1, updated_at = now()
   WHERE user_id = v_uid AND date = CURRENT_DATE;
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.likes_enforce_daily_limit() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS ab_likes_daily_limit ON public.likes;
CREATE TRIGGER ab_likes_daily_limit BEFORE INSERT ON public.likes
  FOR EACH ROW EXECUTE FUNCTION public.likes_enforce_daily_limit();

-- client writes may not touch the new credit column
CREATE OR REPLACE FUNCTION public.protect_user_usage_counters()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
begin
  if current_user::text not in ('anon', 'authenticated') then
    return new;
  end if;
  if tg_op = 'INSERT' then
    new.swipes_used := greatest(coalesce(new.swipes_used, 0), 0);
    new.reverse_dislikes_used := greatest(coalesce(new.reverse_dislikes_used, 0), 0);
    new.circle_likes_used := greatest(coalesce(new.circle_likes_used, 0), 0);
    new.likes_precounted := 0;  -- only the likes daily-limit trigger hands out credits
    return new;
  end if;
  -- UPDATE: the row stays the same user and day, and no counter goes down
  new.user_id := old.user_id;
  new.date := old.date;
  new.swipes_used := greatest(coalesce(new.swipes_used, 0), coalesce(old.swipes_used, 0));
  new.reverse_dislikes_used := greatest(coalesce(new.reverse_dislikes_used, 0), coalesce(old.reverse_dislikes_used, 0));
  new.circle_likes_used := greatest(coalesce(new.circle_likes_used, 0), coalesce(old.circle_likes_used, 0));
  new.likes_precounted := old.likes_precounted;
  return new;
end;
$function$;

-- spends the credit an installed version's like left behind
CREATE OR REPLACE FUNCTION public.update_user_usage(user_id_param uuid, usage_type text, increment_by integer DEFAULT 1)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  current_usage INTEGER := 0;
  usage_limit INTEGER := 0;
  result JSON;
BEGIN
  /*ownership_guard*/
  IF auth.role() IN ('anon','authenticated') AND auth.uid() IS DISTINCT FROM user_id_param THEN
    RAISE EXCEPTION 'Not authorized' USING ERRCODE = '42501';
  END IF;

  -- audit fix: an app session may not hand itself swipes back (that is undo_pass()'s job)
  IF auth.role() IN ('anon','authenticated') AND COALESCE(increment_by, 0) < 0 THEN
    RETURN json_build_object('success', false, 'message', 'Invalid increment', 'current_usage', NULL, 'limit', NULL);
  END IF;

  -- A like an older app version made straight into likes (like_and_usage_batched / insert) was already
  -- counted by the likes daily-limit trigger, which left a credit in likes_precounted. That app's
  -- follow-up "count this swipe" call spends the credit instead of counting the like twice.
  IF usage_type = 'swipe' AND COALESCE(increment_by, 0) > 0 AND auth.role() IN ('anon','authenticated') THEN
    UPDATE public.user_usage
       SET likes_precounted = likes_precounted - 1, updated_at = NOW()
     WHERE user_id = user_id_param AND date = CURRENT_DATE AND likes_precounted > 0
    RETURNING swipes_used INTO current_usage;
    IF FOUND THEN
      increment_by := increment_by - 1;
      IF increment_by = 0 THEN
        RETURN json_build_object(
          'success', true,
          'message', 'Usage updated successfully',
          'current_usage', current_usage,
          'limit', CASE WHEN public._is_premium_now(user_id_param) THEN -1 ELSE 50 END
        );
      END IF;
    END IF;
    current_usage := 0;
  END IF;

  -- Set limits based on the CURRENT plan (expiry aware; cancelled-but-expired premium is not unlimited)
  IF public._is_premium_now(user_id_param) THEN
    usage_limit := -1; -- Unlimited for premium
  ELSE
    -- Free plan limits
    CASE usage_type
      WHEN 'swipe' THEN
        usage_limit := 50;
      WHEN 'reverse_dislike' THEN
        usage_limit := 2;
      ELSE
        usage_limit := 0;
    END CASE;
  END IF;

  -- Get current usage for today
  SELECT COALESCE(
    CASE usage_type
      WHEN 'swipe' THEN swipes_used
      WHEN 'reverse_dislike' THEN reverse_dislikes_used
      ELSE 0
    END, 0
  )
  INTO current_usage
  FROM public.user_usage
  WHERE user_id = user_id_param
    AND date = CURRENT_DATE;

  -- If no record exists, current_usage will be NULL, so set to 0
  current_usage := COALESCE(current_usage, 0);

  -- Check if user has exceeded limit (skip check for premium users)
  IF usage_limit != -1 AND (current_usage + increment_by) > usage_limit THEN
    result := json_build_object(
      'success', false,
      'message', 'Daily limit reached. Upgrade to Premium for more swipes!',
      'current_usage', current_usage,
      'limit', usage_limit
    );
    RETURN result;
  END IF;

  -- Update usage (insert or update)
  INSERT INTO public.user_usage (user_id, date, swipes_used, reverse_dislikes_used)
  VALUES (
    user_id_param,
    CURRENT_DATE,
    CASE WHEN usage_type = 'swipe' THEN increment_by ELSE 0 END,
    CASE WHEN usage_type = 'reverse_dislike' THEN increment_by ELSE 0 END
  )
  ON CONFLICT (user_id, date)
  DO UPDATE SET
    swipes_used = CASE
      WHEN usage_type = 'swipe' THEN public.user_usage.swipes_used + increment_by
      ELSE public.user_usage.swipes_used
    END,
    reverse_dislikes_used = CASE
      WHEN usage_type = 'reverse_dislike' THEN public.user_usage.reverse_dislikes_used + increment_by
      ELSE public.user_usage.reverse_dislikes_used
    END,
    updated_at = NOW();

  -- Get updated usage
  SELECT COALESCE(
    CASE usage_type
      WHEN 'swipe' THEN swipes_used
      WHEN 'reverse_dislike' THEN reverse_dislikes_used
      ELSE 0
    END, 0
  )
  INTO current_usage
  FROM public.user_usage
  WHERE user_id = user_id_param
    AND date = CURRENT_DATE;

  result := json_build_object(
    'success', true,
    'message', 'Usage updated successfully',
    'current_usage', current_usage,
    'limit', usage_limit
  );

  RETURN result;
END;
$function$;

-- the deck counts its own likes
CREATE OR REPLACE FUNCTION public.discover_swipe(kind_param text, target_param uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  uid uuid := auth.uid();
  v_premium boolean := false;
  v_used integer;
  v_limit constant integer := 50;
  v_rows integer := 0;
  v_counted boolean := false;
  v_match_exists boolean;
  v_new_match_id uuid;
  v_mutual boolean;
BEGIN
  IF uid IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'not_authenticated');
  END IF;
  IF kind_param NOT IN ('like', 'pass') OR target_param IS NULL OR target_param = uid THEN
    RETURN jsonb_build_object('success', false, 'error', 'invalid');
  END IF;

  v_premium := public._is_premium_now(uid);

  IF kind_param = 'like' THEN
    IF EXISTS (SELECT 1 FROM public.blocks b WHERE (b.blocker_id = uid AND b.blocked_id = target_param) OR (b.blocker_id = target_param AND b.blocked_id = uid)) THEN
      RETURN jsonb_build_object('success', false, 'match', false, 'blocked', true);
    END IF;
    IF EXISTS (SELECT 1 FROM public.match_cooldowns c WHERE c.user1_id = LEAST(uid, target_param) AND c.user2_id = GREATEST(uid, target_param) AND c.expires_at > now()) THEN
      RETURN jsonb_build_object('success', false, 'match', false, 'cooldown', true);
    END IF;
  END IF;

  -- one row per user per day, locked so two fast swipes can't both slip under the limit
  INSERT INTO public.user_usage (user_id, date, swipes_used, reverse_dislikes_used)
  VALUES (uid, CURRENT_DATE, 0, 0) ON CONFLICT (user_id, date) DO NOTHING;
  SELECT swipes_used INTO v_used FROM public.user_usage WHERE user_id = uid AND date = CURRENT_DATE FOR UPDATE;

  IF NOT v_premium AND v_used >= v_limit THEN
    RETURN jsonb_build_object('success', false, 'limit_reached', true, 'current_usage', v_used, 'limit', v_limit);
  END IF;

  IF kind_param = 'like' THEN
    -- counted right here (above), so the likes daily-limit trigger must not count it again
    PERFORM set_config('app.like_counted', 'deck', true);
    INSERT INTO public.likes (liker_id, liked_id, created_at) VALUES (uid, target_param, now()) ON CONFLICT DO NOTHING;
    GET DIAGNOSTICS v_rows = ROW_COUNT;
    PERFORM set_config('app.like_counted', '', true);
    v_counted := v_rows > 0;
  ELSE
    -- a pass that already exists from an earlier day counts again (same as before); one from today does not
    IF EXISTS (SELECT 1 FROM public.passes WHERE passer_id = uid AND passed_id = target_param AND passed_at >= CURRENT_DATE) THEN
      v_counted := false;
    ELSE
      v_counted := true;
    END IF;
    INSERT INTO public.passes (passer_id, passed_id, passed_at) VALUES (uid, target_param, now())
    ON CONFLICT (passer_id, passed_id) DO UPDATE SET passed_at = now();
  END IF;

  IF v_counted THEN
    UPDATE public.user_usage SET swipes_used = swipes_used + 1, updated_at = now() WHERE user_id = uid AND date = CURRENT_DATE
    RETURNING swipes_used INTO v_used;
  END IF;

  IF kind_param = 'like' THEN
    SELECT EXISTS (SELECT 1 FROM public.likes WHERE liker_id = target_param AND liked_id = uid) INTO v_mutual;
    IF v_mutual THEN
      SELECT m.id INTO v_new_match_id FROM public.matches m
      WHERE (m.user1_id = uid AND m.user2_id = target_param) OR (m.user1_id = target_param AND m.user2_id = uid) LIMIT 1;
      IF v_new_match_id IS NULL THEN
        INSERT INTO public.matches (user1_id, user2_id, created_at, user1_unread_count, user2_unread_count)
        VALUES (LEAST(uid, target_param), GREATEST(uid, target_param), now(), 0, 0)
        ON CONFLICT (user1_id, user2_id) DO NOTHING RETURNING id INTO v_new_match_id;
      END IF;
      RETURN jsonb_build_object('success', true, 'match', true, 'match_id', v_new_match_id, 'current_usage', v_used, 'limit', v_limit, 'counted', true);
    END IF;
  END IF;

  RETURN jsonb_build_object('success', true, 'match', false, 'current_usage', v_used, 'limit', v_limit, 'counted', true);
END;
$function$;

-- Circle likes use the Circle allowance
CREATE OR REPLACE FUNCTION public.circle_like_and_usage_batched(liker_id_param uuid, liked_id_param uuid, premium_param boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_limit integer;
  v_used integer;
  v_like_result jsonb;
BEGIN
  IF auth.uid() IS NULL OR auth.uid() <> liker_id_param THEN
    RAISE EXCEPTION 'Not authorized';
  END IF;
  IF liker_id_param = liked_id_param THEN
    RAISE EXCEPTION 'You cannot like your own profile';
  END IF;

  -- plan comes from the database, never from the client's premium_param
  v_limit := CASE WHEN public._is_premium_now(liker_id_param) THEN 100 ELSE 20 END;

  INSERT INTO public.user_usage (user_id, date, circle_likes_used)
  VALUES (liker_id_param, CURRENT_DATE, 0)
  ON CONFLICT (user_id, date) DO NOTHING;

  SELECT circle_likes_used INTO v_used
  FROM public.user_usage
  WHERE user_id = liker_id_param AND date = CURRENT_DATE
  FOR UPDATE;

  IF v_used >= v_limit THEN
    RETURN jsonb_build_object('success', false, 'limit_reached', true, 'current_usage', v_used, 'limit', v_limit, 'remaining', 0);
  END IF;

  -- Circle likes have their own allowance (circle_likes_used), never the DripCheck 50/day
  PERFORM set_config('app.like_counted', 'circle', true);
  SELECT public.like_and_usage_batched(liker_id_param, liked_id_param, false) INTO v_like_result;
  PERFORM set_config('app.like_counted', '', true);

  -- a refused like (blocked / cooldown) must not burn the daily allowance
  IF COALESCE((v_like_result->>'success')::boolean, true) = false THEN
    RETURN v_like_result || jsonb_build_object('limit_reached', false, 'current_usage', v_used, 'limit', v_limit,
                                               'remaining', GREATEST(v_limit - v_used, 0));
  END IF;

  UPDATE public.user_usage
  SET circle_likes_used = circle_likes_used + 1, updated_at = now()
  WHERE user_id = liker_id_param AND date = CURRENT_DATE
  RETURNING circle_likes_used INTO v_used;

  RETURN COALESCE(v_like_result, '{}'::jsonb) || jsonb_build_object(
    'success', true, 'limit_reached', false, 'current_usage', v_used, 'limit', v_limit,
    'remaining', GREATEST(v_limit - v_used, 0));
END;
$function$;

-- Matching & visibility, WP-A1 part 5: discover_swipe learns where a card came from (slot, position, chance_shown, deck).
-- BACK-COMPATIBLE and ATOMIC: this whole file is one transaction, so there is never a moment without a callable discover_swipe.
--   * the old 2-argument function is dropped and the function is recreated with four extra DEFAULT NULL parameters, so every old caller
--     (rpc('discover_swipe', {kind_param, target_param})) resolves to it exactly as before; there is no overload to be ambiguous;
--   * the body is the live one, unchanged in behaviour (same checks, same limits, same writes, same return values);
--   * added: one row in deck_swipes per counted swipe while the 'logging' layer is on (slot / position / chance / deck may all be NULL for the
--     legacy deck; slot and position come from the server's record of the deck, not the client).
--     The Drip Pick outcome is NOT recorded here: WP-A2's triggers on likes / passes cover every path (this function, Circle, undo).
--     The deck_swipes insert can never make a swipe fail: it runs inside its own exception block.
-- search_path stays 'public' (as the live function has it) so the body is byte-for-byte the same behaviour.

drop function if exists public.discover_swipe(text, uuid);

create or replace function public.discover_swipe(
  kind_param text, target_param uuid,
  p_slot text default null, p_position integer default null, p_chance real default null, p_deck_id uuid default null)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  uid uuid := auth.uid();
  v_premium boolean := false;
  v_used integer;
  v_limit integer := 50;
  v_rows integer := 0;
  v_counted boolean := false;
  v_match_exists boolean;
  v_new_match_id uuid;
  v_mutual boolean;
  v_truth jsonb;
BEGIN
  IF uid IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'not_authenticated');
  END IF;
  IF kind_param NOT IN ('like', 'pass') OR target_param IS NULL OR target_param = uid THEN
    RETURN jsonb_build_object('success', false, 'error', 'invalid');
  END IF;

  v_premium := public._is_premium_now(uid);
  v_limit := public.daily_swipe_cap(uid);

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

  IF v_used >= v_limit THEN
    RETURN jsonb_build_object('success', false, 'limit_reached', true, 'current_usage', v_used, 'limit', CASE WHEN v_limit >= 1000000 THEN -1 ELSE v_limit END);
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

    -- NEW: training data. Where the card came from, how likely it was to be shown. Slot and position are the SERVER's record of the deck
    -- (deck_builds.served), never the client's; a card that deck did not serve, or no deck id (the old deck), logs them as NULL.
    -- Never allowed to break a swipe.
    BEGIN
      IF public.matching_enabled(uid, 'logging') THEN
        v_truth := NULL;
        IF p_deck_id IS NOT NULL THEN
          SELECT e.value INTO v_truth FROM public.deck_builds b, jsonb_each(b.served) e
          WHERE b.viewer_id = uid AND b.deck_id = p_deck_id AND b.served IS NOT NULL AND e.key = target_param::text LIMIT 1;
        END IF;
        INSERT INTO public.deck_swipes (viewer_id, shown_id, liked, slot_type, position, chance_shown, deck_id, is_test)
        VALUES (uid, target_param, kind_param = 'like',
                v_truth ->> 'slot', (v_truth ->> 'position')::int,
                COALESCE(CASE WHEN v_truth IS NOT NULL THEN (v_truth ->> 'chance')::real END,
                         CASE WHEN p_chance IS NOT NULL THEN LEAST(1, GREATEST(0, p_chance)) END),
                CASE WHEN v_truth IS NOT NULL THEN p_deck_id END, public.is_test_member(uid));
      END IF;
    EXCEPTION WHEN OTHERS THEN
      NULL;
    END;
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
      RETURN jsonb_build_object('success', true, 'match', true, 'match_id', v_new_match_id, 'current_usage', v_used, 'limit', CASE WHEN v_limit >= 1000000 THEN -1 ELSE v_limit END, 'counted', true);
    END IF;
  END IF;

  RETURN jsonb_build_object('success', true, 'match', false, 'current_usage', v_used, 'limit', CASE WHEN v_limit >= 1000000 THEN -1 ELSE v_limit END, 'counted', true);
END;
$function$;

-- Same permissions the old function had: signed-in members (and the service role); never anon / public.
revoke all on function public.discover_swipe(text, uuid, text, integer, real, uuid) from public, anon;
grant execute on function public.discover_swipe(text, uuid, text, integer, real, uuid) to authenticated, service_role;

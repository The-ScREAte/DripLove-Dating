-- Server-side rule hardening (found in the 2026-11-28 page/rule audit).
--
-- NOT APPLIED. Review, then apply deliberately. Every CREATE OR REPLACE below starts from the LIVE
-- definition read on 2026-11-28; only the lines marked "audit fix" are new. Re-check against the live
-- database before applying if any of these functions may have changed since.
--
-- 1. matches: the "Allow unread count updates" UPDATE policy lets a member rewrite ANY column of a
--    match they are in, including user1_id / user2_id. Changing the partner id turns any old match into
--    a conversation with anyone (no mutual like, no Break the ice quota), because chats only check that
--    the match exists. A trigger now refuses identity changes from app sessions.
-- 2. user_usage: members can UPDATE their own usage row directly (policy "Users can update their own
--    usage"), so `swipes_used = 0` resets the free daily limit; update_user_usage() also accepted a
--    negative increment_by. Direct app writes may now only raise the counters, and update_user_usage()
--    refuses negative increments from app sessions (undo_pass() gives a swipe back on its own).
-- 3. likes: a direct insert into likes (allowed by RLS, used as the client's offline fallback) skipped
--    the block and 14-day unmatch-cooldown checks that discover_swipe() / like_and_usage_batched() do,
--    and the mutual-like trigger then created the match. Such a like is now dropped silently (never
--    reveals a block). Every server function that inserts likes already checks both first, so nothing
--    legitimate changes.
-- 4. user_subscriptions: protect_subscription_entitlement() blocked extending expires_at but not
--    clearing it. A premium member could set expires_at = NULL on their own row, and every premium
--    check treats NULL as "never expires" -> lifetime premium. Clearing an expiry is now refused.
-- 5. send_icebreaker(): a hello opened a match + chat + like even during the 14-day cooldown after an
--    unmatch, which discover_swipe() refuses. It is now handled like a block: reported as sent, nothing
--    stored, nothing spent.

-- 1. matches identity --------------------------------------------------------------------------------
-- SECURITY INVOKER on purpose: current_user is then the caller's role for a direct API write
-- ('authenticated') and the function owner when the write comes from a SECURITY DEFINER function.
create or replace function public.protect_match_identity()
returns trigger
language plpgsql
set search_path to ''
as $function$
begin
  if current_user::text not in ('anon', 'authenticated') then
    return new;
  end if;
  if new.user1_id is distinct from old.user1_id or new.user2_id is distinct from old.user2_id then
    if not exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin is true) then
      raise exception 'Not permitted to change who a match is between' using errcode = '42501';
    end if;
  end if;
  return new;
end;
$function$;

drop trigger if exists aa_protect_match_identity on public.matches;
create trigger aa_protect_match_identity
  before update on public.matches
  for each row execute function public.protect_match_identity();

-- 2. user_usage counters -----------------------------------------------------------------------------
create or replace function public.protect_user_usage_counters()
returns trigger
language plpgsql
set search_path to ''
as $function$
begin
  if current_user::text not in ('anon', 'authenticated') then
    return new;
  end if;
  if tg_op = 'INSERT' then
    new.swipes_used := greatest(coalesce(new.swipes_used, 0), 0);
    new.reverse_dislikes_used := greatest(coalesce(new.reverse_dislikes_used, 0), 0);
    new.circle_likes_used := greatest(coalesce(new.circle_likes_used, 0), 0);
    return new;
  end if;
  -- UPDATE: the row stays the same user and day, and no counter goes down
  new.user_id := old.user_id;
  new.date := old.date;
  new.swipes_used := greatest(coalesce(new.swipes_used, 0), coalesce(old.swipes_used, 0));
  new.reverse_dislikes_used := greatest(coalesce(new.reverse_dislikes_used, 0), coalesce(old.reverse_dislikes_used, 0));
  new.circle_likes_used := greatest(coalesce(new.circle_likes_used, 0), coalesce(old.circle_likes_used, 0));
  return new;
end;
$function$;

drop trigger if exists aa_protect_user_usage_counters on public.user_usage;
create trigger aa_protect_user_usage_counters
  before insert or update on public.user_usage
  for each row execute function public.protect_user_usage_counters();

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

-- 3. likes: blocks and unmatch cooldowns -------------------------------------------------------------
-- SECURITY DEFINER so it can see a block made BY the other person (RLS only shows a member their own).
create or replace function public.likes_skip_blocked_or_cooldown()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
begin
  -- service role / cron / SQL editor and admins are not restricted (same rule as chats_enforce_rules)
  if auth.role() is null or auth.role() not in ('anon', 'authenticated') then
    return new;
  end if;
  if exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin is true) then
    return new;
  end if;
  if exists (select 1 from public.blocks b
             where (b.blocker_id = new.liker_id and b.blocked_id = new.liked_id)
                or (b.blocker_id = new.liked_id and b.blocked_id = new.liker_id))
     or exists (select 1 from public.match_cooldowns c
                where c.user1_id = least(new.liker_id, new.liked_id)
                  and c.user2_id = greatest(new.liker_id, new.liked_id)
                  and c.expires_at > now()) then
    return null; -- dropped without an error, so it never reveals a block
  end if;
  return new;
end;
$function$;

revoke all on function public.likes_skip_blocked_or_cooldown() from public, anon, authenticated;

drop trigger if exists aa_likes_skip_blocked_or_cooldown on public.likes;
create trigger aa_likes_skip_blocked_or_cooldown
  before insert on public.likes
  for each row execute function public.likes_skip_blocked_or_cooldown();

-- 4. user_subscriptions: no clearing of expires_at ---------------------------------------------------
CREATE OR REPLACE FUNCTION public.protect_subscription_entitlement()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  -- Server-side callers (edge functions, cron, admin tools) use the service role
  -- key, which connects as the Postgres 'service_role' -- always trusted.
  IF auth.role() = 'service_role' THEN
    RETURN NEW;
  END IF;

  -- Verified admins (profiles.is_admin) may manage any user's subscription,
  -- e.g. via admin_set_premium_subscription() or the admin panel.
  IF EXISTS (
    SELECT 1 FROM public.profiles WHERE id = auth.uid() AND is_admin = TRUE
  ) THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    -- A client-initiated insert may never create a premium row directly.
    -- NOTE: status defaults to 'active' at the column level and that default is
    -- relied on by the on_profile_created_subscription trigger, which inserts the
    -- default (user_id, plan_name='free') row from the user's own session right
    -- after signup -- so status is intentionally NOT checked here, only plan_name.
    IF NEW.plan_name = 'premium' THEN
      RAISE EXCEPTION 'Not permitted to self-grant a premium subscription';
    END IF;
    RETURN NEW;
  END IF;

  -- TG_OP = 'UPDATE'
  -- Block granting premium from a non-premium state.
  IF NEW.plan_name = 'premium' AND OLD.plan_name IS DISTINCT FROM 'premium' THEN
    RAISE EXCEPTION 'Not permitted to self-grant a premium subscription';
  END IF;

  -- Block extending access further into the future than it already was.
  IF NEW.expires_at IS NOT NULL
     AND (OLD.expires_at IS NULL OR NEW.expires_at > OLD.expires_at) THEN
    RAISE EXCEPTION 'Not permitted to extend subscription expiry';
  END IF;

  -- audit fix: clearing the expiry would mean "never expires" to every premium check
  IF NEW.expires_at IS NULL AND OLD.expires_at IS NOT NULL THEN
    RAISE EXCEPTION 'Not permitted to extend subscription expiry';
  END IF;

  -- Block reactivating from a state that was never entitled (only an existing
  -- 'active' or 'cancelled' -- i.e. cancelled-but-not-yet-expired -- row may be
  -- toggled back to 'active', e.g. the in-app "undo cancel" action).
  IF NEW.status = 'active' AND OLD.status NOT IN ('active', 'cancelled') THEN
    RAISE EXCEPTION 'Not permitted to activate subscription';
  END IF;

  RETURN NEW;
END;
$function$;

-- 5. send_icebreaker(): respect the unmatch cooldown -------------------------------------------------
CREATE OR REPLACE FUNCTION public.send_icebreaker(p_recipient uuid, p_message text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_me       uuid := auth.uid();
  v_lim      jsonb := public.icebreaker_limits();
  v_msg      text;
  v_premium  boolean;
  v_cap      int;
  v_days     int := (v_lim->>'window_days')::int;
  v_used     int;
  v_resets   timestamptz;
  v_match    uuid;
  v_id       uuid;
  v_expires  timestamptz;
  v_u1       uuid;
  v_u2       uuid;
  v_liked    int := 0;
begin
  if v_me is null then
    return jsonb_build_object('ok', false, 'error', 'not_authenticated');
  end if;
  if p_recipient is null or p_recipient = v_me then
    return jsonb_build_object('ok', false, 'error', 'invalid_recipient');
  end if;

  perform pg_advisory_xact_lock(hashtextextended('icebreaker:' || v_me::text, 0));

  v_msg := btrim(regexp_replace(coalesce(p_message, ''), '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F<>]', '', 'g'));
  if char_length(v_msg) < 1 or char_length(v_msg) > (v_lim->>'max_len')::int then
    return jsonb_build_object('ok', false, 'error', 'invalid_message');
  end if;

  if exists (select 1 from public.profiles p
             where p.id in (v_me, p_recipient) and coalesce(p.account_status, 'active') <> 'active')
     or (select count(*) from public.profiles p where p.id in (v_me, p_recipient)) < 2 then
    return jsonb_build_object('ok', false, 'error', 'unavailable');
  end if;

  -- already talking (a real match, or a hello either way that opened the chat): open that chat instead
  select m.id into v_match from public.matches m
  where (m.user1_id = v_me and m.user2_id = p_recipient) or (m.user1_id = p_recipient and m.user2_id = v_me)
  limit 1;
  if v_match is not null then
    return jsonb_build_object('ok', false, 'error', 'already_matched', 'match_id', v_match);
  end if;

  v_premium := public.icebreaker_is_premium(v_me);
  v_cap := case when v_premium then (v_lim->>'premium_weekly')::int else (v_lim->>'weekly')::int end;
  select w.used, w.resets_at into v_used, v_resets from public.icebreaker_window(v_me) w;

  -- blocked either way, or they already said no: report success, store nothing, spend nothing (never reveals it)
  -- audit fix: the same for the 14-day cooldown after an unmatch (discover_swipe refuses those likes too)
  if exists (select 1 from public.blocks b
             where (b.blocker_id = p_recipient and b.blocked_id = v_me) or (b.blocker_id = v_me and b.blocked_id = p_recipient))
     or exists (select 1 from public.icebreakers i
                where i.sender_id = v_me and i.recipient_id = p_recipient and i.status = 'declined')
     or exists (select 1 from public.match_cooldowns c
                where c.user1_id = least(v_me, p_recipient) and c.user2_id = greatest(v_me, p_recipient)
                  and c.expires_at > now()) then
    return jsonb_build_object('ok', true, 'silent', true, 'is_premium', v_premium,
      'limit', v_cap, 'remaining', greatest(v_cap - v_used, 0), 'resets_at', v_resets);
  end if;

  update public.icebreakers set status = 'expired', responded_at = now()
   where sender_id = v_me and recipient_id = p_recipient and status = 'pending' and expires_at <= now();
  if exists (select 1 from public.icebreakers i
             where i.sender_id = v_me and i.recipient_id = p_recipient and i.status = 'pending') then
    return jsonb_build_object('ok', false, 'error', 'already_sent');
  end if;

  if v_used >= v_cap then
    return jsonb_build_object('ok', false, 'error', 'quota_exhausted', 'is_premium', v_premium,
      'limit', v_cap, 'remaining', 0, 'resets_at', v_resets);
  end if;
  if (select count(*) from public.icebreakers where sender_id = v_me and created_at > now() - interval '1 hour')
     >= (v_lim->>'hourly')::int then
    return jsonb_build_object('ok', false, 'error', 'rate_limited');
  end if;

  -- open the conversation (no "It's a match" push for this)
  v_u1 := least(v_me, p_recipient);
  v_u2 := greatest(v_me, p_recipient);
  perform set_config('app.icebreaker_send', '1', true);
  insert into public.matches (user1_id, user2_id, user1_unread_count, user2_unread_count)
  values (v_u1, v_u2, 0, 0)
  on conflict (user1_id, user2_id) do nothing
  returning id into v_match;
  perform set_config('app.icebreaker_send', '', true);
  if v_match is null then
    return jsonb_build_object('ok', false, 'error', 'already_matched',
      'match_id', (select m.id from public.matches m where m.user1_id = v_u1 and m.user2_id = v_u2 limit 1));
  end if;

  insert into public.icebreakers (sender_id, recipient_id, message, expires_at, match_id)
  values (v_me, p_recipient, v_msg, now() + make_interval(hours => (v_lim->>'expire_hours')::int), v_match)
  returning id, expires_at into v_id, v_expires;

  -- the hello itself: the first message of that chat (normal unread count + normal message notification)
  insert into public.chats (match_id, sender_id, recipient_id, message)
  values (v_match, v_me, p_recipient, v_msg);

  -- a hello counts as a LIKE (shows in their Liked Me, can complete a mutual match). No separate "someone liked you"
  -- push: the hello message already notifies them.
  perform set_config('app.icebreaker_send', '1', true);
  insert into public.likes (liker_id, liked_id) values (v_me, p_recipient) on conflict do nothing;
  get diagnostics v_liked = row_count;
  perform set_config('app.icebreaker_send', '', true);
  update public.icebreakers set created_like = (v_liked > 0) where id = v_id;

  insert into public.icebreaker_quota as q (user_id, window_start, used)
  values (v_me, now(), 1)
  on conflict (user_id) do update
    set window_start = case when q.window_start + make_interval(days => v_days) <= now() then now() else q.window_start end,
        used         = case when q.window_start + make_interval(days => v_days) <= now() then 1 else q.used + 1 end
  returning q.window_start + make_interval(days => v_days) into v_resets;

  return jsonb_build_object('ok', true, 'id', v_id, 'match_id', v_match, 'is_premium', v_premium, 'expires_at', v_expires,
    'limit', v_cap, 'remaining', greatest(v_cap - (v_used + 1), 0), 'resets_at', v_resets);
end;
$function$;

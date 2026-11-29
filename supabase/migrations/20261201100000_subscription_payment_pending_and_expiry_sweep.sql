-- APPLIED 2026-11-29 after review (written by the final sweep, agent "rules"; the lead applies it after review).
--
-- Subscriptions: store grace periods, refunds, the hourly expiry sweep and the daily-picks Premium check.
--
-- 1. user_subscriptions_status_check rejected 'payment_pending' (23514), so google-play-webhook
--    (SUBSCRIPTION_ON_HOLD / IN_GRACE_PERIOD) and apple-app-store-webhook (DID_FAIL_TO_RENEW with a
--    billing grace period) could never store the store's grace period: the update failed, expires_at
--    stayed at the old date and the member lost Premium 30 minutes after it while the store was still
--    retrying the card. Apple's REFUND/REVOKE writes 'refunded', which was rejected too, so a refunded
--    member kept Premium. Both values are now allowed. Every entitlement check already treats
--    payment_pending as entitled until expires_at (+30 min) and 'refunded' as not entitled.
-- 2. handle_subscription_expiry() (cron "subscription-expiry-hourly-sql") only swept status 'active',
--    and swept it at expires_at with no grace. Rows that were cancelled (or payment_pending) stayed
--    plan_name='premium' forever after expiry (5 such rows on the live database). It now sweeps
--    active / cancelled / payment_pending once expires_at is more than 30 minutes past - the same
--    30-minute grace user_is_premium_now() / get_current_subscription_status() give - and treats a NULL
--    auto_renew as false (those rows were never swept before).
-- 3. (handle_payment_failure() is fixed separately in 20261201101000 - see that file for why it must wait
--    for an edge-function change.)
-- 4. compute_recommendation_picks() (daily picks) had its own Premium check without payment_pending and
--    without the 30-minute grace, and did not cap unlocked countries at 3. It now uses
--    _is_premium_now() and entitled_country_codes(), exactly like the deck and Circle.
-- 5. prevent_shared_iap_subscription(): a payment_pending row also counts as "already linked".
-- 6. One-time: run the fixed sweep so the 5 stuck premium/cancelled rows (expired between Jan and Oct
--    2026; none of them is entitled today) are tidied up.

-- 1 ------------------------------------------------------------------------------------------------
ALTER TABLE public.user_subscriptions DROP CONSTRAINT IF EXISTS user_subscriptions_status_check;
ALTER TABLE public.user_subscriptions ADD CONSTRAINT user_subscriptions_status_check
  CHECK (status = ANY (ARRAY['active'::text, 'inactive'::text, 'cancelled'::text, 'expired'::text,
                             'paused'::text, 'payment_failed'::text, 'payment_pending'::text, 'refunded'::text]));

-- 2 ------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.handle_subscription_expiry()
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  -- Same 30-minute grace as user_is_premium_now(): a renewal that lands a few minutes late never
  -- flips a paying member to free in between.
  -- Ended without renewing (cancelled, auto-renew off): 'expired'.
  UPDATE public.user_subscriptions
  SET
    status = 'expired',
    plan_name = 'free',
    updated_at = NOW()
  WHERE
    ((status IN ('active', 'cancelled') AND COALESCE(auto_renew, false) = false)
     -- check_subscription_expiry() (BEFORE UPDATE) flips status to 'expired' on any later update of an
     -- ended row but leaves plan_name = 'premium'
     OR (status = 'expired' AND plan_name = 'premium'))
    AND expires_at IS NOT NULL
    AND expires_at <= NOW() - INTERVAL '30 minutes';

  -- Should have renewed but did not (card failed), or the store's billing retry / grace period ran out:
  -- 'payment_failed'.
  UPDATE public.user_subscriptions
  SET
    status = 'payment_failed',
    plan_name = 'free',
    updated_at = NOW()
  WHERE
    ((status = 'active' AND COALESCE(auto_renew, false) = true)
     OR status = 'payment_pending'
     OR (status = 'cancelled' AND COALESCE(auto_renew, false) = true))
    AND expires_at IS NOT NULL
    AND expires_at <= NOW() - INTERVAL '30 minutes';
END;
$function$;

-- 4 ------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.compute_recommendation_picks(p_user_id uuid, p_day date DEFAULT NULL::date)
 RETURNS TABLE(profile_id uuid, slot integer, is_out_of_range boolean, out_of_range_reason text, score numeric, age integer, distance_km numeric, shared_trait text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
#variable_conflict use_column
declare
  v_self public.profiles;
  v_day date;
  v_countries text[];
  v_home text;
  v_max_km numeric;
  v_min_age integer;
  v_max_age integer;
  v_self_age integer;
  v_excluded uuid[];
  v_recent uuid[];
begin
  select * into v_self from public.profiles where id = p_user_id;
  if not found then
    return;
  end if;
  v_day := coalesce(p_day, (now() at time zone public.user_timezone(v_self.timezone, v_self.country_code))::date);

  v_home := upper(nullif(trim(coalesce(v_self.country_code, '')), ''));
  -- Same countries as the deck and Circle: home, plus up to 3 unlocked ones while Premium
  -- (_is_premium_now: active / cancelled / payment_pending, 30-minute grace).
  v_countries := coalesce(public.entitled_country_codes(p_user_id), '{}'::text[]);
  if cardinality(v_countries) = 0 then
    return;
  end if;

  v_max_km := least(greatest(coalesce(v_self.max_distance, v_self.distance_preference, 50), 1), 5000);
  v_min_age := greatest(coalesce(v_self.min_age, 18), 18);
  v_max_age := coalesce(v_self.max_age, 99);
  v_self_age := case when v_self.date_of_birth is not null then extract(year from age(v_self.date_of_birth))::int end;
  v_excluded := public.recommendation_excluded_ids(p_user_id);

  select coalesce(array_agg(distinct x), '{}') into v_recent
  from public.recommendation_picks rp, unnest(rp.profile_ids) x
  where rp.user_id = p_user_id and rp.pick_date >= v_day - 6 and rp.pick_date < v_day;

  return query
  with base as (
    select c.*,
           extract(year from age(c.date_of_birth))::int as c_age,
           case
             when upper(c.country_code) = v_home
              and v_self.latitude is not null and v_self.longitude is not null
              and c.latitude is not null and c.longitude is not null
             then round(public.calculate_distance(v_self.latitude, v_self.longitude, c.latitude, c.longitude), 1)
           end as c_dist
    from public.profiles c
    where c.id <> p_user_id
      and not (c.id = any(v_excluded))
      and c.account_status = 'active'
      and c.is_admin is not true
      -- Archived (away 30+ days) people are allowed, like Discover's archived
      -- mix-in, but rank far below anyone current - see the score below.
      and nullif(trim(coalesce(c.first_name, '')), '') is not null
      and c.date_of_birth is not null
      and upper(c.country_code) = any(v_countries)
      and (lower(coalesce(v_self.preference, 'everyone')) in ('everyone', 'both')
           or lower(c.gender) = lower(v_self.preference))
      and (lower(coalesce(c.preference, 'everyone')) in ('everyone', 'both')
           or v_self.gender is null
           or lower(c.preference) = lower(v_self.gender))
      and exists (
        select 1 from public.user_images ui
        where ui.user_id = c.id and ui.is_approved = true and ui.image_order <> -1
      )
  ), classified as (
    select b.*,
           (b.c_age between v_min_age and v_max_age) as age_ok,
           (b.c_dist is null or b.c_dist <= v_max_km) as dist_ok,
           case when b.c_age < v_min_age then v_min_age - b.c_age
                when b.c_age > v_max_age then b.c_age - v_max_age else 0 end as age_gap,
           case when b.c_dist is not null and b.c_dist > v_max_km then b.c_dist - v_max_km else 0 end as dist_over
    from base b
  ), scored as (
    select cl.*,
           public.recommendation_compat_score(
             v_self.interests, v_self.languages, v_self.relationship_intent, v_self.favorites,
             v_self.introvert_extrovert, v_self.spontaneous_planner, v_self.messy_organized,
             cl.interests, cl.languages, cl.relationship_intent, cl.favorites,
             cl.introvert_extrovert, cl.spontaneous_planner, cl.messy_organized,
             cl.c_dist)
           -- around right now beats a great match who left months ago
           + case when greatest(cl.last_app_open_at, cl.last_login_at) > now() - interval '14 days' then 0.15
                  when greatest(cl.last_app_open_at, cl.last_login_at) < now() - interval '60 days'
                       or greatest(cl.last_app_open_at, cl.last_login_at) is null then -0.2
                  else 0 end
           + case when cl.is_archived then -0.3 else 0 end
           -- the viewer fits THEIR age range too
           + case when v_self_age is null then 0
                  when v_self_age between coalesce(cl.min_age, 18) and coalesce(cl.max_age, 99) then 0.05
                  else -0.05 end
           -- not the same faces every day
           + case when cl.id = any(v_recent) then -0.35 else 0 end
           -- small stable per-day shuffle so equal scores rotate
           + (mod(abs(hashtext(p_user_id::text || v_day::text || cl.id::text)), 1000))::numeric / 1000 * 0.08
             as total
    from classified cl
    where (cl.age_ok and cl.dist_ok)
       or (not cl.age_ok and cl.dist_ok and cl.age_gap between 1 and 3)
       or (cl.age_ok and not cl.dist_ok and cl.dist_over <= greatest(25, v_max_km * 0.5))
  ), in_range as (
    select s.*, row_number() over (order by s.total desc, s.id) as rn
    from scored s where s.age_ok and s.dist_ok
  ), top_in as (
    select * from in_range where rn <= 4
  ), stretch as (
    select s.*,
           case when not s.age_ok then 'age' else 'distance' end as reason,
           s.total - s.age_gap * 0.04 - (s.dist_over / v_max_km) * 0.3 as stretch_total
    from scored s
    where not (s.age_ok and s.dist_ok)
    order by stretch_total desc, s.id
    limit 1
  ), backfill as (
    -- Nobody just outside their range: a 5th in-range person instead.
    select * from in_range where rn = 5 and not exists (select 1 from stretch)
  )
  select t.id, t.rn::int, false, null::text, round(t.total, 3), t.c_age, t.c_dist,
         public.pick_shared_trait(v_self.interests, v_self.languages, v_self.pets, v_self.relationship_intent,
                                  t.interests, t.languages, t.pets, t.relationship_intent)
  from top_in t
  union all
  select st.id, 5, true, st.reason, round(st.stretch_total, 3), st.c_age, st.c_dist,
         public.pick_shared_trait(v_self.interests, v_self.languages, v_self.pets, v_self.relationship_intent,
                                  st.interests, st.languages, st.pets, st.relationship_intent)
  from stretch st
  union all
  select bf.id, 5, false, null::text, round(bf.total, 3), bf.c_age, bf.c_dist,
         public.pick_shared_trait(v_self.interests, v_self.languages, v_self.pets, v_self.relationship_intent,
                                  bf.interests, bf.languages, bf.pets, bf.relationship_intent)
  from backfill bf
  order by 2;
end;
$function$;

-- 5 ------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.prevent_shared_iap_subscription()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_conflict_user uuid;
BEGIN
  -- Only IAP-based grants of premium carry this risk (Paystack has its own
  -- per-user saved authorization codes, which can't be shared this way).
  IF NEW.plan_name = 'premium'
     AND NEW.payment_method IN ('apple', 'google')
     AND (NEW.provider_transaction_id IS NOT NULL OR NEW.original_transaction_id IS NOT NULL) THEN

    SELECT user_id INTO v_conflict_user
    FROM public.user_subscriptions
    WHERE payment_method = NEW.payment_method
      AND user_id <> NEW.user_id
      AND plan_name = 'premium'
      AND status IN ('active', 'cancelled', 'payment_pending')
      AND (expires_at IS NULL OR expires_at > now())
      AND (
        (NEW.provider_transaction_id IS NOT NULL AND provider_transaction_id = NEW.provider_transaction_id)
        OR (NEW.original_transaction_id IS NOT NULL AND original_transaction_id = NEW.original_transaction_id)
      )
    LIMIT 1;

    IF v_conflict_user IS NOT NULL THEN
      RAISE EXCEPTION 'IAP_SUBSCRIPTION_ALREADY_LINKED: this % subscription is already active on a different account', NEW.payment_method
        USING ERRCODE = 'P0001';
    END IF;
  END IF;

  RETURN NEW;
END;
$function$;

-- 6 ------------------------------------------------------------------------------------------------
SELECT public.handle_subscription_expiry();

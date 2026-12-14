-- Matching & visibility, work package A2 (Boost upgrade, Drip Pick, Circle ranking, profile strength): SHARED HELPERS.
-- Internal functions only (nothing here is callable from the app). Everything is additive; no existing behaviour changes.
-- Names are prefixed `matching_` / `boost_` / `drip_pick_` so they never collide with the deck builder's helpers (`deck_*`).

-- Member-local clock ---------------------------------------------------------------------------------------------------------
-- Hour (0-23) / date of a moment in the member's own time zone (profiles.timezone, else the country default, else UTC).
-- A bad zone string in a profile must never break a job: fall back to UTC.
create or replace function public.matching_local_hour(p_tz text, p_cc text, p_at timestamptz)
returns int language plpgsql stable set search_path = '' as
$$
begin
  return extract(hour from (p_at at time zone public.user_timezone(p_tz, p_cc)))::int;
exception when others then
  return extract(hour from (p_at at time zone 'UTC'))::int;
end;
$$;

create or replace function public.matching_local_date(p_tz text, p_cc text, p_at timestamptz)
returns date language plpgsql stable set search_path = '' as
$$
begin
  return (p_at at time zone public.user_timezone(p_tz, p_cc))::date;
exception when others then
  return (p_at at time zone 'UTC')::date;
end;
$$;

-- Overload (SPEC "Overload"): 100+ unreviewed likes, or 8+ matches waiting on the member's reply. Computed live (cheap, bounded
-- counts). Between "enter" and "clear" the nightly member_stats flag decides (hysteresis: ends under 50 likes waiting / under 8 replies).
-- Used by: Boost start (overloaded members cannot start) and Drip Pick eligibility (not overloaded).
create or replace function public.matching_is_overloaded(p_user uuid)
returns boolean language plpgsql stable security definer set search_path = '' as
$$
declare
  o jsonb := coalesce(public.deck_cfg('deck')->'overload', '{}'::jsonb);
  v_enter int := coalesce((o->>'likes_waiting')::int, 100);
  v_clear int := coalesce((o->>'likes_clear')::int, 50);
  v_replies_max int := coalesce((o->>'replies_waiting')::int, 8);
  v_reply_days int := coalesce((public.deck_cfg('deck_extra')->>'reply_window_days')::int, 30);   -- same window as member_stats
  v_likes int;
  v_replies int;
  v_flag real;
begin
  if p_user is null then return false; end if;

  select count(*) into v_likes from (
    select 1 from public.likes l
    where l.liked_id = p_user
      and not exists (select 1 from public.likes m where m.liker_id = p_user and m.liked_id = l.liker_id)
      and not exists (select 1 from public.passes ps where ps.passer_id = p_user and ps.passed_id = l.liker_id)
      and not exists (select 1 from public.matches mt
                      where (mt.user1_id = p_user and mt.user2_id = l.liker_id) or (mt.user2_id = p_user and mt.user1_id = l.liker_id))
      and not exists (select 1 from public.blocks b
                      where (b.blocker_id = p_user and b.blocked_id = l.liker_id) or (b.blocker_id = l.liker_id and b.blocked_id = p_user))
      and exists (select 1 from public.profiles lp where lp.id = l.liker_id and lp.account_status = 'active')
    limit v_enter + 1
  ) s;

  -- matches whose last message is from the other person (sent within the stats' reply window, 30 days) and not yet answered
  select count(*) into v_replies from (
    select 1 from public.matches m
    cross join lateral (select c.sender_id, c.created_at from public.chats c where c.match_id = m.id
                        order by c.created_at desc limit 1) lc
    where (m.user1_id = p_user or m.user2_id = p_user)
      and lc.sender_id <> p_user
      and lc.created_at > now() - make_interval(days => v_reply_days)
    limit v_replies_max + 1
  ) s;

  if v_likes >= v_enter or v_replies >= v_replies_max then return true; end if;
  if v_likes < v_clear and v_replies < v_replies_max then return false; end if;

  select ms.overload_mult into v_flag from public.member_stats ms
  where ms.member_id = p_user order by ms.stat_date desc limit 1;
  return coalesce(v_flag, 1.0) < 1.0;
end;
$$;

-- The profile columns the cards read (exactly what DiscoverPage.toPotentialMatch needs; never email, face_descriptor,
-- notification, login or subscription data).
create or replace function public.matching_safe_profile(p public.profiles)
returns jsonb language sql stable set search_path = '' as
$$
  select jsonb_build_object(
    'id', p.id, 'first_name', p.first_name, 'last_name', p.last_name, 'bio', p.bio, 'city', p.city, 'country', p.country,
    'country_code', p.country_code, 'occupation', p.occupation, 'education_level', p.education_level,
    'date_of_birth', p.date_of_birth, 'interests', p.interests, 'favorites', p.favorites, 'gender', p.gender,
    'preference', p.preference, 'max_distance', p.max_distance, 'distance_preference', p.distance_preference,
    'is_verified', p.is_verified, 'latitude', p.latitude, 'longitude', p.longitude, 'fun_fact', p.fun_fact,
    'perfect_first_date', p.perfect_first_date, 'last_googled', p.last_googled, 'relationship_intent', p.relationship_intent,
    'smoking', p.smoking, 'drinking', p.drinking, 'exercise_level', p.exercise_level, 'sleeping_schedule', p.sleeping_schedule,
    'introvert_extrovert', p.introvert_extrovert, 'spontaneous_planner', p.spontaneous_planner, 'messy_organized', p.messy_organized,
    'adinkra_symbols', p.adinkra_symbols, 'created_at', p.created_at, 'last_login_at', p.last_login_at,
    'current_streak', p.current_streak, 'height_cm', p.height_cm, 'languages', p.languages, 'family_plans', p.family_plans,
    'communication_style', p.communication_style, 'love_style', p.love_style, 'pets', p.pets, 'social_media', p.social_media);
$$;

-- Up to p_n approved photo URLs, in order (first photo first).
create or replace function public.matching_card_images(p_user uuid, p_n int default 3)
returns jsonb language sql stable security definer set search_path = '' as
$$
  select coalesce(jsonb_agg(t.image_url order by t.image_order, t.created_at), '[]'::jsonb)
  from (select ui.image_url, ui.image_order, ui.created_at from public.user_images ui
        where ui.user_id = p_user and ui.is_approved = true and ui.image_order <> -1
        order by ui.image_order, ui.created_at limit greatest(1, p_n)) t;
$$;

-- "Why you're seeing this": one short, honest reason, or null. Never used for Boost cards (the caller skips them).
create or replace function public.matching_card_reason(v public.profiles, c public.profiles)
returns text language plpgsql stable set search_path = '' as
$$
declare
  v_new_h int := coalesce((public.deck_cfg('deck')->'explore'->>'new_hours')::int, 72);
  v_shared int;
begin
  if c.created_at >= now() - make_interval(hours => v_new_h) then
    return 'New here';
  end if;
  select count(*) into v_shared
  from (select distinct lower(btrim(x)) as k from unnest(coalesce(v.interests, '{}'::text[])) x where btrim(x) <> '') a
  where a.k in (select lower(btrim(y)) from unnest(coalesce(c.interests, '{}'::text[])) y);
  if v_shared >= 2 then
    return v_shared || ' shared interests';
  end if;
  if greatest(c.last_app_open_at, c.last_login_at) >= now() - interval '24 hours' then
    return 'Active today';
  end if;
  return null;
end;
$$;

revoke all on function public.matching_local_hour(text, text, timestamptz) from public, anon, authenticated;
revoke all on function public.matching_local_date(text, text, timestamptz) from public, anon, authenticated;
revoke all on function public.matching_is_overloaded(uuid) from public, anon, authenticated;
revoke all on function public.matching_safe_profile(public.profiles) from public, anon, authenticated;
revoke all on function public.matching_card_images(uuid, int) from public, anon, authenticated;
revoke all on function public.matching_card_reason(public.profiles, public.profiles) from public, anon, authenticated;

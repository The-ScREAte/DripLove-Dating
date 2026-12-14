-- NOTIFICATIONS PLAN, part 4 of 8: THE WORDING LIBRARY (check 8 of the gatekeeper: "choose the wording for this member today").
--
-- README
--  * notify_wording holds every version of every push from the spec (title <= 30 characters, body <= 90, {braces} filled from real
--    data). The OLD library (push_copy_variants / pick_push_copy) is left untouched and keeps serving members the plan is not live for.
--  * Choosing a version (notify_pick_wording), in the spec's order:
--      1 keep only versions whose condition is true NOW (conditions = named flags computed from real data by notify_flags;
--        'a&b' = both; 'kind:x' = the push's own kind; 'any' = always)
--      2 remove any version this member got in the last 7 days (14 for Away / Long gone); if that removes everything, the version
--        sent longest ago is used (a repeat beats silence)
--      3 pick the best-performing version 80% of the time (opened within 2 h / sends, needs 1,000 sends; before that the
--        most specific version leads) and another one 20% of the time
--      4 fill in names and numbers (a missing name = "Someone"; a version with another value missing is skipped); if the title is
--        over 30 characters or the body over 90, use the next version
--      5 never start two pushes on the same day with the same word (first word of today's titles)
--  * Discreet mode (member setting) replaces everything with "DripLove / You have a new notification." (done in notify_gate).
--  * Truth rules live in the data: '24 hours only' only on Drip Pick versions, 'hidden' only on the 14+ days away version, discounts
--    only on the version whose condition is a REAL discount (discount_pct + discount_end supplied by the caller), "took action"
--    only when action_taken, singular "1 like". notify_wording_lint() checks them (tested).
--  * notify_wording_stats is the performance view: sends and opens within 2 h per version. What the member then DID is in
--    notify_push_outcomes (part 8).
--
-- ROLLBACK: drop view notify_wording_stats; drop functions notify_pick_wording, notify_flags, notify_cond_true, notify_render,
--   notify_wording_lint; drop table notify_wording; re-create notify_gate from part 2 without the wording block.

create table if not exists public.notify_wording (
  id        text primary key,                                   -- 'match.first'
  type      text not null references public.notify_types(type),
  cond      text not null default 'any',
  rank      integer not null default 100,                       -- tie-break before there is data: lower = more specific = first
  title     text not null,
  body      text not null,
  active    boolean not null default true
);
alter table public.notify_wording enable row level security;
revoke all on public.notify_wording from public, anon, authenticated;

insert into public.notify_wording (id, type, cond, rank, title, body) values
  -- Message
  ('message.one',        'message', 'one&previews_on', 10, '{name}', '{preview}'),
  ('message.no_preview', 'message', 'one&previews_off', 10, '{name}', 'Sent you a message'),
  ('message.many',       'message', 'multi', 10, '{name}', '{n} new messages'),
  -- Match
  ('match.first',        'match', 'first_ever', 10, 'Your first match 💧', 'You and {name} liked each other. Say hi first.'),
  ('match.interest',     'match', 'shared_interest', 20, 'It''s mutual 💧', 'You and {name} both love {interest}. Start there.'),
  ('match.evening',      'match', 'evening', 30, 'You matched with {name}', 'Perfect timing for a first message tonight.'),
  ('match.any',          'match', 'any', 90, 'It''s mutual 💧', 'You and {name} both said yes. Make it count.'),
  -- Like
  ('like.first',         'like', 'first_ever', 10, 'Your first like 👀', 'Someone noticed you. See who in Liked Me.'),
  ('like.morning',       'like', 'morning', 20, 'You woke up to a like', 'Someone''s interested. Take a look.'),
  ('like.many',          'like', 'multi', 5, '{n} people just liked you', 'You''re turning heads. Go see who.'),
  ('like.away',          'like', 'away', 15, 'Someone liked you', 'They found you while you were away.'),
  ('like.any',           'like', 'any', 90, 'Someone just liked you 👀', 'Curious? They''re waiting in Liked Me.'),
  -- Streak
  ('streak.risk_short',  'streak_risk', 'streak_3_6', 10, 'Keep your {streak}-day streak 🔥', 'Open DripLove before midnight to keep it.'),
  ('streak.risk_long',   'streak_risk', 'streak_7p', 10, '{streak} days strong 🔥', 'Don''t break it now. Your picks are waiting.'),
  ('streak.restart',     'streak_restart', 'any', 10, 'Fresh start today', 'Day 1 of a new streak. Your picks are ready.'),
  -- Boost
  ('boost.result',       'boost_result', 'boost_result', 10, 'You turned heads 🔥', '{views} people saw you · {likes} likes'),
  ('boost.extended',     'boost_result', 'boost_extended', 10, 'Your Boost got extra time', 'It was quiet nearby, so we added 30 minutes.'),
  ('boost.returned',     'boost_result', 'boost_returned', 10, 'Your Boost is back', 'It didn''t reach 3× your usual views, so it''s on us.'),
  -- Daily drop (Drip Pick + Recommended)
  ('drop.first',         'daily_drop', 'first_pick', 10, 'Your first Drip Pick', 'Someone picked for you, and you for them.'),
  ('drop.evening',       'daily_drop', 'has_pick&evening', 30, 'Tonight''s Drip Pick: {name}', 'Picked for you, and you for them. 24 hours only.'),
  ('drop.interest',      'daily_drop', 'has_pick&shared_interest', 20, 'Your Drip Pick loves {interest}', 'Picked for you, and you for them. See who.'),
  ('drop.weekend',       'daily_drop', 'has_pick&weekend_evening', 15, 'Your weekend Drip Pick', 'One person picked just for you. 24 hours only.'),
  ('drop.less_active',   'daily_drop', 'less_active', 25, 'New picks since you left', 'Your Drip Pick and {n} Recommended are waiting.'),
  ('drop.no_pick',       'daily_drop', 'no_pick', 60, 'Your Circle is ready', '{n} new people picked for you today.'),
  -- Interest pick
  ('interest.any',       'interest_pick', 'any&has_person', 90, 'Into {interest}? Meet {name}', '{age}, loves {interest} too. Take a look.'),
  ('interest.second',    'interest_pick', 'second_of_day', 20, 'One more for you', '{name}, {age}, shares your love of {interest}.'),
  ('interest.weekend',   'interest_pick', 'weekend_evening', 15, 'Free this weekend?', '{name} loves {interest} too. Take a look.'),
  ('interest.new',       'interest_pick', 'new_member', 25, 'Someone you''d click with', '{name} also loves {interest}.'),
  ('interest.long_gone', 'interest_pick', 'long_gone', 10, 'Still into {interest}?', 'New people near you love it too.'),
  ('interest.nearby',    'interest_pick', 'away&nearby_5', 12, '{nearby} new people near you', 'Fresh faces joined since your last visit.'),
  ('interest.hidden',    'interest_pick', 'days_away_14', 8, 'Your profile is hidden for now', 'Open DripLove to get back in front of people.'),
  -- Liked Me reminder
  ('likedme.one',        'liked_me_reminder', 'one', 20, '1 like is waiting', 'Someone liked you. See who in Liked Me.'),
  ('likedme.many',       'liked_me_reminder', 'multi', 20, '{n} likes are waiting', 'Don''t keep them guessing. Open Liked Me.'),
  ('likedme.morning',    'liked_me_reminder', 'morning&multi&has_first_name', 10, 'Good morning, {first_name}', '{n} people liked you. See who.'),
  ('likedme.away',       'liked_me_reminder', 'away&multi', 5, '{n} likes while you were away', 'See who''s into you.'),
  -- Your turn / first-message reminders
  ('turn.any',           'your_turn', 'reply', 50, 'Your turn with {name}', 'A quick reply keeps it going.'),
  ('turn.evening',       'your_turn', 'reply&evening', 20, 'Don''t leave {name} on read 😉', 'Your reply could start something good.'),
  ('first.any',          'your_turn', 'first_message', 50, '{name} is one hello away', 'Break the ice with one line.'),
  ('first.interest',     'your_turn', 'first_message&shared_interest', 20, 'Ask {name} about {interest}', 'An easy first message. You both love it.'),
  ('first.second',       'your_turn', 'first_message&second_reminder', 10, 'Make the first move?', '{name} matched with you. Try: "Best trip you''ve taken?"'),
  -- Premium
  ('premium.likes',      'premium_offer', 'likes_waiting', 10, 'See who likes you', 'Premium shows every like, no guessing.'),
  ('premium.new',        'premium_offer', 'new_member_day3', 20, 'Try Premium', 'See every like and get a weekly Boost.'),
  ('premium.discount',   'premium_offer', 'real_discount', 5, 'Premium is {discount_pct}% off', 'Offer ends {discount_end}.'),
  ('premium.any',        'premium_offer', 'any', 90, 'Get seen first', 'Premium includes a free Boost every week.'),
  -- Game
  ('game.any',           'game', 'any', 90, 'This week''s game is live', 'Jump in and meet people who play along.'),
  ('game.played',        'game', 'played_before', 20, 'Your move 🎲', 'A new game is live. See who''s playing.'),
  -- Invite
  ('invite.match',       'invite', 'after_match', 10, 'Know someone single?', 'Invite them. You both get a free Boost.'),
  ('invite.boost',       'invite', 'after_boost', 10, 'Loved your Boost?', 'Invite a friend and you both get another free.'),
  ('invite.any',         'invite', 'any', 90, 'Invite a friend, get a Boost', 'When they join, you both get one free.'),
  ('invite.reward',      'invite_reward', 'inviter', 10, 'You earned a free Boost 🎉', '{friend} joined DripLove. Use it anytime.'),
  ('invite.reward_friend','invite_reward', 'invitee', 10, 'You earned a free Boost 🎉', '{friend} invited you. Use it anytime.'),
  -- Welcome and profile tips
  ('welcome.any',        'welcome', 'any', 10, 'Welcome to DripLove, {name}', 'Your profile is live and your first picks are ready.'),
  ('tip.photos',         'profile_tip', 'photos_lt3', 10, 'Add one more photo', 'Profiles with 3+ photos are shown more.'),
  ('tip.bio',            'profile_tip', 'no_bio', 20, 'Say a little about you', 'A short bio helps the right people find you.'),
  ('tip.verify',         'profile_tip', 'not_verified', 30, 'Get verified', 'Verified profiles are shown more on DripLove.'),
  -- Account and safety (always sent)
  ('account.signin',     'account', 'kind:new_signin', 10, 'New sign-in to your account', 'Not you? Secure your account now.'),
  ('account.payment',    'account', 'kind:payment_failed', 10, 'Your payment didn''t go through', 'Update it to keep Premium.'),
  ('account.ends',       'account', 'kind:premium_ends', 10, 'Premium ends in 3 days', 'Renew to keep seeing who likes you.'),
  ('account.report_act', 'account', 'kind:report_reviewed&action_taken', 10, 'Thanks for your report', 'We reviewed it and took action.'),
  ('account.report',     'account', 'kind:report_reviewed', 20, 'Thanks for your report', 'We''ve reviewed it.')
on conflict (id) do update set type = excluded.type, cond = excluded.cond, rank = excluded.rank, title = excluded.title,
  body = excluded.body, active = true;

-- Fill {braces}; a missing name reads "Someone". Returns NULL when a brace is still open (a value was missing).
create or replace function public.notify_render(p_text text, p_vars jsonb)
returns text language plpgsql immutable set search_path = '' as
$$
declare
  v_out text := p_text; k text; v text;
  v_vars jsonb := jsonb_build_object('name', 'Someone') || coalesce(p_vars, '{}'::jsonb);
begin
  for k, v in select key, value from jsonb_each_text(v_vars) loop
    if v is not null and v <> '' then v_out := replace(v_out, '{' || k || '}', v); end if;
  end loop;
  if v_out ~ '\{[a-z_]+\}' then return null; end if;
  return v_out;
end;
$$;

-- The named conditions, computed from real data.
create or replace function public.notify_flags(p_user uuid, p_type text, p_kind text, p_ctx jsonb, p_grp text, p_now timestamptz)
returns jsonb language plpgsql stable security definer set search_path = '' as
$$
declare
  v_tz text; v_local timestamp; v_hour int; v_dow int;
  v_n int := coalesce(nullif(coalesce(p_ctx ->> 'n', p_ctx ->> 'count'), '')::int, 1);
  v_first boolean := false;
  v_streak int := coalesce(nullif(p_ctx ->> 'streak', '')::int, 0);
  v_days_away numeric;
  v_previews boolean;
begin
  begin
    select public.user_timezone(p.timezone, p.country_code) into v_tz from public.profiles p where p.id = p_user;
    v_local := p_now at time zone v_tz;
  exception when others then v_local := p_now at time zone 'UTC';
  end;
  v_hour := extract(hour from v_local)::int;
  v_dow := extract(isodow from v_local)::int;
  select s.previews into v_previews from public.member_notify_settings s where s.user_id = p_user;
  v_previews := coalesce(v_previews, true);
  v_days_away := extract(epoch from (p_now - coalesce(public.user_last_open_at(p_user), p_now))) / 86400;

  v_first := case p_type
    when 'like'  then (select count(*) from public.likes l where l.liked_id = p_user) <= 1
    when 'match' then (select count(*) from public.matches m where p_user in (m.user1_id, m.user2_id)) <= 1
    when 'daily_drop' then not exists (select 1 from public.notify_recent_sent(p_user, '-infinity') r where r.ntype = 'daily_drop')
    else false end;

  return jsonb_build_object(
    'any', true,
    'first_ever', v_first,
    'first_pick', v_first and coalesce((p_ctx ->> 'has_pick')::boolean, false),
    'shared_interest', coalesce(p_ctx ->> 'interest', '') <> '',
    'morning', v_hour >= 5 and v_hour < 12,
    'evening', v_hour >= 17 and v_hour < 22,
    'weekend_evening', v_dow >= 5 and v_hour >= 17 and v_hour < 22,
    'one', v_n = 1, 'multi', v_n >= 2,
    'previews_on', v_previews, 'previews_off', not v_previews,
    'away', p_grp in ('away', 'long_gone'),
    'less_active', p_grp = 'less_active',
    'new_member', p_grp = 'new',
    'long_gone', p_grp = 'long_gone',
    'streak_3_6', v_streak between 3 and 6, 'streak_7p', v_streak >= 7,
    'has_pick', coalesce((p_ctx ->> 'has_pick')::boolean, false),
    'no_pick', not coalesce((p_ctx ->> 'has_pick')::boolean, false),
    'has_person', coalesce(p_ctx ->> 'name', '') <> '' and coalesce(p_ctx ->> 'interest', '') <> '',
    'has_first_name', coalesce(p_ctx ->> 'first_name', '') <> '',
    'second_of_day', coalesce((p_ctx ->> 'second_of_day')::boolean, false),
    'nearby_5', coalesce(nullif(p_ctx ->> 'nearby', '')::int, 0) >= 5,
    'days_away_14', v_days_away >= 14,
    'likes_waiting', coalesce((p_ctx ->> 'likes_waiting')::boolean, false),
    'new_member_day3', p_grp = 'new',
    'real_discount', coalesce(p_ctx ->> 'discount_pct', '') <> '' and coalesce(p_ctx ->> 'discount_end', '') <> '',
    'played_before', coalesce((p_ctx ->> 'played_before')::boolean, false),
    'after_match', coalesce((p_ctx ->> 'after_match')::boolean, false),
    'after_boost', coalesce((p_ctx ->> 'after_boost')::boolean, false),
    'reply', coalesce(p_ctx ->> 'reminder', '') = 'reply',
    'first_message', coalesce(p_ctx ->> 'reminder', '') = 'first_message',
    'second_reminder', coalesce((p_ctx ->> 'second_reminder')::boolean, false),
    'boost_result', coalesce(p_ctx ->> 'boost_state', 'result') = 'result',
    'boost_extended', coalesce(p_ctx ->> 'boost_state', '') = 'extended',
    'boost_returned', coalesce(p_ctx ->> 'boost_state', '') = 'returned',
    'photos_lt3', coalesce(nullif(p_ctx ->> 'photos', '')::int, 3) < 3,
    'no_bio', coalesce((p_ctx ->> 'no_bio')::boolean, false),
    'not_verified', coalesce((p_ctx ->> 'not_verified')::boolean, false),
    'action_taken', coalesce((p_ctx ->> 'action_taken')::boolean, false),
    'inviter', coalesce(p_ctx ->> 'role', '') = 'inviter',
    'invitee', coalesce(p_ctx ->> 'role', '') = 'invitee');
end;
$$;
revoke all on function public.notify_flags(uuid, text, text, jsonb, text, timestamptz) from public, anon, authenticated;

-- Is every part of a condition ('a&b&kind:x') true?
create or replace function public.notify_cond_true(p_cond text, p_flags jsonb, p_kind text)
returns boolean language sql immutable set search_path = '' as
$$
  select coalesce(bool_and(
    case when part like 'kind:%' then substr(part, 6) = lower(coalesce(p_kind, ''))
         else coalesce((p_flags ->> part)::boolean, false) end), true)
  from unnest(string_to_array(p_cond, '&')) part;
$$;

-- Performance: "works" = opened within 2 h.
create or replace view public.notify_wording_stats with (security_invoker = true) as
select l.wording_id,
       count(*) as sends,
       count(*) filter (where n.opened_at is not null
                          and n.opened_at <= l.created_at + make_interval(hours => public.notify_cfg('open_window_hours', 2)::int)) as opens_2h,
       round((count(*) filter (where n.opened_at is not null
                                 and n.opened_at <= l.created_at + make_interval(hours => public.notify_cfg('open_window_hours', 2)::int)))::numeric
             / nullif(count(*), 0), 4) as open_rate
from public.push_delivery_log l
left join public.notifications n on n.id = l.notification_id
where l.decision = 'sent' and l.wording_id is not null
group by l.wording_id;
revoke all on public.notify_wording_stats from public, anon, authenticated;

-- Choose the version (see the README). p_seed in [0,1) makes a choice repeatable (tests, replays).
create or replace function public.notify_pick_wording(p_user uuid, p_type text, p_kind text, p_ctx jsonb, p_grp text,
                                                       p_now timestamptz DEFAULT NULL, p_seed double precision DEFAULT NULL)
returns table (wording_id text, title text, body text)
language plpgsql volatile security definer set search_path = ''
as $function$
#variable_conflict use_column
declare
  v_now timestamptz := coalesce(p_now, now());
  v_flags jsonb := public.notify_flags(p_user, p_type, p_kind, p_ctx, p_grp, coalesce(p_now, now()));
  v_repeat_days integer := case when p_grp in ('away', 'long_gone') then public.notify_cfg('repeat_days_away', 14)::int
                                else public.notify_cfg('repeat_days', 7)::int end;
  v_explore double precision := public.notify_cfg('explore_pct', 20) / 100.0;
  v_seed double precision := coalesce(p_seed, random());
  v_title_max integer := public.notify_cfg('title_max', 30)::int;
  v_body_max integer := public.notify_cfg('body_max', 90)::int;
  v_min_sends integer := 1000;
  v_ids text[];
  v_pool text[];
  v_order text[];
  v_best text;
  v_pick text;
  v_today_words text[];
  r record;
  v_always boolean := coalesce((select nt.always_sent from public.notify_types nt where nt.type = p_type), false);
  v_t text; v_b text; v_word text;
  v_tz text; v_day_start timestamptz;
begin
  begin
    select public.user_timezone(p.timezone, p.country_code) into v_tz from public.profiles p where p.id = p_user;
    v_day_start := (v_now at time zone v_tz)::date::timestamp at time zone v_tz;
  exception when others then v_day_start := date_trunc('day', v_now);
  end;

  -- 1) conditions true now
  select array_agg(w.id order by w.rank, w.id) into v_ids
  from public.notify_wording w
  where w.type = p_type and w.active and public.notify_cond_true(w.cond, v_flags, p_kind);
  if v_ids is null then return; end if;

  -- 2) not in the last 7 (14) days; if nothing is left, the one sent longest ago
  select array_agg(x order by ord) into v_pool
  from unnest(v_ids) with ordinality u(x, ord)
  where not exists (select 1 from public.notify_recent_sent(p_user, v_now - make_interval(days => v_repeat_days)) s where s.wording_id = x);
  if v_pool is null then
    select array[x] into v_pool
    from unnest(v_ids) with ordinality u(x, ord)
    order by coalesce((select max(s.created_at) from public.notify_recent_sent(p_user, '-infinity') s where s.wording_id = x), '-infinity'), ord
    limit 1;
  end if;

  -- 3) best performing 80%, another 20%
  select s.wording_id into v_best from public.notify_wording_stats s
   where s.wording_id = any (v_pool) and s.sends >= v_min_sends order by s.open_rate desc, s.sends desc limit 1;
  v_best := coalesce(v_best, v_pool[1]);
  if cardinality(v_pool) > 1 and v_seed < v_explore then
    v_pick := (select x from unnest(v_pool) x where x <> v_best order by md5(x || v_seed::text) limit 1);
  else
    v_pick := v_best;
  end if;
  v_order := array[v_pick] || array(select x from unnest(v_pool) x where x <> v_pick);

  -- today's first words (rule 5)
  select coalesce(array_agg(distinct s.first_word), '{}') into v_today_words
  from public.notify_recent_sent(p_user, v_day_start) s where s.first_word is not null;

  -- 4) + 5) first version that fits: values present, title <= 30, body <= 90, first word not used today
  for r in select w.id, w.title, w.body from unnest(v_order) with ordinality o(x, ord)
           join public.notify_wording w on w.id = o.x order by o.ord loop
    v_t := public.notify_render(r.title, p_ctx);
    v_b := public.notify_render(r.body, p_ctx);
    continue when v_t is null or v_b is null;
    continue when char_length(v_t) > v_title_max or char_length(v_b) > v_body_max;
    v_word := lower(regexp_replace(split_part(btrim(v_t), ' ', 1), '[^[:alnum:]]', '', 'g'));
    continue when v_word <> '' and v_word = any (v_today_words) and not v_always;   -- real people / account pushes are exempt
    return query select r.id, v_t, v_b;
    return;
  end loop;
  -- nothing fits: no wording (the sender's own text is used)
  return;
end;
$function$;
revoke all on function public.notify_pick_wording(uuid, text, text, jsonb, text, timestamptz, double precision) from public, anon, authenticated;

-- The truth/length rules, checked on the data itself (returns violations; empty = clean)
create or replace function public.notify_wording_lint()
returns table (id text, problem text)
language sql stable set search_path = '' as
$$
  with sample as (
    select w.id, w.type, w.cond, w.body,
           replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(w.title,
             '{name}', 'Abena'), '{interest}', 'hiking'), '{n}', '12'), '{streak}', '12'), '{first_name}', 'Abena'),
             '{discount_pct}', '30'), '{nearby}', '12'), '{friend}', 'Kwame'), '{views}', '120'), '{likes}', '14') as t,
           w.title
    from public.notify_wording w where w.active)
  select s.id, 'title over 30 characters with typical values' from sample s where char_length(s.t) > 30
  union all select s.id, 'body over 90 characters' from sample s where char_length(s.body) > 90
  union all select s.id, '24 hours only outside Drip Pick' from sample s
    where s.body ilike '%24 hours only%' and (s.type <> 'daily_drop' or s.cond not like '%has_pick%')
  union all select s.id, 'profile hidden claim without 14 days away' from sample s
    where (s.title ilike '%hidden%' or s.body ilike '%hidden%') and s.cond not like '%days_away_14%'
  union all select s.id, 'discount claim without a real discount' from sample s
    where (s.title ilike '%off%' or s.body ilike '%offer ends%') and s.cond not like '%real_discount%'
  union all select s.id, 'took action without action_taken' from sample s where s.body ilike '%took action%' and s.cond not like '%action_taken%'
  union all select s.id, 'exclamation mark' from sample s where s.title like '%!%' or s.body like '%!%'
  union all select s.id, 'ALL CAPS word' from sample s where s.title ~ '\m[A-Z]{4,}\M'
  union all select s.id, 'guilt wording' from sample s where s.title || ' ' || s.body ~* '(we miss you|don''t leave us)';
$$;

-- Step 8 of the gate: the words of a push that WILL go out.  Discreet mode wins over everything (and applies to every member who
-- switched it on, live or not); otherwise live members with the wording layer get the library's version.  Anything else keeps
-- the sender's own title/body (the edge function only replaces them when this adds title/body).
create or replace function public.notify_apply_wording(p_user uuid, p_kind text, e jsonb, p_ctx jsonb, p_now timestamptz, p_live boolean)
returns jsonb language plpgsql volatile security definer set search_path = '' as
$function$
declare
  w record;
  v_set record;
begin
  -- a live member's push that will not go out has no words; a member NOT live still sends the old way, so privacy settings apply regardless
  if p_live and e ->> 'decision' not in ('send', 'silent') then return e; end if;
  select s.discreet, s.previews into v_set from public.member_notify_settings s where s.user_id = p_user;
  -- PRIVACY FIRST, independent of wording selection: discreet hides everything; previews off never shows message text.
  if coalesce(v_set.discreet, false) then
    return e || jsonb_build_object('title', 'DripLove', 'body', 'You have a new notification.', 'wording_id', 'discreet', 'first_word', 'driplove');
  end if;
  if e ->> 'type' = 'message' and not coalesce(v_set.previews, true) and coalesce(p_ctx ->> 'flush', '') <> 'true' then
    e := e || jsonb_build_object('body', 'Sent you a message', 'force_body', true);
  end if;
  if p_live and public.notify_enabled(p_user, 'wording') then
    select * into w from public.notify_pick_wording(p_user, e ->> 'type', p_kind,
           coalesce(p_ctx, '{}'::jsonb) || jsonb_build_object('n', coalesce(e ->> 'count', p_ctx ->> 'n', '1')), e ->> 'grp', p_now);
    if w.wording_id is not null then
      return e || jsonb_build_object('title', w.title, 'body', w.body, 'wording_id', w.wording_id,
        'first_word', lower(regexp_replace(split_part(btrim(w.title), ' ', 1), '[^[:alnum:]]', '', 'g')));
    end if;
  end if;
  return e;
end;
$function$;
revoke all on function public.notify_apply_wording(uuid, text, jsonb, jsonb, timestamptz, boolean) from public, anon, authenticated;

-- NOTIFICATIONS PLAN, part 6 of 8: THE EMAIL PLAN ENGINE.
--
-- README
--  * Who gets which email and when is decided HERE (claim_notify_emails); the words/HTML are composed by the edge function
--    process-missed-notifications (shared/plan-email.ts) and queued into the EXISTING email_send_queue, which the existing sender
--    (process-email-queue) delivers with the one-click unsubscribe headers (RFC 8058), the visible unsubscribe link and - new -
--    the postal address in the footer of every marketing email.
--  * Only members for whom notify_enabled(uid, 'email') is TRUE are touched; everything else keeps today's emails.
--  * Schedule (spec): New: welcome day 0, tips day 3, Premium day 5 (not paying), first-week recap day 7. Active: weekly recap (1 a
--    week, with the invite link). Less active + Away: Premium offer every 2 weeks, "picks for you" 1 a week. Long gone: win-back on
--    days 31, 45 (only when 5+ new people joined nearby), 60, 75, 90, then stop. Gone (more than 90 days): account emails only.
--    Activity emails: new match, likes waiting, unread message (+ one reminder 3 days later) - New / Active only if push is off; Less
--    active / Away / Long gone also when the push went unopened for 24 h ("unopened" = the member has not opened the app since:
--    there is no per-notification delivery receipt, see README of notify_email_unopened).
--  * Caps (marketing): New 4 in the first 10 days; Active 1 a week; Less active 3 a week; Away 3 a week; Long gone 1 every 2 weeks.
--    Hygiene: opened the app in the last 30 days = the full amount, otherwise at most 1 a week; nothing for members who have not
--    opened for 90+ days (they are the Gone group). At most ONE plan email per member per day. An email never repeats a push about
--    the same thing the same day (notify_email_push_types). Account emails (sign-in codes, receipts, ...) never pass through here and
--    never count.
--  * Complaints: record_email_complaint(email, source) stores a spam complaint; notify_email_cutback() turns TRUE when complaints /
--    marketing emails sent (30 days, at least 500 sent) reaches 0.2%: then every member gets at most 1 marketing email per 14 days.
--    NOTHING CALLS record_email_complaint YET: the SMTP provider offers no feedback loop here, so this is the documented hook (wire it
--    to a feedback-loop mailbox or the provider webhook). The 0.1% target needs that wiring.
--  * Marketing emails are refused until deck_config 'notify'.email.postal_address is filled in (CAN-SPAM).
--  * claim_notify_emails is DRY-RUN by default and idempotent: every claim is a notify_email_log row with a unique
--    (member, type, ref), so a re-run cannot send the same email twice.
--
-- ROLLBACK: drop functions claim_notify_emails, notify_email_mark, notify_email_cutback, record_email_complaint, notify_email_push_types;
--   drop tables notify_email_log, notify_email_templates, email_complaint_log.

create table if not exists public.notify_email_templates (
  type      text primary key,
  marketing boolean not null,
  priority  integer not null,            -- lower = first when several are due the same day
  subject   text not null,               -- <= 40 characters
  preview   text not null,
  headline  text not null,
  button    text not null,
  url_path  text not null default ''     -- appended to https://www.driplove.love
);
alter table public.notify_email_templates enable row level security;
revoke all on public.notify_email_templates from public, anon, authenticated;

insert into public.notify_email_templates (type, marketing, priority, subject, preview, headline, button, url_path) values
  ('new_match',          false, 1,  'You matched with {name}',               'You both said yes. Make the first move.',            'It''s mutual.',                                'Say hi',            '/?tab=chat'),
  ('unread_message',     false, 2,  '{name} sent you a message',             'Reply in DripLove.',                                 'You have a new message.',                      'Read it',           '/?tab=chat'),
  ('unread_reminder',    false, 3,  '{name} is still waiting on a reply',    'Pick up where you left off.',                        'Your chat is waiting.',                        'Reply',             '/?tab=chat'),
  ('likes_waiting',      false, 4,  '{people} liked you',                  'They''re waiting in Liked Me.',                      'People are noticing you.',                     'See who',           '/?tab=liked'),
  ('welcome',            true,  5,  'Welcome to DripLove, {name}',           'Your first picks are ready.',                        'You''re in. Here''s how DripLove works.',      'See my picks',      ''),
  ('tips',               true,  6,  '3 ways to get seen more',               'Small changes that put you in front of more people.','Add 3 photos, get verified, reply within a day.','Update my profile', '/?tab=profile'),
  ('premium_new',        true,  7,  'See who likes you',                     'Every like, plus a free Boost each week.',           'Premium puts you first.',                      'Try Premium',       '/?tab=premium'),
  ('recap_first_week',   true,  8,  'Your first week on DripLove',           '{summary}',                                          'Your first week, in numbers.',                 'See my week',       ''),
  ('winback_31',         true,  9,  'Your profile is hidden for now',        'Open DripLove to be seen again.',                    'People can''t see you right now.',             'Come back',         ''),
  ('winback_45',         true,  9,  '{n} new people near you',               'Fresh faces joined since you left.',                 'DripLove has grown near you.',                 'Take a look',       ''),
  ('winback_60',         true,  9,  'New: a daily Drip Pick',                'One person picked for you, and you for them.',       'Something new to try.',                        'Open DripLove',     ''),
  ('winback_75',         true,  9,  'Still looking?',                        'Your profile is one tap from being seen again.',     'We kept everything as you left it.',           'Open DripLove',     ''),
  ('winback_90',         true,  9,  'Keep getting DripLove emails?',         'One tap to stay, or we''ll stop here.',              'Your choice.',                                 'Keep emails',       ''),
  ('weekly_recap',       true,  10, 'Your week: {likes_phrase}, {matches_phrase}', 'Plus your Drip Pick and new Recommended.',     'Here''s what happened this week.',             'Open DripLove',     ''),
  ('picks_for_you',      true,  11, '{people} who love {interest}',        'Picked for you this week.',                          'New people you''d click with.',                'Take a look',       ''),
  ('premium_offer',      true,  12, 'Get seen first',                        'A free Boost every week and every like, in one plan.','Make it easier to meet someone.',             'See Premium',       '/?tab=premium')
on conflict (type) do update set marketing = excluded.marketing, priority = excluded.priority, subject = excluded.subject,
  preview = excluded.preview, headline = excluded.headline, button = excluded.button, url_path = excluded.url_path;

create table if not exists public.notify_email_log (
  id          bigint generated always as identity primary key,
  user_id     uuid not null,
  email_type  text not null,
  ref         text not null,
  marketing   boolean not null,
  status      text not null default 'claimed' check (status in ('claimed', 'queued')),
  created_at  timestamptz not null default now(),
  unique (user_id, email_type, ref)
);
create index if not exists notify_email_log_user_idx on public.notify_email_log (user_id, created_at desc);
alter table public.notify_email_log enable row level security;
revoke all on public.notify_email_log from public, anon, authenticated;

create table if not exists public.email_complaint_log (
  id         bigint generated always as identity primary key,
  email      text not null,
  source     text,
  at         timestamptz not null default now()
);
alter table public.email_complaint_log enable row level security;
revoke all on public.email_complaint_log from public, anon, authenticated;

-- The hook for spam complaints (feedback loop / provider webhook). Also unsubscribes the address from marketing mail.
create or replace function public.record_email_complaint(p_email text, p_source text DEFAULT NULL)
returns void language plpgsql security definer set search_path = '' as
$$
begin
  insert into public.email_complaint_log (email, source) values (lower(btrim(p_email)), p_source);
  insert into public.email_suppression_list (email, reason, last_error)
  values (lower(btrim(p_email)), 'unsubscribed', 'Spam complaint (' || coalesce(p_source, 'unknown') || ')')
  on conflict (email) do update set reason = 'unsubscribed', released_at = null, released_reason = null;
end;
$$;
revoke all on function public.record_email_complaint(text, text) from public, anon, authenticated;
grant execute on function public.record_email_complaint(text, text) to service_role;

-- TRUE when the complaint rate has reached the cut-back level (0.2% of marketing emails in 30 days, at least 500 sent).
create or replace function public.notify_email_cutback()
returns boolean language sql stable security definer set search_path = '' as
$$
  select coalesce((
    select s.sent >= 500 and (c.n::numeric / s.sent) * 100 >= coalesce((public.deck_cfg('notify') -> 'email' ->> 'complaint_cutback_pct')::numeric, 0.2)
    from (select count(*) as sent from public.email_send_queue q where q.kind = 'marketing' and q.status = 'sent' and q.sent_at > now() - interval '30 days') s,
         (select count(*) as n from public.email_complaint_log where at > now() - interval '30 days') c), false);
$$;
revoke all on function public.notify_email_cutback() from public, anon, authenticated;

-- Which push types are "the same thing" as an email type (an email never repeats a push about it the same day).
create or replace function public.notify_email_push_types(p_email_type text)
returns text[] language sql immutable set search_path = '' as
$$
  select case
    when p_email_type = 'new_match' then array['match']
    when p_email_type = 'likes_waiting' then array['like', 'liked_me_reminder']
    when p_email_type in ('unread_message', 'unread_reminder') then array['message', 'your_turn']
    when p_email_type = 'welcome' then array['welcome']
    when p_email_type in ('premium_new', 'premium_offer') then array['premium_offer']
    when p_email_type = 'tips' then array['profile_tip']
    when p_email_type in ('picks_for_you') then array['interest_pick', 'daily_drop']
    when p_email_type like 'winback%' then array['interest_pick', 'daily_drop']
    else array[]::text[] end;
$$;

-- "1 person" / "12 people", "1 like" / "3 likes": the numbers in a subject are always grammatical.
create or replace function public.notify_count_phrase(p_n integer, p_one text, p_many text)
returns text language sql immutable set search_path = '' as
$$ select p_n || ' ' || case when p_n = 1 then p_one else p_many end $$;

create or replace function public.notify_email_mark(p_ids bigint[], p_status text DEFAULT 'queued')
returns void language plpgsql security definer set search_path = '' as
$$
begin
  if p_status = 'released' then
    delete from public.notify_email_log where id = any (p_ids) and status = 'claimed';
  else
    update public.notify_email_log set status = 'queued' where id = any (p_ids);
  end if;
end;
$$;
revoke all on function public.notify_email_mark(bigint[], text) from public, anon, authenticated;
grant execute on function public.notify_email_mark(bigint[], text) to service_role;

-- The engine.  One email per member per run at most (the highest priority one that is due and within the caps).
create or replace function public.claim_notify_emails(p_max integer DEFAULT 200, p_only_users uuid[] DEFAULT NULL,
                                                      p_dry_run boolean DEFAULT true, p_now timestamptz DEFAULT NULL)
returns table (user_id uuid, email text, first_name text, email_type text, ref text, marketing boolean, subject text, preview text,
               headline text, button text, url_path text, vars jsonb, log_id bigint, postal_address text)
language plpgsql security definer set search_path = ''
as $function$
#variable_conflict use_column
declare
  v_now timestamptz := coalesce(p_now, now());
  v_cfg jsonb := coalesce(public.deck_cfg('notify') -> 'email', '{}'::jsonb);
  v_postal text := coalesce(v_cfg ->> 'postal_address', '');
  v_cutback boolean := public.notify_email_cutback();
  u record;
  t record;
  v_returned integer := 0;
  v_tz text; v_local timestamp; v_day date; v_day_start timestamptz; v_dow integer; v_member_day integer;
  v_days_open integer;
  v_push_off boolean;
  v_engaged boolean;
  v_mk_7d integer; v_mk_14d integer; v_mk_first10 integer; v_act_likes_7d integer;
  v_cap_ok boolean;
  v_type text; v_ref text; v_vars jsonb; v_due boolean;
  v_n integer; v_likes integer; v_views integer; v_matches integer; v_interest text; v_name text; v_oldest timestamptz;
  v_log bigint;
  v_premium boolean;
  v_pushed_today boolean;
  c record;
  m record;
  w integer;
begin
  if not p_dry_run then
    delete from public.notify_email_log l where l.status = 'claimed' and l.created_at < now() - interval '30 minutes';
  end if;

  for u in
    select p.id as uid, lower(btrim(p.email)) as em, p.first_name as fn, p.created_at, p.country_code, p.interests, g.grp, g.last_open_at,
           public.user_timezone(p.timezone, p.country_code) as tz
    from public.profiles p
    join public.notify_member_groups g on g.user_id = p.id
    where coalesce(p.account_status, 'active') = 'active' and p.is_admin is not true
      and p.email ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
      and (g.grp <> 'gone' or not exists (select 1 from public.notify_email_log l0 where l0.user_id = p.id and l0.email_type = 'winback_90'))   -- Gone: only the final day-90 email, once
      and (p_only_users is null or p.id = any (p_only_users))
      and public.notify_enabled(p.id, 'email')
      and not exists (select 1 from public.email_suppression_list s where s.email = lower(btrim(p.email)) and s.released_at is null)
    order by random()   -- fair: a different slice of members each run
    limit greatest(p_max, 1) * 20
  loop
    exit when v_returned >= p_max;
    begin
      begin v_local := v_now at time zone u.tz; exception when others then v_local := v_now at time zone 'UTC'; u.tz := 'UTC'; end;
      v_day := v_local::date; v_dow := extract(isodow from v_local)::int;
      v_day_start := v_day::timestamp at time zone u.tz;
      v_member_day := v_day - (u.created_at at time zone u.tz)::date;
      v_days_open := floor(extract(epoch from (v_now - coalesce(u.last_open_at, u.created_at))) / 86400);
      v_engaged := coalesce(u.last_open_at, u.created_at) > v_now - make_interval(days => coalesce((v_cfg ->> 'engaged_days')::int, 30));
      v_premium := public.user_is_premium_now(u.uid);
      v_push_off := not exists (select 1 from public.push_tokens k where k.user_id = u.uid)
                    or exists (select 1 from public.profiles q where q.id = u.uid and q.notification_permission = 'denied');

      -- one plan email per member per day
      continue when exists (select 1 from public.notify_email_log l where l.user_id = u.uid and l.created_at >= v_day_start and l.created_at <= v_now);

      -- marketing counters
      select count(*) filter (where l.marketing and l.created_at > v_now - interval '7 days'),
             count(*) filter (where l.marketing and l.created_at > v_now - interval '14 days'),
             count(*) filter (where l.marketing and l.created_at >= u.created_at and l.created_at < u.created_at + interval '10 days'),
             count(*) filter (where l.email_type = 'likes_waiting' and l.created_at > v_now - interval '7 days')
        into v_mk_7d, v_mk_14d, v_mk_first10, v_act_likes_7d
      from public.notify_email_log l where l.user_id = u.uid and l.created_at > least(v_now - interval '14 days', u.created_at);

      v_type := null; v_ref := null; v_vars := '{}'::jsonb;

      for t in select * from public.notify_email_templates order by priority, type loop
        continue when u.grp = 'gone' and t.type <> 'winback_90';
        v_due := false; v_vars := jsonb_build_object('name', public.push_name(u.fn));
        v_ref := null;

        -- ---------- activity emails (not marketing) ----------
        if t.type = 'new_match' then
          select m2.id, m2.created_at, pp.first_name into m
          from public.matches m2
          join public.profiles pp on pp.id = case when m2.user1_id = u.uid then m2.user2_id else m2.user1_id end
          where u.uid in (m2.user1_id, m2.user2_id) and m2.created_at > v_now - interval '72 hours'
            and pp.account_status = 'active'
            and coalesce(u.last_open_at, '-infinity') < m2.created_at
            and (case when u.grp in ('new', 'active') then v_push_off and m2.created_at < v_now - interval '10 minutes'
                      else (v_push_off and m2.created_at < v_now - interval '10 minutes') or m2.created_at < v_now - interval '24 hours' end)
            and not exists (select 1 from public.notify_email_log l where l.user_id = u.uid and l.email_type = 'new_match' and l.ref = m2.id::text)
          order by m2.created_at desc limit 1;
          if m.id is not null then
            v_due := true; v_ref := m.id::text; v_vars := v_vars || jsonb_build_object('name', public.push_name(m.first_name));
          end if;

        elsif t.type in ('unread_message', 'unread_reminder') then
          select x.match_id, x.sender_id, x.first_at, pp.first_name into c
          from (select ch.match_id, ch.sender_id, min(ch.created_at) as first_at
                from public.chats ch
                where ch.recipient_id = u.uid and not coalesce(ch.is_read, false) and ch.created_at > v_now - interval '10 days'
                group by ch.match_id, ch.sender_id) x
          join public.profiles pp on pp.id = x.sender_id
          where pp.account_status = 'active'
            and ((t.type = 'unread_message'
                  and (case when v_push_off then x.first_at < v_now - interval '10 minutes' else x.first_at < v_now - interval '24 hours' end)
                  and not exists (select 1 from public.notify_email_log l where l.user_id = u.uid and l.email_type = 'unread_message' and l.ref = x.match_id::text))
              or (t.type = 'unread_reminder'
                  and exists (select 1 from public.notify_email_log l where l.user_id = u.uid and l.email_type = 'unread_message' and l.ref = x.match_id::text
                              and l.created_at < v_now - interval '3 days')
                  and not exists (select 1 from public.notify_email_log l where l.user_id = u.uid and l.email_type = 'unread_reminder' and l.ref = x.match_id::text)))
          order by x.first_at limit 1;
          if c.match_id is not null then
            v_due := true; v_ref := c.match_id::text; v_vars := v_vars || jsonb_build_object('name', public.push_name(c.first_name));
          end if;

        elsif t.type = 'likes_waiting' then
          select count(*)::int, min(ul.liked_at) into v_n, v_oldest
          from public.undecided_likers(u.uid, v_now) ul
          where not exists (select 1 from public.notify_liked_me_seen s where s.user_id = u.uid and s.seen_at >= ul.liked_at);
          if coalesce(v_n, 0) > 0
             and coalesce(u.last_open_at, '-infinity') < v_oldest
             and (case when u.grp in ('new', 'active') then v_push_off else v_push_off or v_oldest < v_now - interval '24 hours' end)
             and v_act_likes_7d < (case when u.grp in ('new', 'active', 'less_active') then 2 else 1 end) then
            v_due := true; v_ref := v_day::text; v_vars := v_vars || jsonb_build_object('n', v_n, 'people', public.notify_count_phrase(v_n, 'person', 'people'));
          end if;

        -- ---------- marketing emails ----------
        elsif t.type = 'welcome' then
          v_due := u.grp = 'new' and v_member_day = 0; v_ref := 'once';
        elsif t.type = 'tips' then
          v_due := u.grp = 'new' and v_member_day = 3; v_ref := 'once';
        elsif t.type = 'premium_new' then
          v_due := u.grp = 'new' and v_member_day = 5 and not v_premium; v_ref := 'once';
        elsif t.type = 'recap_first_week' then
          if u.grp = 'new' and v_member_day = 7 then
            select count(*)::int into v_views from public.profile_views pv where pv.viewed_id = u.uid and pv.created_at >= u.created_at;
            select count(*)::int into v_likes from public.likes lk where lk.liked_id = u.uid and lk.created_at >= u.created_at;
            if v_views > 0 or v_likes > 0 then
              v_due := true; v_ref := 'once';
              v_vars := v_vars || jsonb_build_object('summary',
                case when v_likes > 0 then public.notify_count_phrase(v_views, 'person', 'people') || ' saw you; ' || v_likes || ' liked you.' else public.notify_count_phrase(v_views, 'person', 'people') || ' saw your profile.' end);
            end if;
          end if;
        elsif t.type = 'weekly_recap' then
          if u.grp = 'active' and v_dow = 1 + mod(abs(hashtext(u.uid::text)), 7) then
            select count(*)::int into v_likes from public.likes lk where lk.liked_id = u.uid and lk.created_at > v_now - interval '7 days';
            select count(*)::int into v_matches from public.matches mm where u.uid in (mm.user1_id, mm.user2_id) and mm.created_at > v_now - interval '7 days';
            if v_likes > 0 or v_matches > 0 then
              v_due := true; v_ref := to_char(v_day, 'IYYY-"W"IW');
              v_vars := v_vars || jsonb_build_object('likes', v_likes, 'matches', v_matches, 'likes_phrase', public.notify_count_phrase(v_likes, 'like', 'likes'), 'matches_phrase', public.notify_count_phrase(v_matches, 'match', 'matches'), 'invite_code', public.invite_code_for(u.uid));
            end if;
          end if;
        elsif t.type = 'premium_offer' then
          v_due := u.grp in ('less_active', 'away') and not v_premium
                   and not exists (select 1 from public.notify_email_log l where l.user_id = u.uid and l.email_type = 'premium_offer' and l.created_at > v_now - interval '14 days');
          v_ref := to_char(v_day, 'IYYY-"W"IW');
        elsif t.type = 'picks_for_you' then
          if u.grp in ('less_active', 'away')
             and not exists (select 1 from public.notify_email_log l where l.user_id = u.uid and l.email_type = 'picks_for_you' and l.created_at > v_now - interval '7 days') then
            select count(*)::int, (array_agg(public.notify_shared_interest(u.interests, cp.interests)) filter (where public.notify_shared_interest(u.interests, cp.interests) is not null))[1]
              into v_n, v_interest
            from public.profiles cp
            where cp.created_at > v_now - interval '14 days' and cp.account_status = 'active' and cp.is_archived is not true and cp.id <> u.uid
              and cp.country_code = u.country_code and public.notify_shared_interest(u.interests, cp.interests) is not null;
            if coalesce(v_n, 0) >= 1 then
              v_due := true; v_ref := to_char(v_day, 'IYYY-"W"IW'); v_vars := v_vars || jsonb_build_object('n', v_n, 'people', public.notify_count_phrase(v_n, 'person', 'people'), 'interest', v_interest);
            end if;
          end if;
        elsif t.type like 'winback_%' then
          w := substr(t.type, 9)::int;
          if u.grp in ('long_gone', 'gone') and v_days_open >= w and (w = 90 or v_days_open < w + 7)
             and not exists (select 1 from public.notify_email_log l where l.user_id = u.uid and l.email_type = t.type) then
            if w = 45 then
              select count(*)::int into v_n from public.profiles cp
              where cp.created_at > coalesce(u.last_open_at, u.created_at) and cp.account_status = 'active' and cp.country_code = u.country_code and cp.id <> u.uid;
              v_due := coalesce(v_n, 0) >= 5; v_vars := v_vars || jsonb_build_object('n', v_n);
            else
              v_due := true;
            end if;
            v_ref := 'once';
          end if;
        end if;

        continue when not v_due;

        -- ---------- caps ----------
        if t.marketing then
          if v_postal = '' then continue; end if;                                   -- CAN-SPAM: no marketing without a postal address
          if not v_engaged and v_mk_7d >= 1 then continue; end if;                  -- not opened in 30 days: at most 1 a week
          if v_cutback and v_mk_14d >= coalesce((v_cfg ->> 'cutback_cap_days')::int, 14) / 14 then continue; end if;   -- complaints at 0.2%: 1 per 14 days
          v_cap_ok := case u.grp
            when 'new'         then v_mk_first10 < 4
            when 'active'      then v_mk_7d < 1
            when 'less_active' then v_mk_7d < 3
            when 'away'        then v_mk_7d < 3
            when 'long_gone'   then v_mk_14d < 1
            when 'gone'        then v_mk_14d < 1   -- only the final day-90 email gets here
            else false end;
          continue when not v_cap_ok;
        end if;
        -- never repeat a push about the same thing the same day
        select exists (select 1 from public.notify_recent_sent(u.uid, v_day_start) r where r.ntype = any (public.notify_email_push_types(t.type))) into v_pushed_today;
        continue when v_pushed_today;

        v_type := t.type;
        exit;
      end loop;

      continue when v_type is null;

      select * into t from public.notify_email_templates where type = v_type;
      v_log := null;
      if not p_dry_run then
        insert into public.notify_email_log (user_id, email_type, ref, marketing) values (u.uid, v_type, v_ref, t.marketing)
        on conflict (user_id, email_type, ref) do nothing returning id into v_log;
        continue when v_log is null;
      end if;
      v_returned := v_returned + 1;
      return query select u.uid, u.em, u.fn, v_type, v_ref, t.marketing,
        public.notify_render(t.subject, v_vars), public.notify_render(t.preview, v_vars), t.headline, t.button, t.url_path, v_vars, v_log, v_postal;
    exception when others then
      raise warning 'claim_notify_emails: skipped % (%)', u.uid, sqlerrm;
    end;
  end loop;
end;
$function$;
revoke all on function public.claim_notify_emails(integer, uuid[], boolean, timestamptz) from public, anon, authenticated;
grant execute on function public.claim_notify_emails(integer, uuid[], boolean, timestamptz) to service_role;

-- Marketing emails go out with the postal address; the edge function reads it from here. Fill it in before switching the email layer on:
--   update public.deck_config set value = jsonb_set(value, '{email,postal_address}', to_jsonb('<company name, street, city, country>'::text)) where key = 'notify';

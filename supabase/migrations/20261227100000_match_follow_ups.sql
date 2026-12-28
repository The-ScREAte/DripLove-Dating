-- MATCH FOLLOW-UPS & SUCCESS STORIES
--
-- 1. Detection: a trigger on new chat messages spots four milestones, counted only when BOTH members take part:
--    phone number asked + shared, social handle asked + shared, a date asked + accepted, a call asked + accepted.
--    A request with no answer within the window, or a "no", does not count. Only match id, milestone type and time
--    are stored - never message text, numbers or handles. One row per match and milestone (no duplicates).
--    If either member switched detection off (Settings), nothing is detected for their matches.
-- 2. Follow-up: about 48 hours later (or the day after a date that named a day) both members get a push
--    "You & {name}: time to follow up 👀" and a private follow-up card on next app open. Skipped when the match is
--    gone, either blocked or reported the other, or either opted out.
-- 3. Success stories: only after "Great". Each member submits their own part; parts of one match merge into one
--    story card for admin review. Withdrawing deletes that member's part straight away.
-- Admins never get chat text from any of this.

-- ---------------------------------------------------------------------------------------------------------------
-- Settings and config
-- ---------------------------------------------------------------------------------------------------------------

create table if not exists public.member_milestone_settings (
  user_id uuid primary key references auth.users (id) on delete cascade,
  detection_enabled boolean not null default true,
  notice_seen_at timestamptz,
  updated_at timestamptz not null default now()
);
alter table public.member_milestone_settings enable row level security;
drop policy if exists "Members read their own milestone settings" on public.member_milestone_settings;
create policy "Members read their own milestone settings" on public.member_milestone_settings
  for select to authenticated using (user_id = auth.uid());

insert into public.deck_config (key, value)
values ('follow_up', jsonb_build_object(
  'enabled', true,                 -- detection + follow-ups on/off for everyone
  'delay_hours', 48,               -- follow-up this long after a milestone
  'date_followup_hour_utc', 12,    -- a date that named a day: follow up the day after, at this UTC hour
  'remind_after_days', 3,          -- "Not yet, still planning to" asks again after this many days
  'dismiss_hours', 24,             -- a closed (dismissed) card comes back after this many hours
  'max_reminders', 2,              -- at most this many reminders per member per milestone
  'request_window_hours', 72       -- an answer must come within this many hours of the request
))
on conflict (key) do nothing;

create or replace function public.follow_up_cfg()
returns jsonb language sql stable security definer set search_path to '' as $$
  select jsonb_build_object('enabled', true, 'delay_hours', 48, 'date_followup_hour_utc', 12, 'remind_after_days', 3,
                            'dismiss_hours', 24, 'max_reminders', 2, 'request_window_hours', 72)
         || coalesce((select c.value from public.deck_config c where c.key = 'follow_up'), '{}'::jsonb);
$$;

-- Who the feature is live for: 'off', 'test' (test accounts only, like the notifications rollout) or 'live' (everyone).
-- Older configs only had "enabled": true = live, false = off.
create or replace function public.follow_up_mode()
returns text language sql stable security definer set search_path to '' as $$
  select case when c ->> 'mode' in ('off', 'test', 'live') then c ->> 'mode'
              when coalesce((c ->> 'enabled')::boolean, true) then 'live' else 'off' end
  from (select public.follow_up_cfg() as c) x;
$$;

create or replace function public.follow_up_live_for(p_user uuid)
returns boolean language sql stable security definer set search_path to '' as $$
  select case public.follow_up_mode() when 'live' then true when 'test' then public.is_test_member(p_user) else false end;
$$;

create or replace function public.milestone_detection_on(p_user uuid)
returns boolean language sql stable security definer set search_path to '' as $$
  select coalesce((select s.detection_enabled from public.member_milestone_settings s where s.user_id = p_user), true);
$$;

-- ---------------------------------------------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------------------------------------------

-- An open request ("can I get your number?") waiting for the other member. No text: who asked, what, when.
create table if not exists public.match_milestone_pending (
  match_id uuid not null references public.matches (id) on delete cascade,
  milestone text not null check (milestone in ('phone', 'handle', 'date', 'call')),
  requester_id uuid not null,
  requested_at timestamptz not null default now(),
  accepted_at timestamptz,   -- the other member said yes (phone/handle: the number or handle may follow)
  shared_at timestamptz,     -- the requester shared their own number/handle with the request
  date_on date,              -- a date request that named a day ("Saturday")
  primary key (match_id, milestone, requester_id)
);
alter table public.match_milestone_pending enable row level security;  -- no policies: server only

create table if not exists public.match_milestones (
  id uuid primary key default gen_random_uuid(),
  match_id uuid not null,    -- no FK: the record outlives an unmatch for the admin stats
  milestone text not null check (milestone in ('phone', 'handle', 'date', 'call')),
  occurred_at timestamptz not null default now(),
  date_on date,
  follow_up_at timestamptz not null,
  status text not null default 'waiting' check (status in ('waiting', 'notified', 'skipped')),
  skip_reason text,
  notified_at timestamptz,
  unique (match_id, milestone)
);
alter table public.match_milestones enable row level security;  -- no policies: server + admin functions only
create index if not exists match_milestones_due_idx on public.match_milestones (follow_up_at) where status = 'waiting';

create table if not exists public.match_follow_ups (
  id uuid primary key default gen_random_uuid(),
  milestone_id uuid not null references public.match_milestones (id) on delete cascade,
  match_id uuid not null,
  user_id uuid not null references auth.users (id) on delete cascade,
  partner_id uuid not null,
  milestone text not null,
  status text not null default 'open'
    check (status in ('open', 'awaiting_plan', 'awaiting_rating', 'awaiting_story', 'reminding', 'answered', 'closed')),
  show_after timestamptz not null default now(),
  reminders_used int not null default 0,
  reminder_pushed_for int not null default 0,
  did_it boolean,
  still_plan boolean,
  rating text check (rating in ('great', 'okay', 'not_good')),
  note text check (char_length(note) <= 500),
  story_choice text check (story_choice in ('yes', 'no')),
  shown_at timestamptz,
  answered_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (milestone_id, user_id)
);
alter table public.match_follow_ups enable row level security;
drop policy if exists "Members read their own follow-ups" on public.match_follow_ups;
create policy "Members read their own follow-ups" on public.match_follow_ups
  for select to authenticated using (user_id = auth.uid());
create index if not exists match_follow_ups_user_idx on public.match_follow_ups (user_id, show_after);

create table if not exists public.success_stories (
  id uuid primary key default gen_random_uuid(),
  match_id uuid not null unique,
  status text not null default 'pending_review'
    check (status in ('pending_review', 'approved', 'published', 'rejected', 'withdrawn')),
  admin_note text,
  reviewed_by uuid,
  reviewed_at timestamptz,
  published_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.success_stories enable row level security;
drop policy if exists "Admins read success stories" on public.success_stories;
create policy "Admins read success stories" on public.success_stories
  for select to authenticated using (exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin is true));

create table if not exists public.success_story_parts (
  id uuid primary key default gen_random_uuid(),
  story_id uuid not null references public.success_stories (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  follow_up_id uuid references public.match_follow_ups (id) on delete set null,
  note text check (char_length(note) <= 2000),
  feeling text check (char_length(feeling) <= 300),
  display_name text not null default 'first_name' check (display_name in ('first_name', 'initials', 'anonymous')),
  consent_publish boolean not null,
  media jsonb not null default '[]'::jsonb,
  submitted_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (story_id, user_id)
);
alter table public.success_story_parts enable row level security;
drop policy if exists "Members read their own story parts" on public.success_story_parts;
create policy "Members read their own story parts" on public.success_story_parts
  for select to authenticated using (user_id = auth.uid());
drop policy if exists "Admins read story parts" on public.success_story_parts;
create policy "Admins read story parts" on public.success_story_parts
  for select to authenticated using (exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin is true));

-- Private bucket for story photos/videos: <user id>/<file>. Read through signed URLs only.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('success-stories', 'success-stories', false, 52428800,
        array['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif', 'video/mp4', 'video/quicktime', 'video/webm'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "Members upload their own story media" on storage.objects;
create policy "Members upload their own story media" on storage.objects for insert to authenticated
  with check (bucket_id = 'success-stories' and (storage.foldername(name))[1] = auth.uid()::text);
drop policy if exists "Members read their own story media" on storage.objects;
create policy "Members read their own story media" on storage.objects for select to authenticated
  using (bucket_id = 'success-stories' and (storage.foldername(name))[1] = auth.uid()::text);
drop policy if exists "Members delete their own story media" on storage.objects;
create policy "Members delete their own story media" on storage.objects for delete to authenticated
  using (bucket_id = 'success-stories' and (storage.foldername(name))[1] = auth.uid()::text);
drop policy if exists "Admins read story media" on storage.objects;
create policy "Admins read story media" on storage.objects for select to authenticated
  using (bucket_id = 'success-stories' and exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin is true));

-- ---------------------------------------------------------------------------------------------------------------
-- Detection
-- ---------------------------------------------------------------------------------------------------------------

-- Lower case, curly quotes made plain, links removed, stretched letters collapsed ("pleeease" -> "plese",
-- "call" -> "cal"): the patterns below are written in that collapsed form.
create or replace function public.milestone_norm(p text)
returns text language sql immutable set search_path to '' as $$
  select btrim(regexp_replace(regexp_replace(regexp_replace(
           translate(lower(coalesce(p, '')), '’‘`´', ''''''''''),
           'https?://\S+', ' ', 'g'), '([a-z])\1+', '\1', 'g'), '\s+', ' ', 'g'));
$$;

-- What a message does, as tags: phone|handle|date|call : request|share, any:accept / any:decline, plan:accept.
create or replace function public.milestone_classify(p_text text)
returns text[] language plpgsql immutable set search_path to '' as $$
declare
  t text := public.milestone_norm(p_text);
  r text := lower(regexp_replace(coalesce(p_text, ''), 'https?://\S+', ' ', 'g'));
  tags text[] := '{}';
  ask constant text := '(send|give|drop|share|text|dm|gime|give me|leme (get|have)|let me (get|have)|can i (get|have)|may i (get|have)|could i (get|have)|what''?s|whats|wats|wat''?s|wat is|what is|wetin be|wetin|abeg|pls|please|plz|ned|want)';
  you constant text := '(your|ur|yr|u|you|ya|yo)';
  pn constant text := '(phone ?number|phone|fone|number|numba|numbr|nomba|digits?|contact|whatsap|watsap|wasap)';
  pn_short constant text := '(phone|fone|number|numba|numbr|nomba|digits?|contact|line|whatsap|watsap|wasap|wa|no\.?)';
  hn constant text := '(ig|insta|instagram|snap|snapchat|sc|tiktok|tik tok|twiter|handle|socials|social media|facebok|fb|telegram|tg)';
  -- a date suggestion always involves "we/us" or asks "you": "let's meet", "do you want to grab drinks", "can I take you out"
  ldate constant text := '(let''?s|lets|we should|we can|shal we|can we|could we|how about we|what about we|make we|we fit|when can we|do you want to|do u want to|you want to|u want to|you wana|u wana|wana go|would you like to|wud you like to|are you fre to|r u fre to|you fre to|u fre to|are you down to|r u down to|you down to|let me take you|can i take you|i want to take you|i''?d like to take you|id like to take you)';
  adate constant text := '(met|met up|link up|linkup|hang ?out|go out|pul up|grab (a |some )?(drink|drinks|cofe|food|lunch|diner|bite)|have (a )?(drink|drinks|cofe|diner|lunch)|diner|lunch|drinks|cofe|movies?|cinema|go on a date|date|se each other|kick it|step out|chil together|chil with me)';
  lcall constant text := '(can i|can we|could i|could we|let me|leme|should i|shal i|let''?s|lets|we should|may i|can u|can you|could you|would you|wil you|do you want to|you want to|u want to|you wana|u wana|are you down to|r u down to|you down to|make we|make i|how about a|what about a|hw about a|i''?l|i wil|wil)';
  strong constant text := '(facetime|video ?cal|vid ?cal|voice ?cal|vc|video chat|zom|whatsap cal)';
  weak constant text := '(cal|ring)';
  weak_tail constant text := '( (you|u|me|each other)\y| ?(later|tonight|tonite|tomorow|tmrw|now|son)\y| ?\?)';
begin
  if t = '' then return tags; end if;

  -- phone
  if t ~ ('\y' || ask || '\y.{0,25}\y' || you || '\y ?' || pn || '\y')
     or t ~ ('\y(your|ur|yr)\y ?' || pn_short || ' ?(\?|pls|please|plz|abeg|$)')
     or t ~ '\yexchange (numbers|contacts|digits)\y' then
    tags := tags || 'phone:request'::text;
  end if;
  -- a phone number: 9-15 digits written with spaces or dashes (not dots: amounts), and not an account/amount/code
  if r !~ '(account|acct|acc no|iban|bank|amount|ghs|cedis|naira|usd|price|salary|pin|otp|code|card|id number|reference|transaction|momo id)'
     and exists (select 1 from regexp_matches(r, '(\+?\d[\d \-\(\)]{7,18}\d)', 'g') as m(x)
                 where length(regexp_replace(m.x[1], '\D', '', 'g')) between 9 and 15) then
    tags := tags || 'phone:share'::text;
  end if;

  -- social handle
  if t ~ ('\y' || ask || '\y.{0,25}\y' || you || '\y ?' || hn || '\y')
     or t ~ ('\y(your|ur|yr)\y ?' || hn || ' ?(\?|pls|please|plz|abeg|$)')
     or t ~ ('\y(do you|do u|are you|r u) (have|got|use|on)\y ?(an? )?' || hn || '\y')
     or t ~ '\y(what''?s|whats|wats) (the|ur|your) (handle|username|user name)' then
    tags := tags || 'handle:request'::text;
  end if;
  if r ~ '(^|[\s:,(])@[a-z_][a-z0-9_.]{1,29}'
     or t ~ ('\y(my|it''?s|its|add me|folow me|find me)\y.{0,14}\y' || hn || '\y ?(is|:|-|=|on)? ?@?[a-z0-9_.]{3,30}') then
    tags := tags || 'handle:share'::text;
  elsif t ~ '^@?[a-z][a-z0-9_]*([0-9_]|\.[a-z0-9])[a-z0-9_.]*$' and t !~ '\.$' and length(t) between 4 and 30 then
    tags := tags || 'handle:maybe'::text;   -- a bare username ("kofi_23"), counted only as the answer to a handle request
  end if;

  -- date
  if t ~ ('\y' || ldate || '\y.{0,30}\y' || adate || '\y')
     or t ~ ('^(wana|want to|fancy|how about|hw about|what about) .{0,25}\y' || adate || '\y')   -- "wanna grab drinks?" opens the message
     or t ~ '\y(go|going|goin|gon) on a date\y'
     or t ~ '\y(take|tak) (you|u) out\y'
     or t ~ '\y(when|where) (should|shal|can|do|wil) we (met|link|hang|go)\y'
     or t ~ '\y(are|r) (you|u) fre (this|on|tomorow|tmrw|tmr|tonight|tonite|today|later|saturday|sunday|friday|wekend)' then
    tags := tags || 'date:request'::text;
  end if;

  -- call / video call ("call"/"ring" need a person or a time after them: not "call my mom", "buy a ring")
  if t ~ ('\y' || lcall || '\y.{0,20}\y' || strong || '\y')
     or (t ~ ('\y' || lcall || '\y.{0,12}\y' || weak || weak_tail) and t !~ '\ycal it\y')
     or t ~ ('^' || weak || ' (me|you|u)\y ?(\?|later|tonight|tonite|tomorow|tmrw|now|when|so|pls|please|abeg|$)')
     or t ~ ('\y' || strong || '\y ?\?') then
    tags := tags || 'call:request'::text;
  end if;

  -- the answer. A no wins over a yes ("ok but not now").
  if t ~ '\y(not (now|yet|today|ready|comfortable|confortable|sure|interested|realy|like that)|rather not|i''?d rather|id rather|don''?t (think so|give|want|fel)|dont (think so|give|want|fel)|not giving|maybe later|maybe another time|maybe some other|some other time|another time|let''?s wait|lets wait|to son|slow down|no thanks|no thank you|no thx|i''?m god|im god|i''?l pas|il pas|i pas|nah|nope)\y'
     or (t ~ '^(no|na|nah|nope|nay)\y' and t !~ '^no (problem|wahala|wories|p\y|stres|isue|doubt|cap)') then
    tags := tags || 'any:decline'::text;
  elsif t ~ '^(yes|yea|yeah|yah|yh|ya|yep|yup|ye|yas|yesh|sure|ok|okay|oki|okey|okie|alright|al right|aight|ait|bet|deal|of course|ofc|of cos|ofcos|sounds (god|great|nice|perfect|like a plan|fun)|why not|definitely|for sure|absolutely|i''?m down|im down|let''?s do it|lets do it|let''?s go|lets go|i''?d love|id love|love to|sure thing|go ahead|no problem|no wahala|no wories|that works|works for me|i''?m fre|im fre|i''?m in|im in|saved|got it)\y'
     or t ~ '^(k|kk|great|perfect|nice|lovely|col|cool|done|deal)[ !.]*$'
     or t ~ '\y(i''?d love (to|that)|id love (to|that)|let''?s do it|lets do it|works for me|that works|count me in|can''?t wait|cant wait|it''?s a date|its a date|se you (then|there))\y' then
    tags := tags || 'any:accept'::text;
  elsif t ~ '^(when|where|what time|wat time|which day)( though| then| tho)? ?\??$' then
    tags := tags || 'plan:accept'::text;   -- "when?" / "where?" says yes to a date or call only
  end if;

  if 'any:decline' = any (tags) then tags := array_remove(tags, 'handle:maybe'); end if;
  return tags;
end;
$$;

-- A day named in a date message: today/tonight, tomorrow, a weekday or the weekend (UTC calendar). Full weekday names
-- (plus tues/thurs/fri) only: "sat", "wed" and "mon" are everyday words ("I sat", "c'mon").
create or replace function public.milestone_date_hint(p_text text, p_at timestamptz)
returns date language plpgsql immutable set search_path to '' as $$
declare
  t text := public.milestone_norm(p_text);
  d date := (p_at at time zone 'UTC')::date;
  v_dow int := extract(isodow from (p_at at time zone 'UTC'))::int;
  v_target int;
begin
  if t ~ '\y(today|tonight|tonite|2night|this evening|later today)\y' then return d; end if;
  if t ~ '\y(tomorow|tmrw|tmr|tmrow|2moro|2mrw|tomoro|2morow)\y' then return d + 1; end if;
  v_target := case
    when t ~ '\ymonday\y' then 1 when t ~ '\y(tuesday|tues)\y' then 2 when t ~ '\ywednesday\y' then 3
    when t ~ '\y(thursday|thurs)\y' then 4 when t ~ '\y(friday|fri)\y' then 5 when t ~ '\ysaturday\y' then 6
    when t ~ '\ysunday\y' then 7 when t ~ '\ywekend\y' then 6 end;
  if v_target is null then return null; end if;
  return d + ((v_target - v_dow + 7) % 7);
end;
$$;

create or replace function public.milestone_record(p_match uuid, p_milestone text, p_date date, p_now timestamptz default now())
returns void language plpgsql security definer set search_path to '' as $$
declare
  c jsonb := public.follow_up_cfg();
  v_at timestamptz;
begin
  if p_milestone = 'date' and p_date is not null and p_date <= (p_now at time zone 'UTC')::date + 14 then
    v_at := greatest(((p_date + 1)::timestamp + make_interval(hours => coalesce((c ->> 'date_followup_hour_utc')::int, 12))) at time zone 'UTC',
                     p_now + interval '12 hours');
  else
    v_at := p_now + make_interval(hours => coalesce((c ->> 'delay_hours')::int, 48));
  end if;
  insert into public.match_milestones (match_id, milestone, occurred_at, date_on, follow_up_at)
  values (p_match, p_milestone, p_now, case when p_milestone = 'date' then p_date end, v_at)
  on conflict (match_id, milestone) do nothing;
  delete from public.match_milestone_pending where match_id = p_match and milestone = p_milestone;
end;
$$;

-- The heart of detection, for one message. Separate from the trigger so it can be tested with any clock.
create or replace function public.milestone_process_message(p_match uuid, p_sender uuid, p_text text, p_now timestamptz default now())
returns text[] language plpgsql security definer set search_path to '' as $$
declare
  c jsonb := public.follow_up_cfg();
  v_u1 uuid; v_u2 uuid; v_other uuid;
  v_tags text[];
  v_hint date;
  v_window interval;
  p record;
  v_ms text;
  v_latest text;
begin
  if p_text is null or p_sender is null or public.follow_up_mode() = 'off' then return '{}'; end if;
  select m.user1_id, m.user2_id into v_u1, v_u2 from public.matches m where m.id = p_match;
  if not found or p_sender not in (v_u1, v_u2) then return '{}'; end if;
  if not public.follow_up_live_for(v_u1) or not public.follow_up_live_for(v_u2) then return '{}'; end if;
  if not public.milestone_detection_on(v_u1) or not public.milestone_detection_on(v_u2) then
    delete from public.match_milestone_pending where match_id = p_match;
    return '{}';
  end if;
  v_other := case when p_sender = v_u1 then v_u2 else v_u1 end;
  v_window := make_interval(hours => coalesce((c ->> 'request_window_hours')::int, 72));
  v_tags := public.milestone_classify(p_text);
  if cardinality(v_tags) = 0 then return v_tags; end if;
  v_hint := public.milestone_date_hint(p_text, p_now);

  delete from public.match_milestone_pending x where x.match_id = p_match and x.requested_at <= p_now - v_window;

  -- 1. this message as the answer to an open request.
  --    A number/handle counts for a matching request. A yes / no answers only the other member's LATEST open request
  --    (one "ok" never confirms several things at once); "when?"/"where?" says yes to a date or call only.
  select x.milestone into v_latest from public.match_milestone_pending x
   where x.match_id = p_match and x.requester_id = v_other
     and not exists (select 1 from public.match_milestones m where m.match_id = x.match_id and m.milestone = x.milestone)
   order by x.requested_at desc, x.milestone limit 1;
  for p in
    select x.* from public.match_milestone_pending x
    where x.match_id = p_match
      and not exists (select 1 from public.match_milestones m where m.match_id = x.match_id and m.milestone = x.milestone)
  loop
    if p.milestone in ('phone', 'handle') then
      if (p.milestone || ':share') = any (v_tags)
         or (p.milestone = 'handle' and 'handle:maybe' = any (v_tags) and p.requester_id = v_other) then
        if p.requester_id = v_other or p.accepted_at is not null then
          perform public.milestone_record(p_match, p.milestone, null, p_now);   -- asked by one, shared with the other's yes
        else
          update public.match_milestone_pending set shared_at = p_now
          where match_id = p_match and milestone = p.milestone and requester_id = p.requester_id;
        end if;
        continue;
      end if;
      if p.requester_id = v_other and p.milestone = v_latest then
        if 'any:decline' = any (v_tags) and p.accepted_at is null then
          delete from public.match_milestone_pending where match_id = p_match and milestone = p.milestone and requester_id = p.requester_id;
        elsif 'any:accept' = any (v_tags) then
          if p.shared_at is not null then
            perform public.milestone_record(p_match, p.milestone, null, p_now);   -- "here's mine" + "saved"
          else
            update public.match_milestone_pending set accepted_at = p_now
            where match_id = p_match and milestone = p.milestone and requester_id = p.requester_id;
          end if;
        end if;
      end if;
    elsif p.requester_id = v_other and p.milestone = v_latest then   -- date / call: the other member answers
      if 'any:decline' = any (v_tags) then
        delete from public.match_milestone_pending where match_id = p_match and milestone = p.milestone and requester_id = p.requester_id;
      elsif 'any:accept' = any (v_tags) or 'plan:accept' = any (v_tags) then
        perform public.milestone_record(p_match, p.milestone, coalesce(v_hint, p.date_on), p_now);
      end if;
    end if;
  end loop;

  -- 2. this message as a new request
  foreach v_ms in array array['phone', 'handle', 'date', 'call'] loop
    if (v_ms || ':request') = any (v_tags)
       and not exists (select 1 from public.match_milestones m where m.match_id = p_match and m.milestone = v_ms) then
      insert into public.match_milestone_pending (match_id, milestone, requester_id, requested_at, date_on, shared_at)
      values (p_match, v_ms, p_sender, p_now, case when v_ms = 'date' then v_hint end,
              case when (v_ms || ':share') = any (v_tags) then p_now end)
      on conflict (match_id, milestone, requester_id) do update
        set requested_at = excluded.requested_at, accepted_at = null,
            date_on = coalesce(excluded.date_on, public.match_milestone_pending.date_on), shared_at = excluded.shared_at;
    end if;
  end loop;
  return v_tags;
end;
$$;
revoke all on function public.milestone_process_message(uuid, uuid, text, timestamptz) from public, anon, authenticated;
revoke all on function public.milestone_record(uuid, text, date, timestamptz) from public, anon, authenticated;

create or replace function public.milestones_on_chat()
returns trigger language plpgsql security definer set search_path to '' as $$
begin
  begin
    perform public.milestone_process_message(new.match_id, new.sender_id, new.message, now());
  exception when others then
    raise warning 'milestones_on_chat: %', sqlerrm;   -- never stop a message from being sent
  end;
  return new;
end;
$$;
drop trigger if exists zz_milestones_on_chat on public.chats;
create trigger zz_milestones_on_chat after insert on public.chats for each row execute function public.milestones_on_chat();

-- ---------------------------------------------------------------------------------------------------------------
-- Push
-- ---------------------------------------------------------------------------------------------------------------

-- Its own notification type, with no wording library, so the exact follow-up text is sent. Members who switched
-- match notifications off do not get it.
insert into public.notify_types (type, always_sent, priority, pref_group, needs_offers, in_app_only, expiry_hours, grouped, channel, level)
values ('follow_up', true, null, 'matches', false, false, null, false, 'matches', 'active')
on conflict (type) do nothing;
-- The notifications plan (live for test members first) only lets through types listed for the member's group.
-- Like matches: every group, no daily cap.
insert into public.notify_plan (grp, type)
select g.grp, 'follow_up' from (select distinct grp from public.notify_plan where type = 'match') g
where not exists (select 1 from public.notify_plan x where x.grp = g.grp and x.type = 'follow_up');

create or replace function public.notify_type_for(p_category text, p_kind text)
 returns text
 language sql
 immutable
 set search_path to ''
as $function$
  select case
    when k in ('message', 'icebreaker')                          then 'message'
    when k = 'match' or k like 'icebreaker\_%'                   then 'match'
    when k in ('like', 'like_group')                             then 'like'
    when k = 'profile_view'                                      then 'profile_view'
    when k in ('streak_reminder', 'streak_risk')                 then 'streak_risk'
    when k in ('streak_ended', 'streak_restart')                 then 'streak_restart'
    when k in ('boost_started', 'boost_ended', 'boost_result', 'boost_returned', 'boost_extended') then 'boost_result'
    when k = 'boost_nudge'                                       then 'boost_nudge'
    when k = 'like_reminder' or c = 'like_reminder'              then 'liked_me_reminder'
    when k in ('match_nudge', 'your_turn', 'first_message')      then 'your_turn'
    when k in ('recommended', 'daily_drop', 'drip_pick')         then 'daily_drop'
    when k in ('smart_suggestion', 'reengagement', 'interest_pick') then 'interest_pick'
    when k = 'similar'                                           then 'similar_retired'
    when k = 'game'                                              then 'game'
    when k = 'broadcast' or c = 'broadcast'                      then 'broadcast'
    when k = 'premium_offer'                                     then 'premium_offer'
    when k = 'invite'                                            then 'invite'
    when k = 'invite_reward'                                     then 'invite_reward'
    when k = 'welcome'                                           then 'welcome'
    when k = 'profile_tip'                                       then 'profile_tip'
    when k = 'match_follow_up'                                   then 'follow_up'
    when c in ('transactional', 'event')                         then 'account'
    else 'unplanned'
  end
  from (select lower(coalesce(p_category, '')) as c, lower(coalesce(p_kind, '')) as k) x;
$function$;

create or replace function public.notification_group_for(p_category text, p_kind text)
 returns text
 language sql
 immutable
 set search_path to ''
as $function$
  select case
    when k in ('message', 'icebreaker') then 'messages'
    when k in ('match', 'match_nudge', 'match_follow_up') then 'matches'
    when k in ('like', 'like_group', 'like_reminder', 'profile_view') or c = 'like_reminder' then 'likes'
    when k like 'boost%' then 'boost'
    when k like 'streak%' then 'streak'
    when k like 'game%' then 'games'
    when c = 'recommendation' or k in ('recommended', 'similar', 'smart_suggestion') then 'suggestions'
    when c in ('broadcast', 'engagement') then 'news'
    else null
  end
  from (select lower(coalesce(p_category, '')) as c, lower(coalesce(p_kind, '')) as k) x;
$function$;

create or replace function public.follow_up_push(p_user uuid, p_partner uuid, p_match uuid, p_title text, p_body text, p_dedupe text)
returns void language plpgsql security definer set search_path to '' as $$
begin
  perform net.http_post(
    url := 'https://tgjsyyihabsovironesw.supabase.co/functions/v1/send-push-notification',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-cron-secret', (select s.value from public.internal_secrets s where s.key = 'worker_cron_secret'),
      'Authorization', 'Bearer ' || (select s.value from public.internal_secrets s where s.key = 'notification_cron_anon_key')),
    body := jsonb_build_object(
      'title', p_title, 'body', p_body, 'userId', p_user,
      'type', 'match', 'category', 'event', 'kind', 'match_follow_up', 'dedupeKey', p_dedupe,
      'data', jsonb_build_object('matchId', p_match, 'senderId', p_partner, 'followUp', '1')));
end;
$$;
revoke all on function public.follow_up_push(uuid, uuid, uuid, text, text, text) from public, anon, authenticated;

-- Why a pair should not get a follow-up any more (null = fine).
create or replace function public.follow_up_block_reason(p_match uuid, p_a uuid, p_b uuid)
returns text language sql stable security definer set search_path to '' as $$
  select case
    when not exists (select 1 from public.matches m where m.id = p_match) then 'unmatched'
    when exists (select 1 from public.blocks b where (b.blocker_id = p_a and b.blocked_id = p_b) or (b.blocker_id = p_b and b.blocked_id = p_a)) then 'blocked'
    when exists (select 1 from public.reported_chats r where (r.reporter_id = p_a and r.reported_user_id = p_b) or (r.reporter_id = p_b and r.reported_user_id = p_a)) then 'reported'
    when not public.milestone_detection_on(p_a) or not public.milestone_detection_on(p_b) then 'opted_out'
    when exists (select 1 from public.profiles p where p.id in (p_a, p_b) and coalesce(p.account_status, 'active') <> 'active') then 'account_not_active'
  end;
$$;

-- Every 15 minutes: due milestones become follow-ups (push + card for both), and due reminders are pushed.
create or replace function public.run_match_follow_ups(p_now timestamptz default now())
returns jsonb language plpgsql security definer set search_path to '' as $$
declare
  m record; f record;
  v_u1 uuid; v_u2 uuid; v_reason text;
  v_n1 text; v_n2 text;
  v_body text;
  v_push1 boolean; v_push2 boolean;
  v_sent int := 0; v_skipped int := 0; v_reminded int := 0;
  c jsonb := public.follow_up_cfg();
begin
  -- the admin switch: off = no follow-ups, no reminders (waiting ones wait; nothing is lost)
  if public.follow_up_mode() = 'off' then
    return jsonb_build_object('followed_up', 0, 'skipped', 0, 'reminded', 0, 'disabled', true);
  end if;
  for m in
    select * from public.match_milestones where status = 'waiting' and follow_up_at <= p_now
    order by follow_up_at limit 200 for update skip locked
  loop
    select x.user1_id, x.user2_id into v_u1, v_u2 from public.matches x where x.id = m.match_id;
    -- test mode: a milestone of anyone the feature is not live for waits (nothing is sent or lost)
    if v_u1 is not null and (not public.follow_up_live_for(v_u1) or not public.follow_up_live_for(v_u2)) then continue; end if;
    v_reason := public.follow_up_block_reason(m.match_id, v_u1, v_u2);
    if v_u1 is null then v_reason := 'unmatched'; end if;
    if v_reason is not null then
      update public.match_milestones set status = 'skipped', skip_reason = v_reason where id = m.id;
      v_skipped := v_skipped + 1;
      continue;
    end if;
    select coalesce(public.push_name(p.first_name), 'your match') into v_n1 from public.profiles p where p.id = v_u1;
    select coalesce(public.push_name(p.first_name), 'your match') into v_n2 from public.profiles p where p.id = v_u2;
    v_body := case m.milestone
      when 'phone' then 'You swapped numbers. Did you two text or call?'
      when 'handle' then 'You swapped socials. Did you keep in touch?'
      when 'call' then 'You planned a call. Did it happen?'
      else 'You planned a date. How did it go?' end;
    -- one push per member per match in 12 hours: several milestones of one chat coming due together give one
    -- push, and their cards then show one at a time
    v_push1 := not exists (select 1 from public.match_follow_ups x where x.match_id = m.match_id and x.user_id = v_u1 and x.created_at > p_now - interval '12 hours');
    v_push2 := not exists (select 1 from public.match_follow_ups x where x.match_id = m.match_id and x.user_id = v_u2 and x.created_at > p_now - interval '12 hours');
    insert into public.match_follow_ups (milestone_id, match_id, user_id, partner_id, milestone, show_after)
    values (m.id, m.match_id, v_u1, v_u2, m.milestone, p_now), (m.id, m.match_id, v_u2, v_u1, m.milestone, p_now)
    on conflict (milestone_id, user_id) do nothing;
    if v_push1 then
      perform public.follow_up_push(v_u1, v_u2, m.match_id, 'You & ' || coalesce(v_n2, 'your match') || ': time to follow up 👀', v_body, 'follow_up:' || m.id || ':0');
    end if;
    if v_push2 then
      perform public.follow_up_push(v_u2, v_u1, m.match_id, 'You & ' || coalesce(v_n1, 'your match') || ': time to follow up 👀', v_body, 'follow_up:' || m.id || ':0');
    end if;
    update public.match_milestones set status = 'notified', notified_at = p_now where id = m.id;
    v_sent := v_sent + 1;
  end loop;

  -- "Not yet - still planning to": one push when the reminder comes due (the card shows on next open either way).
  for f in
    select * from public.match_follow_ups
    where status = 'reminding' and show_after <= p_now and reminder_pushed_for < reminders_used
    limit 200 for update skip locked
  loop
    if not public.follow_up_live_for(f.user_id) then continue; end if;
    v_reason := public.follow_up_block_reason(f.match_id, f.user_id, f.partner_id);
    if v_reason is not null then
      update public.match_follow_ups set status = 'closed', updated_at = p_now where id = f.id;
      continue;
    end if;
    select coalesce(public.push_name(p.first_name), 'your match') into v_n2 from public.profiles p where p.id = f.partner_id;
    perform public.follow_up_push(f.user_id, f.partner_id, f.match_id,
      'You & ' || v_n2 || ': time to follow up 👀',
      case f.milestone when 'date' then 'Did your date happen yet?' when 'call' then 'Did your call happen yet?' else 'Did you two get in touch yet?' end,
      'follow_up:' || f.milestone_id || ':' || f.reminders_used);
    update public.match_follow_ups set reminder_pushed_for = reminders_used, updated_at = p_now where id = f.id;
    v_reminded := v_reminded + 1;
  end loop;

  return jsonb_build_object('followed_up', v_sent, 'skipped', v_skipped, 'reminded', v_reminded);
end;
$$;
revoke all on function public.run_match_follow_ups(timestamptz) from public, anon, authenticated;

select cron.unschedule('match-follow-ups') where exists (select 1 from cron.job where jobname = 'match-follow-ups');
select cron.schedule('match-follow-ups', '*/15 * * * *', 'select public.run_match_follow_ups()');

-- ---------------------------------------------------------------------------------------------------------------
-- Member API
-- ---------------------------------------------------------------------------------------------------------------

create or replace function public.get_my_milestone_settings()
returns jsonb language sql stable security definer set search_path to '' as $$
  select jsonb_build_object(
    'detection_enabled', public.milestone_detection_on(auth.uid()),
    'notice_seen', exists (select 1 from public.member_milestone_settings s where s.user_id = auth.uid() and s.notice_seen_at is not null));
$$;

create or replace function public.set_my_milestone_settings(p_detection_enabled boolean default null, p_notice_seen boolean default null)
returns jsonb language plpgsql security definer set search_path to '' as $$
begin
  if auth.uid() is null then raise exception 'Not signed in' using errcode = '42501'; end if;
  insert into public.member_milestone_settings (user_id, detection_enabled, notice_seen_at, updated_at)
  values (auth.uid(), coalesce(p_detection_enabled, true), case when p_notice_seen then now() end, now())
  on conflict (user_id) do update set
    detection_enabled = coalesce(p_detection_enabled, public.member_milestone_settings.detection_enabled),
    notice_seen_at = case when p_notice_seen then coalesce(public.member_milestone_settings.notice_seen_at, now())
                          else public.member_milestone_settings.notice_seen_at end,
    updated_at = now();
  if p_detection_enabled is false then
    -- off means off: forget open requests and any follow-up that has not gone out yet, for all of this member's matches
    delete from public.match_milestone_pending x using public.matches m
      where x.match_id = m.id and auth.uid() in (m.user1_id, m.user2_id);
    update public.match_milestones ms set status = 'skipped', skip_reason = 'opted_out'
      from public.matches m where ms.match_id = m.id and auth.uid() in (m.user1_id, m.user2_id) and ms.status = 'waiting';
  end if;
  return public.get_my_milestone_settings();
end;
$$;

-- The one follow-up card to show now (or null).
create or replace function public.get_my_follow_up()
returns jsonb language plpgsql security definer set search_path to '' as $$
declare
  f record;
  v_name text; v_photo text;
begin
  if auth.uid() is null or not public.follow_up_live_for(auth.uid()) then return null; end if;
  for f in
    select * from public.match_follow_ups
    where user_id = auth.uid() and status in ('open', 'awaiting_plan', 'awaiting_rating', 'awaiting_story', 'reminding')
      and show_after <= now()
    order by show_after
  loop
    if public.follow_up_block_reason(f.match_id, f.user_id, f.partner_id) is not null then
      update public.match_follow_ups set status = 'closed', updated_at = now() where id = f.id;
      continue;
    end if;
    select coalesce(public.push_name(p.first_name), 'your match') into v_name from public.profiles p where p.id = f.partner_id;
    select i.image_url into v_photo from public.user_images i
      where i.user_id = f.partner_id and coalesce(i.moderation_status, 'approved') not in ('rejected', 'pending_review')
      order by i.image_order nulls last, i.created_at limit 1;
    update public.match_follow_ups set shown_at = now() where id = f.id;
    return jsonb_build_object('id', f.id, 'match_id', f.match_id, 'partner_id', f.partner_id, 'milestone', f.milestone,
      'step', case f.status when 'awaiting_plan' then 'plan' when 'awaiting_rating' then 'rating' when 'awaiting_story' then 'story' else 'did_it' end,
      'partner_name', v_name, 'partner_photo', v_photo, 'reminders_used', f.reminders_used,
      'max_reminders', coalesce((public.follow_up_cfg() ->> 'max_reminders')::int, 2),
      'remind_after_days', coalesce((public.follow_up_cfg() ->> 'remind_after_days')::int, 3));
  end loop;
  return null;
end;
$$;

-- One answer. Steps: did_it (yes|no), plan (yes|no), rating (great|okay|not_good, note), story (yes|no), dismiss.
create or replace function public.answer_follow_up(p_id uuid, p_step text, p_value text default null, p_note text default null)
returns jsonb language plpgsql security definer set search_path to '' as $$
declare
  f public.match_follow_ups%rowtype;
  c jsonb := public.follow_up_cfg();
  v_max int := coalesce((c ->> 'max_reminders')::int, 2);
  v_next text;
begin
  select * into f from public.match_follow_ups where id = p_id and user_id = auth.uid() for update;
  if not found then raise exception 'Follow-up not found' using errcode = 'P0002'; end if;
  if f.status in ('answered', 'closed') then return jsonb_build_object('next', 'done'); end if;
  if public.follow_up_block_reason(f.match_id, f.user_id, f.partner_id) is not null then
    update public.match_follow_ups set status = 'closed', updated_at = now() where id = p_id;
    return jsonb_build_object('next', 'done');
  end if;
  if p_value is not null and p_step <> 'dismiss' and not (
       (p_step = 'did_it' and f.status in ('open', 'reminding'))
    or (p_step = 'plan' and f.status = 'awaiting_plan')
    or (p_step = 'rating' and f.status = 'awaiting_rating')
    or (p_step = 'story' and f.status = 'awaiting_story')) then
    -- out of order or a retry of an answer that already went through: say where the card is, change nothing
    return jsonb_build_object('next', case f.status when 'awaiting_plan' then 'plan' when 'awaiting_rating' then 'rating'
      when 'awaiting_story' then 'story' when 'reminding' then 'reminding' else 'did_it' end);
  end if;

  if p_step = 'did_it' and p_value in ('yes', 'no') then
    update public.match_follow_ups set did_it = (p_value = 'yes'), answered_at = now(), updated_at = now(),
      status = case when p_value = 'yes' then 'awaiting_rating' else 'awaiting_plan' end where id = p_id;
    v_next := case when p_value = 'yes' then 'rating' else 'plan' end;
  elsif p_step = 'plan' and p_value in ('yes', 'no') then
    if p_value = 'yes' and f.reminders_used < v_max then
      update public.match_follow_ups set still_plan = true, did_it = null, status = 'reminding', reminders_used = reminders_used + 1,
        show_after = now() + make_interval(days => coalesce((c ->> 'remind_after_days')::int, 3)), updated_at = now() where id = p_id;
      v_next := 'reminding';
    else
      update public.match_follow_ups set still_plan = (p_value = 'yes'), status = 'closed', updated_at = now() where id = p_id;
      v_next := 'done';
    end if;
  elsif p_step = 'rating' and p_value in ('great', 'okay', 'not_good') then
    update public.match_follow_ups set rating = p_value, note = nullif(left(btrim(coalesce(p_note, '')), 500), ''),
      status = case when p_value = 'great' then 'awaiting_story' else 'answered' end, answered_at = now(), updated_at = now() where id = p_id;
    v_next := case p_value when 'great' then 'story' when 'not_good' then 'safety' else 'done' end;
  elsif p_step = 'story' and p_value in ('yes', 'no') then
    -- "yes" here only records the choice; the card is finished by submit_success_story
    update public.match_follow_ups set story_choice = p_value,
      status = case when p_value = 'no' then 'answered' else status end, updated_at = now() where id = p_id;
    v_next := case when p_value = 'yes' then 'story_form' else 'done' end;
  elsif p_step = 'dismiss' then
    if f.reminders_used < v_max then
      update public.match_follow_ups set reminders_used = reminders_used + 1, reminder_pushed_for = reminders_used + 1,
        status = case when status in ('open', 'reminding') then 'reminding' else status end,
        show_after = now() + make_interval(hours => coalesce((c ->> 'dismiss_hours')::int, 24)), updated_at = now() where id = p_id;
      v_next := 'later';
    else
      update public.match_follow_ups set status = case when status = 'awaiting_story' then 'answered' else 'closed' end,
        updated_at = now() where id = p_id;
      v_next := 'done';
    end if;
  else
    raise exception 'Invalid answer' using errcode = '22023';
  end if;
  return jsonb_build_object('next', v_next);
end;
$$;

-- A member's own story part (create or update). Only after they said the date/call went Great, and only with consent.
create or replace function public.submit_success_story(p_follow_up_id uuid, p_note text, p_feeling text, p_display_name text,
                                                       p_consent boolean, p_media jsonb default '[]'::jsonb)
returns jsonb language plpgsql security definer set search_path to '' as $$
declare
  f public.match_follow_ups%rowtype;
  s public.success_stories%rowtype;
  v_part uuid;
  v_item jsonb;
  v_old jsonb;
begin
  select * into f from public.match_follow_ups where id = p_follow_up_id and user_id = auth.uid();
  if not found then raise exception 'Follow-up not found' using errcode = 'P0002'; end if;
  if f.rating is distinct from 'great' then raise exception 'Stories are only for dates that went great' using errcode = '42501'; end if;
  if f.status <> 'awaiting_story' and not exists (
       select 1 from public.success_story_parts x join public.success_stories y on y.id = x.story_id
       where x.user_id = auth.uid() and y.match_id = f.match_id) then
    raise exception 'This follow-up is finished' using errcode = '42501';
  end if;
  if public.follow_up_block_reason(f.match_id, f.user_id, f.partner_id) in ('blocked', 'reported', 'unmatched') then
    raise exception 'Stories are not available for this match' using errcode = '42501';
  end if;
  if p_consent is not true then raise exception 'Consent is needed to share a story' using errcode = '22023'; end if;
  if p_display_name not in ('first_name', 'initials', 'anonymous') then raise exception 'Invalid display name' using errcode = '22023'; end if;
  if jsonb_typeof(coalesce(p_media, '[]'::jsonb)) <> 'array' or jsonb_array_length(coalesce(p_media, '[]'::jsonb)) > 6 then
    raise exception 'Up to 6 photos or videos' using errcode = '22023';
  end if;
  for v_item in select * from jsonb_array_elements(coalesce(p_media, '[]'::jsonb)) loop
    if coalesce(v_item ->> 'path', '') not like auth.uid()::text || '/%' or coalesce(v_item ->> 'type', '') not in ('image', 'video') then
      raise exception 'Invalid media' using errcode = '22023';
    end if;
  end loop;
  if nullif(btrim(coalesce(p_note, '')), '') is null and nullif(btrim(coalesce(p_feeling, '')), '') is null
     and jsonb_array_length(coalesce(p_media, '[]'::jsonb)) = 0 then
    raise exception 'Add a note, a feeling or a photo' using errcode = '22023';
  end if;

  insert into public.success_stories (match_id) values (f.match_id) on conflict (match_id) do nothing;
  select * into s from public.success_stories where match_id = f.match_id for update;
  -- files of an earlier version that this one no longer uses: the app deletes them (storage API)
  select coalesce(jsonb_agg(o.x), '[]'::jsonb) into v_old
    from public.success_story_parts pt, jsonb_array_elements(pt.media) o(x)
   where pt.story_id = s.id and pt.user_id = auth.uid()
     and not exists (select 1 from jsonb_array_elements(coalesce(p_media, '[]'::jsonb)) n(y) where n.y ->> 'path' = o.x ->> 'path');

  insert into public.success_story_parts (story_id, user_id, follow_up_id, note, feeling, display_name, consent_publish, media)
  values (s.id, auth.uid(), f.id, nullif(left(btrim(coalesce(p_note, '')), 2000), ''), nullif(left(btrim(coalesce(p_feeling, '')), 300), ''),
          p_display_name, true, coalesce(p_media, '[]'::jsonb))
  on conflict (story_id, user_id) do update set note = excluded.note, feeling = excluded.feeling, display_name = excluded.display_name,
    consent_publish = true, media = excluded.media, follow_up_id = excluded.follow_up_id, updated_at = now()
  returning id into v_part;

  -- anything new (a second side, or an edit) goes back to review, even after publishing
  update public.success_stories set status = 'pending_review', published_at = null, updated_at = now() where id = s.id;
  update public.match_follow_ups set status = 'answered', story_choice = 'yes', updated_at = now() where id = f.id;
  return jsonb_build_object('part_id', v_part, 'story_id', s.id, 'removed_media', v_old);
end;
$$;

create or replace function public.get_my_success_story_parts()
returns jsonb language sql stable security definer set search_path to '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', pt.id, 'submitted_at', pt.submitted_at, 'note', pt.note, 'feeling', pt.feeling,
           'display_name', pt.display_name, 'media', pt.media,
           'status', s.status,
           'partner_name', (select coalesce(public.push_name(p.first_name), 'your match') from public.profiles p
                            where p.id = (select f.partner_id from public.match_follow_ups f where f.id = pt.follow_up_id)))
         order by pt.submitted_at desc), '[]'::jsonb)
  from public.success_story_parts pt join public.success_stories s on s.id = pt.story_id
  where pt.user_id = auth.uid();
$$;

-- Withdraw: the member's part and everything identifying them goes at once; the rest of the story goes back to review.
-- Returns the media paths so the app can remove the files too (storage objects are also deleted here when allowed).
create or replace function public.withdraw_my_success_story_part(p_part_id uuid)
returns jsonb language plpgsql security definer set search_path to '' as $$
declare
  pt public.success_story_parts%rowtype;
  v_left int;
begin
  select * into pt from public.success_story_parts where id = p_part_id and user_id = auth.uid() for update;
  if not found then raise exception 'Story not found' using errcode = 'P0002'; end if;
  delete from public.success_story_parts where id = pt.id;
  select count(*) into v_left from public.success_story_parts where story_id = pt.story_id;
  update public.success_stories
     set status = case when v_left = 0 then 'withdrawn' else 'pending_review' end,
         published_at = null,
         updated_at = now()
   where id = pt.story_id;
  begin
    delete from storage.objects o
     where o.bucket_id = 'success-stories'
       and o.name in (select x ->> 'path' from jsonb_array_elements(pt.media) x)
       and (storage.foldername(o.name))[1] = auth.uid()::text;
  exception when others then
    null;   -- the app removes the files through the storage API as well
  end;
  return jsonb_build_object('withdrawn', true, 'media', pt.media);
end;
$$;

-- ---------------------------------------------------------------------------------------------------------------
-- Admin API (never returns chat text)
-- ---------------------------------------------------------------------------------------------------------------

create or replace function public.follow_up_require_admin()
returns void language plpgsql stable security definer set search_path to '' as $$
begin
  if not exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin is true) then
    raise exception 'Unauthorized: Admin access required' using errcode = '42501';
  end if;
end;
$$;

create or replace function public.admin_list_success_stories(p_status text default null)
returns jsonb language plpgsql stable security definer set search_path to '' as $$
begin
  perform public.follow_up_require_admin();
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', s.id, 'match_id', s.match_id, 'status', s.status, 'admin_note', s.admin_note,
      'created_at', s.created_at, 'updated_at', s.updated_at, 'published_at', s.published_at, 'reviewed_at', s.reviewed_at,
      'sides', (select count(*) from public.success_story_parts x where x.story_id = s.id),
      'parts', (select coalesce(jsonb_agg(jsonb_build_object(
                  'id', pt.id, 'user_id', pt.user_id, 'note', pt.note, 'feeling', pt.feeling, 'media', pt.media,
                  'display_name', pt.display_name,
                  'shown_as', case pt.display_name
                                when 'anonymous' then 'Anonymous'
                                when 'initials' then upper(left(coalesce(p.first_name, '?'), 1)) || '.'
                                else coalesce(public.push_name(p.first_name), 'Member') end,
                  'first_name', public.push_name(p.first_name),
                  'safety_flag', exists (select 1 from public.match_follow_ups f where f.id = pt.follow_up_id
                                           and public.follow_up_block_reason(f.match_id, f.user_id, f.partner_id) in ('blocked', 'reported')),
                  'submitted_at', pt.submitted_at, 'updated_at', pt.updated_at) order by pt.submitted_at), '[]'::jsonb)
                from public.success_story_parts pt left join public.profiles p on p.id = pt.user_id
                where pt.story_id = s.id))
      order by s.updated_at desc)
    from public.success_stories s
    where p_status is null or s.status = p_status), '[]'::jsonb);
end;
$$;

create or replace function public.admin_set_success_story_status(p_story uuid, p_status text, p_note text default null)
returns jsonb language plpgsql security definer set search_path to '' as $$
declare
  s public.success_stories%rowtype;
begin
  perform public.follow_up_require_admin();
  if p_status not in ('pending_review', 'approved', 'published', 'rejected') then
    raise exception 'Invalid status' using errcode = '22023';
  end if;
  select * into s from public.success_stories where id = p_story for update;
  if not found then raise exception 'Story not found' using errcode = 'P0002'; end if;
  if s.status = 'withdrawn' then raise exception 'This story was withdrawn' using errcode = '42501'; end if;
  if p_status = 'published' and not exists (select 1 from public.success_story_parts x where x.story_id = s.id and x.consent_publish) then
    raise exception 'Nothing to publish' using errcode = '22023';
  end if;
  update public.success_stories set status = p_status, admin_note = coalesce(p_note, admin_note),
    reviewed_by = auth.uid(), reviewed_at = now(), updated_at = now(),
    published_at = case when p_status = 'published' then now() when p_status in ('rejected', 'pending_review') then null else published_at end
  where id = p_story;
  return jsonb_build_object('id', p_story, 'status', p_status);
end;
$$;

create or replace function public.admin_follow_up_stats()
returns jsonb language plpgsql stable security definer set search_path to '' as $$
declare
  v_created int; v_answered int;
begin
  perform public.follow_up_require_admin();
  select count(*), count(*) filter (where did_it is not null or still_plan is not null or rating is not null)
    into v_created, v_answered from public.match_follow_ups;
  return jsonb_build_object(
    'milestones', (select coalesce(jsonb_object_agg(milestone, n), '{}'::jsonb) from
                    (select milestone, count(*) n from public.match_milestones group by milestone) x),
    'milestones_30d', (select count(*) from public.match_milestones where occurred_at > now() - interval '30 days'),
    'waiting', (select count(*) from public.match_milestones where status = 'waiting'),
    'skipped', (select coalesce(jsonb_object_agg(coalesce(skip_reason, 'other'), n), '{}'::jsonb) from
                 (select skip_reason, count(*) n from public.match_milestones where status = 'skipped' group by skip_reason) x),
    'follow_ups_sent', v_created,
    'follow_ups_answered', v_answered,
    'response_rate', case when v_created = 0 then null else round(100.0 * v_answered / v_created, 1) end,
    'ratings', (select coalesce(jsonb_object_agg(rating, n), '{}'::jsonb) from
                 (select rating, count(*) n from public.match_follow_ups where rating is not null group by rating) x),
    'stories_received', (select count(*) from public.success_story_parts),
    'stories', (select coalesce(jsonb_object_agg(status, n), '{}'::jsonb) from
                 (select status, count(*) n from public.success_stories group by status) x),
    'opted_out', (select count(*) from public.member_milestone_settings where not detection_enabled));
end;
$$;

create or replace function public.admin_get_follow_up_config()
returns jsonb language plpgsql stable security definer set search_path to '' as $$
begin
  perform public.follow_up_require_admin();
  return public.follow_up_cfg() || jsonb_build_object('mode', public.follow_up_mode());
end;
$$;

create or replace function public.admin_set_follow_up_config(p_config jsonb)
returns jsonb language plpgsql security definer set search_path to '' as $$
declare
  v jsonb := '{}'::jsonb;
  k text;
  lim constant jsonb := '{"delay_hours":[1,720],"date_followup_hour_utc":[0,23],"remind_after_days":[1,30],
                          "dismiss_hours":[1,168],"max_reminders":[0,5],"request_window_hours":[1,336]}';
begin
  perform public.follow_up_require_admin();
  for k in select jsonb_object_keys(lim) loop
    if p_config ? k then
      if jsonb_typeof(p_config -> k) <> 'number' or (p_config ->> k)::numeric <> floor((p_config ->> k)::numeric)
         or (p_config ->> k)::int < (lim -> k ->> 0)::int or (p_config ->> k)::int > (lim -> k ->> 1)::int then
        raise exception '% must be a whole number from % to %', k, lim -> k ->> 0, lim -> k ->> 1 using errcode = '22023';
      end if;
      v := v || jsonb_build_object(k, (p_config ->> k)::int);
    end if;
  end loop;
  if p_config ? 'enabled' then
    if jsonb_typeof(p_config -> 'enabled') <> 'boolean' then raise exception 'enabled must be true or false' using errcode = '22023'; end if;
    v := v || jsonb_build_object('enabled', (p_config ->> 'enabled')::boolean,
                                 'mode', case when (p_config ->> 'enabled')::boolean then 'live' else 'off' end);
  end if;
  if p_config ? 'mode' then
    if coalesce(p_config ->> 'mode', '') not in ('off', 'test', 'live') then
      raise exception 'mode must be off, test or live' using errcode = '22023';
    end if;
    v := v || jsonb_build_object('mode', p_config ->> 'mode', 'enabled', (p_config ->> 'mode') <> 'off');
  end if;
  insert into public.deck_config (key, value, updated_at) values ('follow_up', public.follow_up_cfg() || v, now())
  on conflict (key) do update set value = public.follow_up_cfg() || v, updated_at = now();
  return public.follow_up_cfg();
end;
$$;

revoke all on function public.admin_list_success_stories(text), public.admin_set_success_story_status(uuid, text, text),
  public.admin_follow_up_stats(), public.admin_get_follow_up_config(), public.admin_set_follow_up_config(jsonb),
  public.get_my_milestone_settings(), public.set_my_milestone_settings(boolean, boolean), public.get_my_follow_up(),
  public.answer_follow_up(uuid, text, text, text), public.submit_success_story(uuid, text, text, text, boolean, jsonb),
  public.get_my_success_story_parts(), public.withdraw_my_success_story_part(uuid) from public, anon;
grant execute on function public.admin_list_success_stories(text), public.admin_set_success_story_status(uuid, text, text),
  public.admin_follow_up_stats(), public.admin_get_follow_up_config(), public.admin_set_follow_up_config(jsonb),
  public.get_my_milestone_settings(), public.set_my_milestone_settings(boolean, boolean), public.get_my_follow_up(),
  public.answer_follow_up(uuid, text, text, text), public.submit_success_story(uuid, text, text, text, boolean, jsonb),
  public.get_my_success_story_parts(), public.withdraw_my_success_story_part(uuid) to authenticated;
revoke all on function public.follow_up_mode(), public.follow_up_live_for(uuid) from public, anon, authenticated;
revoke all on function public.follow_up_cfg(), public.milestone_detection_on(uuid), public.follow_up_block_reason(uuid, uuid, uuid),
  public.follow_up_require_admin() from public, anon, authenticated;

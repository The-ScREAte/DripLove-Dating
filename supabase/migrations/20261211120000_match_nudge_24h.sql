-- Match nudge: one calm push when a match has had no message a day after it was made.
--
-- The first line is the hardest part of a dating app, and a match nobody writes to is wasted. A day after the match, the
-- people in it who have not heard from each other get one short push ("Say hi to Kayla"). Tapping it opens THAT chat.
--
-- ONE batch, idempotent (safe to run twice). Rollback notes at the bottom.
--
-- Rules (all enforced in send_match_nudges):
--   * only matches made 24-48 hours before the run, so the first run can never reach the old backlog
--   * nobody ever wrote: matches.first_message_at is null AND there is no row in chats for the match
--   * each person is nudged at most ONCE per match (match_nudge_log), and at most ONE push per person per local day - a person
--     with several waiting matches gets a single grouped push ("You have 3 new matches"), never one per match
--   * both people are active (not archived / banned / admin), have a device and have not turned notifications off, and neither
--     has blocked the other
--   * only during the person's own day (09:00-21:00 local), only if they used the app in the last 14 days, and - on the live
--     run - the same holds the other automatic pushes obey (not in the app right now, no push in the last 45 minutes)
--   * each person is handled on their own: if one is in their night when the match turns a day old, the other still gets
--     theirs now, and the first gets theirs the next morning (still inside the 24-hour window)
--   * a push the server's own push_eligibility() refuses (category 'recommendation' is never sent 22:00-08:00) is not sent
--
-- Kill switch: set 'enabled' to false in match_nudge_settings() below (create or replace), or
--   select cron.unschedule('send-match-nudges');
-- Dry run (sends nothing, writes nothing, returns what WOULD go out):
--   select * from public.send_match_nudges(now(), null, true);
--   select * from public.send_match_nudges(now(), array['<user id>']::uuid[], true);
--
-- Depends on live objects: public.boost_push (the pg_net push helper), public.marketing_push_hold, public.user_timezone,
-- public.user_last_active_at, public.push_tokens, public.push_delivery_log, public.blocks.

-- 1. Data ---------------------------------------------------------------------------------------------------------------

-- Informational: when the first nudge for this match went out (the per-person truth is match_nudge_log).
alter table public.matches add column if not exists nudge_sent_at timestamptz;

-- Which person has been nudged about which match, and when. Server-only (RLS on, no policies, like boost_nudge_log).
create table if not exists public.match_nudge_log (
  match_id  uuid        not null references public.matches(id)  on delete cascade,
  user_id   uuid        not null references public.profiles(id) on delete cascade,
  local_day date        not null,
  sent_at   timestamptz not null default now(),
  variant   integer,
  primary key (match_id, user_id)
);
create index if not exists match_nudge_log_user_day_idx on public.match_nudge_log (user_id, local_day);
alter table public.match_nudge_log enable row level security;
revoke all on table public.match_nudge_log from anon, authenticated;
grant all on table public.match_nudge_log to service_role;

-- 2. Settings (one place for every number; same convention as boost_settings) -------------------------------------------

create or replace function public.match_nudge_settings()
returns jsonb
language sql
immutable
set search_path to ''
as $function$
  select jsonb_build_object(
    'enabled', true,
    'min_age_hours', 24,            -- a match must be at least this old...
    'max_age_hours', 48,            -- ...and no older than this (so a first run never touches the backlog)
    'window_start_min', 9 * 60,     -- local day only: 09:00
    'window_end_min', 21 * 60,      -- ...until 21:00
    'active_within_days', 14,       -- used the app in the last two weeks
    'recent_push_minutes', 45       -- live run: no push of any kind in the last 45 minutes
  );
$function$;

-- 3. Copy: calm, short, never guilt. Variant rotates per person per day. -------------------------------------------------

create or replace function public.match_nudge_copy(p_variant integer, p_name text, p_count integer)
returns table(title text, body text)
language sql
immutable
set search_path to ''
as $function$
  select v.title, v.body
  from (values
    -- one match, named
    ('one',  0, 'Say hi to ' || coalesce(p_name, ''),            'You matched recently. A short hello is all it takes.'),
    ('one',  1, coalesce(p_name, '') || ' is a match',           'Start the conversation with one easy question.'),
    ('one',  2, 'A hello for ' || coalesce(p_name, '') || '?',   'You two matched. Say hi while it is fresh.'),
    -- one match, no usable name
    ('anon', 0, 'A match is waiting',                            'You matched recently. Say hi and see where it goes.'),
    ('anon', 1, 'Say hello to your match',                       'A short hello is all it takes.'),
    ('anon', 2, 'Your match would love a hello',                 'Start with one easy question.'),
    -- several matches
    ('many', 0, coalesce(p_count, 0) || ' matches are waiting for a hello', 'Pick one and say hi. It only takes a moment.'),
    ('many', 1, 'You have ' || coalesce(p_count, 0) || ' new matches',       'Say hello to start a conversation.'),
    ('many', 2, 'Say hello to your matches',                                 coalesce(p_count, 0) || ' people matched with you and are waiting to hear from you.')
  ) as v(kind, n, title, body)
  where v.kind = case
          when coalesce(p_count, 1) > 1 then 'many'
          when btrim(coalesce(p_name, '')) = '' then 'anon'
          else 'one'
        end
    and v.n = mod(abs(coalesce(p_variant, 0)), 3);
$function$;

-- 4. The sender -----------------------------------------------------------------------------------------------------------
-- Run every 30 minutes by cron (below). Returns one row per person pushed (or, in a dry run, per person who WOULD be).

create or replace function public.send_match_nudges(
  p_now timestamptz default now(),
  p_only_users uuid[] default null,
  p_dry_run boolean default false
)
returns table(
  nudge_user uuid,
  nudge_kind text,
  nudge_match_ids uuid[],
  nudge_title text,
  nudge_body text,
  nudge_sent boolean
)
language plpgsql
security definer
set search_path to ''
as $function$
declare
  s jsonb := public.match_nudge_settings();
  v_now timestamptz := coalesce(p_now, now());
  -- A real run (not a back-dated test) also obeys the live "not in the app / no recent push" holds.
  v_live boolean := abs(extract(epoch from (coalesce(p_now, now()) - now()))) < 120;
  v_min_age interval := make_interval(hours => (s->>'min_age_hours')::int);
  v_max_age interval := make_interval(hours => (s->>'max_age_hours')::int);
  v_start int := (s->>'window_start_min')::int;
  v_end int := (s->>'window_end_min')::int;
  rec record;
  v_local timestamp;
  v_day date;
  v_min int;
  v_hold text;
  v_ids uuid[];
  v_count int;
  v_partner uuid;
  v_name text;
  v_variant int;
  v_title text;
  v_body text;
  v_data jsonb;
  v_inserted int;
begin
  if not coalesce((s->>'enabled')::boolean, false) then
    return;
  end if;
  -- Two overlapping runs must never both push (a real run only; a dry run writes nothing).
  if not p_dry_run and not pg_try_advisory_xact_lock(hashtextextended('send_match_nudges', 0)) then
    return;
  end if;

  for rec in
    select u.uid, public.user_timezone(p.timezone, p.country_code) as tz
    from (
      select m.user1_id as uid
      from public.matches m
      where m.created_at <= v_now - v_min_age and m.created_at > v_now - v_max_age
        and m.first_message_at is null
        and not exists (select 1 from public.chats c where c.match_id = m.id)
      union
      select m.user2_id
      from public.matches m
      where m.created_at <= v_now - v_min_age and m.created_at > v_now - v_max_age
        and m.first_message_at is null
        and not exists (select 1 from public.chats c where c.match_id = m.id)
    ) u
    join public.profiles p on p.id = u.uid
    where p.account_status = 'active'
      and p.is_admin is not true
      and coalesce(p.is_archived, false) = false
      and coalesce(p.notification_permission, '') <> 'denied'
      and exists (select 1 from public.push_tokens t where t.user_id = p.id)
      and (p_only_users is null or p.id = any(p_only_users))
    order by u.uid
  loop
    begin
      v_local := v_now at time zone rec.tz;
      v_day := v_local::date;
      v_min := extract(hour from v_local)::int * 60 + extract(minute from v_local)::int;

      -- Their own daytime only (never at night, whatever time zone they are in).
      continue when v_min < v_start or v_min >= v_end;
      -- One nudge push per person per local day.
      continue when exists (select 1 from public.match_nudge_log g where g.user_id = rec.uid and g.local_day = v_day);
      -- Used the app recently enough for this to make sense.
      continue when coalesce(public.user_last_active_at(rec.uid), '-infinity'::timestamptz)
                    < v_now - make_interval(days => (s->>'active_within_days')::int);

      if v_live then
        -- Not in the app right now, and not right after a match / message (the same hold the daily pushes obey).
        select h.hold_reason into v_hold from public.marketing_push_hold(rec.uid, false, false, true) h;
        continue when v_hold is not null;
        -- No push of any kind in the last 45 minutes.
        continue when exists (
          select 1 from public.push_delivery_log l
          where l.user_id = rec.uid and l.decision <> 'suppressed'
            and l.created_at > now() - make_interval(mins => (s->>'recent_push_minutes')::int));
      end if;

      -- This person's waiting matches: made a day ago, never written in, not nudged for this person yet, the other person
      -- is a real active member and neither has blocked the other. Newest first.
      select array_agg(q.match_id order by q.created_at desc, q.match_id),
             count(*)::int,
             (array_agg(q.partner_id order by q.created_at desc, q.match_id))[1],
             (array_agg(q.pname order by q.created_at desc, q.match_id))[1]
        into v_ids, v_count, v_partner, v_name
      from (
        select m.id as match_id, m.created_at, pp.id as partner_id, pp.first_name as pname
        from public.matches m
        join public.profiles pp on pp.id = case when m.user1_id = rec.uid then m.user2_id else m.user1_id end
        where (m.user1_id = rec.uid or m.user2_id = rec.uid)
          and m.created_at <= v_now - v_min_age and m.created_at > v_now - v_max_age
          and m.first_message_at is null
          and not exists (select 1 from public.chats c where c.match_id = m.id)
          and not exists (select 1 from public.match_nudge_log g where g.match_id = m.id and g.user_id = rec.uid)
          and pp.account_status = 'active'
          and pp.is_admin is not true
          and coalesce(pp.is_archived, false) = false
          and not exists (
            select 1 from public.blocks b
            where (b.blocker_id = rec.uid and b.blocked_id = pp.id) or (b.blocker_id = pp.id and b.blocked_id = rec.uid))
      ) q;
      continue when coalesce(v_count, 0) = 0;

      -- "ama serwaa" / "PRINCE" read as "Ama" / "Prince", like every other notification; a mixed-case name is left alone.
      v_name := split_part(btrim(coalesce(v_name, '')), ' ', 1);
      if v_name <> '' and (v_name = lower(v_name) or v_name = upper(v_name)) then
        v_name := initcap(lower(v_name));
      end if;

      v_variant := mod(abs(hashtext(rec.uid::text || ':' || v_day::text || ':match_nudge')), 3);
      select c.title, c.body into v_title, v_body
      from public.match_nudge_copy(v_variant, case when v_count = 1 then v_name else null end, v_count) c;

      -- One match: the tap opens that exact chat and the push wears their photo (senderId). Several: the chat list.
      v_data := case when v_count = 1
        then jsonb_build_object('action', 'open_chat', 'chatId', v_ids[1], 'matchId', v_ids[1], 'senderId', v_partner)
        else jsonb_build_object('action', 'open_chat')
      end;

      if p_dry_run then
        nudge_user := rec.uid; nudge_kind := case when v_count = 1 then 'single' else 'group' end;
        nudge_match_ids := v_ids; nudge_title := v_title; nudge_body := v_body; nudge_sent := false;
        return next;
        continue;
      end if;

      -- Recorded in the same transaction as the push is queued (pg_net sends it when this commits).
      insert into public.match_nudge_log (match_id, user_id, local_day, sent_at, variant)
      select x, rec.uid, v_day, v_now, v_variant from unnest(v_ids) as x
      on conflict (match_id, user_id) do nothing;
      get diagnostics v_inserted = row_count;
      if v_inserted <> v_count then
        raise exception 'match nudge for % was already recorded', rec.uid; -- rolls this person back; nothing is sent twice
      end if;
      update public.matches set nudge_sent_at = coalesce(nudge_sent_at, v_now) where id = any(v_ids);

      perform public.boost_push(rec.uid, v_title, v_body, 'recommendation', 'match_nudge',
                                'match_nudge:' || v_day::text, v_data);

      nudge_user := rec.uid; nudge_kind := case when v_count = 1 then 'single' else 'group' end;
      nudge_match_ids := v_ids; nudge_title := v_title; nudge_body := v_body; nudge_sent := true;
      return next;
    exception when others then
      raise warning 'send_match_nudges: skipping user % after error: %', rec.uid, sqlerrm;
    end;
  end loop;

  if not p_dry_run then
    delete from public.match_nudge_log where sent_at < v_now - interval '90 days';
  end if;
  return;
end;
$function$;

-- 5. Who may call them: the server only (same as send_boost_nudges / boost_push) -----------------------------------------

revoke all on function public.match_nudge_settings() from public, anon, authenticated;
revoke all on function public.match_nudge_copy(integer, text, integer) from public, anon, authenticated;
revoke all on function public.send_match_nudges(timestamptz, uuid[], boolean) from public, anon, authenticated;
grant execute on function public.match_nudge_settings() to service_role;
grant execute on function public.match_nudge_copy(integer, text, integer) to service_role;
grant execute on function public.send_match_nudges(timestamptz, uuid[], boolean) to service_role;

-- 6. Schedule: every 30 minutes (at :12 and :42, clear of the other hourly pushes). Only where pg_cron exists. --------------

do $cron$
begin
  if to_regnamespace('cron') is not null and to_regprocedure('cron.schedule(text,text,text)') is not null then
    perform cron.unschedule(j.jobid) from cron.job j where j.jobname = 'send-match-nudges';
    perform cron.schedule('send-match-nudges', '12,42 * * * *', 'select public.send_match_nudges();');
  end if;
end
$cron$;

-- ROLLBACK (run as one batch to remove the feature completely; nothing else depends on these objects):
--   select cron.unschedule('send-match-nudges');
--   drop function if exists public.send_match_nudges(timestamptz, uuid[], boolean);
--   drop function if exists public.match_nudge_copy(integer, text, integer);
--   drop function if exists public.match_nudge_settings();
--   drop table if exists public.match_nudge_log;
--   alter table public.matches drop column if exists nudge_sent_at;

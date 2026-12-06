-- Three compulsory daily pushes per member (was two).
--
-- plan_daily_pushes is the live definition (read 2026-12-05) with exactly three values changed:
--   1. "t.have < 2"         -> "t.have < 3"      a member is topped up until they have 3 planned/sent today
--   2. "v_need := 2 - u.have" -> "3 - u.have"
--   3. minimum gap between two of a member's daily pushes: 280 min (4h40) -> 180 min (3h). Three pushes can not fit
--      inside the five send windows (08-10, 11-13, 14-16, 17-19, 19-21) at 4h40 apart, so with the old gap most
--      members would still end up with two.
-- Everything else is untouched: windows, quiet hours (nothing after 21:00 local; planning stops at 20:30), the
-- "wait up to ~30 min if they are in the app" rule, follow-ups (about 1 day in 3), recommendations, streak and game
-- pushes, the 14-day "no repeated title" rule, and every cap on extra pushes.
--
-- Rollback: re-create the function with 2 / 2 / 280 (see 20261009210000_two_daily_pushes.sql).

CREATE OR REPLACE FUNCTION public.plan_daily_pushes(p_limit integer DEFAULT 500)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  u record;
  w record;
  m record;
  v_today date;
  v_midnight timestamptz;
  v_dow integer;
  v_active boolean;
  v_need integer;
  v_recent text[];
  v_pitches integer;
  v_pitch_today boolean;
  v_times timestamptz[];
  v_titles text[];
  v_pair boolean;
  v_paired boolean;
  v_added integer;
  v_send_at timestamptz;
  v_follow_at timestamptz;
  v_campaign uuid;
  v_touched uuid[] := '{}';
  v_checked integer := 0;
begin
  if not public.try_acquire_worker_lock('plan-daily-pushes', 300) then
    return 0;
  end if;

  begin
    for u in
      select p.id, lower(trim(p.email)) as email, p.country, p.created_at, z.tz, z.local_now,
             public.user_last_active_at(p.id) as last_active,
             coalesce(us.plan_name = 'premium'
                      and us.status in ('active', 'cancelled', 'payment_pending')
                      and (us.expires_at is null or us.expires_at > now() - interval '30 minutes'), false) as is_premium,
             t.have
      from public.profiles p
      cross join lateral (
        select public.user_timezone(p.timezone, p.country_code) as tz,
               now() at time zone public.user_timezone(p.timezone, p.country_code) as local_now
      ) z
      left join public.push_day_plans d on d.user_id = p.id and d.local_date = z.local_now::date
      -- The day's pushes so far: daily pushes sent or still to come, plus any
      -- other broadcast (manual) they got today.
      cross join lateral (
        select count(*) filter (where c.occurrence_time = 'rotation' and c.occurrence_date = z.local_now::date
                                  and not r.follow_up and r.status in ('pending', 'processing', 'sent'))
             + count(*) filter (where c.occurrence_time is distinct from 'rotation' and r.status = 'sent'
                                  and r.sent_at >= (z.local_now::date::timestamp at time zone z.tz)) as have
        from public.broadcast_recipients r
        join public.broadcast_campaigns c on c.id = r.campaign_id
        where r.user_id = p.id and r.created_at > now() - interval '2 days'
      ) t
      left join public.user_subscriptions us on us.user_id = p.id
      where coalesce(p.account_status, 'active') = 'active'
        and coalesce(p.is_admin, false) = false
        and coalesce(p.notification_permission, '') <> 'denied'
        and exists (select 1 from public.push_tokens pt where pt.user_id = p.id)
        and z.local_now::time < time '20:30'
        and t.have < 3
        -- Checked about hourly (planned, or topped up after a drop).
        and (d.checked_at is null or d.checked_at < now() - interval '50 minutes')
      order by d.checked_at nulls first, p.id
      limit p_limit
    loop
      begin
        v_today := u.local_now::date;
        v_midnight := v_today::timestamp at time zone u.tz;
        v_dow := extract(isodow from u.local_now)::integer;
        v_active := coalesce(u.last_active > now() - interval '3 days', false);
        v_need := 3 - u.have;

        -- Titles they've had in the last 14 days and today, today's push times,
        -- Premium messages in the last 7 days.
        select coalesce(array_agg(distinct c.title), '{}'),
               count(*) filter (where s.audience <> 'all' and r.created_at > now() - interval '7 days'),
               coalesce(array_agg(distinct c.title) filter (
                 where (c.occurrence_time = 'rotation' and c.occurrence_date = v_today) or r.sent_at >= v_midnight), '{}'),
               coalesce(array_agg(coalesce(r.sent_at, r.next_attempt_at)) filter (
                 where (c.occurrence_time = 'rotation' and c.occurrence_date = v_today and not r.follow_up)
                    or (c.occurrence_time is distinct from 'rotation' and r.sent_at >= v_midnight)), '{}'),
               coalesce(bool_or(s.audience <> 'all' and c.occurrence_date = v_today), false),
               coalesce(bool_or(r.follow_up and c.occurrence_date = v_today), false)
          into v_recent, v_pitches, v_titles, v_times, v_pitch_today, v_paired
        from public.broadcast_recipients r
        join public.broadcast_campaigns c on c.id = r.campaign_id
        left join public.scheduled_broadcasts s on s.id = c.scheduled_broadcast_id
        where r.user_id = u.id
          and r.status in ('pending', 'processing', 'sent')
          and r.created_at > now() - interval '14 days';

        -- About 1 day in 3, an active member's daily push gets a follow-up.
        v_pair := v_active and not v_paired and v_dow in (1, 3, 5, 6, 7) and random() < 0.35;
        v_added := 0;

        for w in
          select x.name,
                 date_trunc('minute', (v_today + x.from_t) + random() * (x.to_t - x.from_t)) as local_at
          from (values ('morning', time '08:00', time '10:00'),
                       ('midday', time '11:00', time '13:00'),
                       ('afternoon', time '14:00', time '16:00'),
                       ('early_evening', time '17:00', time '19:00'),
                       ('evening', time '19:00', time '21:00')) as x(name, from_t, to_t)
          order by random()
        loop
          exit when v_added >= v_need;
          v_send_at := w.local_at at time zone u.tz;
          continue when v_send_at < now() + interval '10 minutes';
          continue when exists (select 1 from unnest(v_times) t
                                where abs(extract(epoch from (t - v_send_at))) < 180 * 60);

          -- Something new to them in 14 days; if they've had everything, an
          -- older one (never one they already had today).
          select * into m from public.pick_rotation_message(
            u.email, u.country, u.created_at, u.is_premium, v_active, u.local_now, w.name, v_send_at,
            v_recent || v_titles, v_active and v_pitches < 2 and not v_pitch_today);
          if not found then
            select * into m from public.pick_rotation_message(
              u.email, u.country, u.created_at, u.is_premium, v_active, u.local_now, w.name, v_send_at,
              v_titles, false);
          end if;
          continue when not found;

          v_campaign := public.add_rotation_push(m.id, v_today, u.id, v_send_at, false, true);
          continue when v_campaign is null;
          v_times := v_times || v_send_at;
          v_titles := v_titles || m.title;
          v_pitch_today := v_pitch_today or m.audience <> 'all';
          v_added := v_added + 1;
          if not (v_campaign = any (v_touched)) then
            v_touched := v_touched || v_campaign;
          end if;

          -- The follow-up: a second, different message 3-8 minutes later
          -- (midday on, finishing before 9pm). Optional.
          if v_pair and not v_paired and w.name <> 'morning' and w.local_at::time <= time '20:50' then
            v_follow_at := v_send_at + make_interval(mins => 3 + floor(random() * 6)::integer);
            select * into m from public.pick_rotation_message(
              u.email, u.country, u.created_at, u.is_premium, v_active, u.local_now, w.name, v_follow_at,
              v_recent || v_titles, v_pitches < 2 and not v_pitch_today);
            if found then
              v_campaign := public.add_rotation_push(m.id, v_today, u.id, v_follow_at, true, false);
              if v_campaign is not null then
                v_paired := true;
                v_titles := v_titles || m.title;
                v_pitch_today := v_pitch_today or m.audience <> 'all';
                if not (v_campaign = any (v_touched)) then
                  v_touched := v_touched || v_campaign;
                end if;
              end if;
            end if;
          end if;
        end loop;

        insert into public.push_day_plans (user_id, local_date, planned, checked_at)
        values (u.id, v_today, u.have + v_added, now())
        on conflict (user_id, local_date) do update set planned = excluded.planned, checked_at = now();
        v_checked := v_checked + 1;
      exception when others then
        raise warning 'plan_daily_pushes: skipped user % (%)', u.id, sqlerrm;
      end;
    end loop;

    update public.broadcast_campaigns c
       set total_recipients = (select count(*) from public.broadcast_recipients r where r.campaign_id = c.id),
           status = 'processing'
     where c.id = any (v_touched);

    delete from public.push_day_plans where local_date < current_date - 30;
  exception when others then
    perform public.release_worker_lock('plan-daily-pushes');
    raise;
  end;

  perform public.release_worker_lock('plan-daily-pushes');
  return v_checked;
end;
$function$;

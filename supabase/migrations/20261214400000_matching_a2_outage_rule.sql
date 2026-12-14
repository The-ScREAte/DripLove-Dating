-- A2: scoring-outage pause only counts builds where NO normal deck was served (fallback = true, or an error other than the
-- 'slow_build' marker: slow but a deck WAS returned), and only with at least 20 builds in the 5-minute window.
-- Real-viewer-only rule for real members is kept.
create or replace function public.finalize_boosts()
returns jsonb language plpgsql security definer set search_path = '' as
$$
declare
  cfg jsonb := coalesce(public.deck_cfg('boost'), '{}'::jsonb);
  v_guarantee numeric := coalesce((cfg->>'guarantee_multiple')::numeric, 3);
  v_ext int := coalesce((cfg->>'extend_minutes_max')::int, 30);
  v_now timestamptz := now();
  s record;
  v_ends timestamptz;
  v_views int;
  v_seen int;
  v_likes int;
  v_mult numeric;
  v_result jsonb;
  v_kind text;
  v_extended int := 0;
  v_done int := 0;
  v_returned int := 0;
  v_blocker text;
  v_copy text;
  v_total int;
  v_bad int;
  v_total_real int;
  v_bad_real int;
  v_outage boolean;
  v_outage_real boolean;
begin
  -- scoring outage: more than 30% of the last 5 minutes' deck builds fell back or failed
  select count(*), count(*) filter (where fallback or (error is not null and error <> 'slow_build')) into v_total, v_bad
  from public.deck_builds where built_at >= v_now - interval '5 minutes';
  v_outage := v_total >= 20 and v_bad::numeric / v_total > 0.30;
  -- a real member's Boost only pauses for builds of REAL viewers (test traffic must not stop real clocks)
  select count(*), count(*) filter (where fallback or (error is not null and error <> 'slow_build')) into v_total_real, v_bad_real
  from public.deck_builds db where db.built_at >= v_now - interval '5 minutes' and not public.is_test_member(db.viewer_id);
  v_outage_real := v_total_real >= 20 and v_bad_real::numeric / v_total_real > 0.30;

  for s in
    select bs.*, b.id as b_id, b.ends_at as b_ends, b.kind as b_kind, b.started_at as b_started, p.account_status as acct
    from public.boost_sessions bs
    left join public.profile_boosts b on b.id = bs.boost_id
    left join public.profiles p on p.id = bs.member_id
    where bs.status = 'live'
    order by bs.created_at
    for update of bs skip locked
  loop
    begin
      if s.b_id is null or s.acct is null then
        -- the boost row or the member is gone: close quietly
        update public.boost_sessions set status = 'done', ended_at = v_now, result = jsonb_build_object('closed', 'boost_missing', 'returned', false)
         where id = s.id;
        continue;
      end if;

      v_ends := s.b_ends;

      -- pausing the account pauses the Boost clock
      if s.acct <> 'active' then
        if s.paused_at is not null then
          update public.profile_boosts set ends_at = ends_at + (v_now - s.paused_at) where id = s.b_id;
        end if;
        update public.boost_sessions set paused_at = v_now, outage_tick = null where id = s.id;
        continue;
      elsif s.paused_at is not null then
        update public.profile_boosts set ends_at = ends_at + (v_now - s.paused_at) where id = s.b_id returning ends_at into v_ends;
        update public.boost_sessions set paused_at = null where id = s.id;
      end if;

      -- scoring outage pauses the clock the same way (the first tick assumes the outage began one cron interval ago)
      if (case when public.is_test_member(s.member_id) then v_outage else v_outage_real end) then
        if s.outage_tick is null then
          insert into public.matching_events (kind, detail)
          values ('boost_clock_paused_outage', jsonb_build_object('session_id', s.id, 'member_id', s.member_id,
                  'builds', v_total, 'bad', v_bad));
        end if;
        update public.profile_boosts set ends_at = ends_at + (v_now - coalesce(s.outage_tick, v_now - interval '1 minute')) where id = s.b_id;
        update public.boost_sessions set outage_tick = v_now where id = s.id;
        continue;
      elsif s.outage_tick is not null then
        update public.profile_boosts set ends_at = ends_at + (v_now - s.outage_tick) where id = s.b_id returning ends_at into v_ends;
        update public.boost_sessions set outage_tick = null where id = s.id;
        insert into public.matching_events (kind, detail)
        values ('boost_clock_resumed_outage', jsonb_build_object('session_id', s.id, 'member_id', s.member_id));
      end if;

      -- 3x check one minute before the end: under it -> extend once, so nobody sees a false "ended"
      if not s.extended and v_ends - interval '1 minute' <= v_now then
        v_views := public.boost_count_views(s.member_id, s.started_at, v_ends);
        v_mult := v_views::numeric / greatest(1::numeric, s.baseline_views::numeric);
        if v_mult < v_guarantee then
          update public.profile_boosts set ends_at = v_ends + make_interval(mins => v_ext) where id = s.b_id;
          update public.boost_sessions set extended = true, checked_at = v_now, views_delivered = v_views where id = s.id;
          v_extended := v_extended + 1;
          continue;
        end if;
        update public.boost_sessions set checked_at = v_now where id = s.id;
      end if;

      if v_ends > v_now then
        continue;   -- still running
      end if;

      -- final end
      v_views := public.boost_count_views(s.member_id, s.started_at, v_ends);
      v_seen := v_views;
      select count(*)::int into v_likes from public.likes l
      where l.liked_id = s.member_id and l.created_at >= s.started_at and l.created_at < v_ends;
      v_mult := v_views::numeric / greatest(1::numeric, s.baseline_views::numeric);
      v_kind := coalesce(s.kind, s.b_kind);

      if v_mult < v_guarantee then
        -- RETURN the Boost, the way it was paid
        delete from public.profile_boosts where id = s.b_id;     -- free: the 24 h window opens again; premium: nothing used
        if v_kind = 'reward' and s.credit_id is not null then
          update public.streak_rewards set used = greatest(0, used - 1) where id = s.credit_id;
        end if;
        v_result := jsonb_build_object('seen', v_seen, 'likes', v_likes, 'multiple', round(v_mult, 2), 'extended', s.extended,
          'extended_minutes', case when s.extended then v_ext else 0 end, 'returned', true, 'ended_at', v_ends,
          'boost_id', s.b_id, 'views', v_views, 'baseline_views', s.baseline_views);
        update public.boost_sessions
           set status = 'done', ended_at = v_ends, views_delivered = v_views, likes_received = v_likes, refunded = true, result = v_result
         where id = s.id;
        v_returned := v_returned + 1;

        -- tell them (same suppression rules and dedupe key as the normal end push)
        v_blocker := public.boost_end_push_blocker(s.member_id, s.b_started, v_now, true);
        if v_blocker is null then
          perform public.boost_push(s.member_id, 'Your Boost was returned', public.boost_result_copy(v_result),
            'recommendation', 'boost_ended', 'boost_end:' || s.b_id,
            jsonb_build_object('action', 'open_boost', 'boostId', s.b_id));
        end if;
      else
        v_result := jsonb_build_object('seen', v_seen, 'likes', v_likes, 'multiple', round(v_mult, 2), 'extended', s.extended,
          'extended_minutes', case when s.extended then v_ext else 0 end, 'returned', false, 'ended_at', v_ends,
          'boost_id', s.b_id, 'views', v_views, 'baseline_views', s.baseline_views);
        update public.boost_sessions
           set status = 'done', ended_at = v_ends, views_delivered = v_views, likes_received = v_likes, refunded = false, result = v_result
         where id = s.id;
        v_done := v_done + 1;
        -- the normal end push (send_boost_end_pushes, every 5 min) picks this up and uses the result copy
      end if;
    exception when others then
      raise warning 'finalize_boosts: skipping session % after error: %', s.id, sqlerrm;
    end;
  end loop;
  return jsonb_build_object('extended', v_extended, 'done', v_done, 'returned', v_returned);
end;
$$;
revoke all on function public.finalize_boosts() from public, anon, authenticated;

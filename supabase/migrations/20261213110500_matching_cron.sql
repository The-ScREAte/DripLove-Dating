-- Matching & visibility, WP-A1 part 6: scheduled jobs and retention. cron.schedule with a job name updates that job, so re-running changes nothing.
--   member stats    every 30 min (:17 and :47)
--   group stats     every 30 min (:23 and :53)   - view floor, shortfall, 3-day capacity check (also re-applies Need to the member rows)
--   candidate cache every 10 min between 03:00 and 05:50 UTC, plus an hourly top-up at :50 outside that window: CALL of a PROCEDURE that rebuilds
--                   at most deck_extra.cache_batch_size (150) missing / stale viewers per tick and COMMITs after each one (no giant transaction)
--   retention       daily 05:25 UTC: card_views older than 60 days and deck_builds older than 14 days, in batches of 20,000 (deck_swipes is kept)
-- Times are chosen not to collide with the existing jobs (:07 exposure, :10/:12 pushes, :15 streak, :20 trim, :30 recommendations...).

create or replace function public.matching_prune()
returns jsonb language plpgsql volatile security definer set search_path = '' as
$$
declare
  ex jsonb := coalesce(public.deck_cfg('deck_extra'), '{}'::jsonb);
  v_cv_days int := coalesce((ex ->> 'card_views_keep_days')::int, 60);
  v_db_days int := coalesce((ex ->> 'deck_builds_keep_days')::int, 14);
  n int;
  v_cv bigint := 0;
  v_db bigint := 0;
begin
  loop
    delete from public.card_views where id in (select id from public.card_views where shown_at < now() - make_interval(days => v_cv_days) limit 20000);
    get diagnostics n = row_count;
    v_cv := v_cv + n;
    exit when n < 20000;
  end loop;
  loop
    delete from public.deck_builds where id in (select id from public.deck_builds where built_at < now() - make_interval(days => v_db_days) limit 20000);
    get diagnostics n = row_count;
    v_db := v_db + n;
    exit when n < 20000;
  end loop;
  return jsonb_build_object('card_views_deleted', v_cv, 'deck_builds_deleted', v_db);
end;
$$;
revoke all on function public.matching_prune() from public, anon, authenticated;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    -- the first version of this migration scheduled one nightly job; the batch jobs replace it
    if exists (select 1 from cron.job where jobname = 'matching-refresh-candidate-cache') then
      perform cron.unschedule('matching-refresh-candidate-cache');
    end if;
    perform cron.schedule('matching-refresh-member-stats', '17,47 * * * *', 'select public.refresh_member_stats();');
    perform cron.schedule('matching-refresh-group-stats',  '23,53 * * * *', 'select public.refresh_group_stats();');
    perform cron.schedule('matching-cache-night', '*/10 3-5 * * *', 'call public.refresh_candidate_cache_batch();');
    perform cron.schedule('matching-cache-topup', '50 0-2,6-23 * * *', 'call public.refresh_candidate_cache_batch();');
    perform cron.schedule('matching-prune', '25 5 * * *', 'select public.matching_prune();');
  end if;
end $$;

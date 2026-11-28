-- NOT APPLIED: jobs 1 and 2 belong to supabase_read_only_user, so the postgres role can't unschedule them
-- ("you don't own it"). Run this from the Supabase dashboard SQL editor, or set the edge-function secret
-- ALLOW_LEGACY_ANON_CRON=false (the old jobs only authenticate with the public anon key, so they then get 401).
-- check-dormant-chats-daily and cleanup-expired-matches-daily (the originals, with a hard-coded key and no cron
-- secret) run at the same minute as their secured "-v2" replacements, so each edge function is called twice a
-- day (the "heading somewhere?" chat question could be posted twice). Keep only the -v2 jobs.
do $$
begin
  perform cron.unschedule(jobid) from cron.job
   where jobname in ('check-dormant-chats-daily', 'cleanup-expired-matches-daily');
end $$;

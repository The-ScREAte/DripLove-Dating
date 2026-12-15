-- Live members now get the anonymous "Someone opened your profile" push through the gatekeeper (notify_types: profile_view, quiet hours = silent).
-- It used to stay in the in-app inbox for them. The pacing inside record_profile_view is unchanged: one view per viewer -> person per 6 h,
-- one push per pair per 7 days, at most 2 per person a day and 4 h apart, never between matched people, never right after a like,
-- never to archived members, never across blocks. The push carries no senderId, so it never shows who looked.
-- ROLLBACK: re-apply record_profile_view from 20261214140000_notify_senders.sql.
do $$
declare d text; f regprocedure := 'public.record_profile_view(uuid,text)'::regprocedure;
begin
  d := pg_get_functiondef(f);
  if position('if public.notify_enabled(p_viewed_id, ''gate'') then' in d) > 0 then
    d := replace(d, 'if public.notify_enabled(p_viewed_id, ''gate'') then', 'if false then  -- live members are pushed through the gatekeeper like everyone else');
    execute d;
  end if;
end $$;

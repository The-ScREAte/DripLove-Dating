-- FOLLOW-UPS: tell the app whether follow-ups are on for THIS member, so the chat notice and the Account row only appear for
-- people the feature is live for (mode 'test' = test accounts only; 'live' = everyone). Without this the app shows nothing.
-- Apply together with the other pending-review files. Safe to run more than once.

create or replace function public.get_my_milestone_settings()
returns jsonb language sql stable security definer set search_path to '' as $$
  select jsonb_build_object(
    'detection_enabled', public.milestone_detection_on(auth.uid()),
    'notice_seen', exists (select 1 from public.member_milestone_settings s where s.user_id = auth.uid() and s.notice_seen_at is not null),
    'live', public.follow_up_live_for(auth.uid()));
$$;
revoke all on function public.get_my_milestone_settings() from public, anon;
grant execute on function public.get_my_milestone_settings() to authenticated;

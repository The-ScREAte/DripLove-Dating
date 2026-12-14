-- NOTIFICATIONS PLAN, part 8 of 8: MEASURING (the stop rules) and the REPLAY of the old log through the new rules.
--
-- README
--  * notify_push_outcomes   one row per push that was sent: type, group, wording version, opened within 2 h, and whether the member
--                           then DID the thing within 2 h (reply / like or pass / open only for the rest).
--  * notify_member_week     per member, the pushes of the last 7 days (total, budgeted, always-sent) - the "per-member weekly counts".
--  * notify_stop_rules(days) the numbers of the spec's stop rules in one jsonb: opened within 2 h per push type, pushes per member
--                           per week by group, replies and matches per active member, 7-day retention, push permission denied, dead
--                           tokens removed (uninstall proxy), email unsubscribes / complaints per send, verified friends per 100
--                           active members. Compare the 'shadow'/old half with the live half (notify_enabled) when the A/B runs.
--  * notify_replay(from, to, bucket, buckets)  re-runs the pushes the old senders ACTUALLY SENT in a window through the gatekeeper's
--                           rules (the same notify_gate_eval, fed from a temporary log) and reports, per member group, how many the
--                           plan would have let through. Groups are the members' CURRENT groups; "hold" counts as not sent (a held
--                           push is retried later in real life, so this is a lower bound); contexts that need live data (still true,
--                           grouping keys) are not available in a replay. Nothing is written outside the session.
--  * All read-only for the app: execute is limited to the service role.
--
-- ROLLBACK: drop view notify_push_outcomes, notify_member_week; drop functions notify_stop_rules, notify_replay.

create or replace view public.notify_push_outcomes with (security_invoker = true) as
select l.id as log_id, l.user_id, l.created_at, l.notify_type, l.grp, l.wording_id, l.notification_id, n.opened_at,
       coalesce(n.opened_at is not null
                and n.opened_at <= l.created_at + make_interval(hours => public.notify_cfg('open_window_hours', 2)::int), false) as opened_2h,
       case
         when l.notify_type in ('message', 'your_turn', 'match') then
           exists (select 1 from public.chats c where c.sender_id = l.user_id and c.created_at > l.created_at
                   and c.created_at <= l.created_at + interval '2 hours')
         when l.notify_type in ('like', 'liked_me_reminder', 'daily_drop', 'interest_pick') then
           exists (select 1 from public.likes k where k.liker_id = l.user_id and k.created_at > l.created_at
                   and k.created_at <= l.created_at + interval '2 hours')
           or exists (select 1 from public.passes p where p.passer_id = l.user_id and p.passed_at > l.created_at
                      and p.passed_at <= l.created_at + interval '2 hours')
         else n.opened_at is not null and n.opened_at <= l.created_at + interval '2 hours'
       end as acted_2h
from public.push_delivery_log l
left join public.notifications n on n.id = l.notification_id
where l.decision = 'sent';
revoke all on public.notify_push_outcomes from public, anon, authenticated;

create or replace view public.notify_member_week with (security_invoker = true) as
select r.user_id,
       count(*) as pushes_7d,
       count(*) filter (where nt.always_sent = false) as budgeted_7d,
       count(*) filter (where nt.always_sent) as always_sent_7d,
       count(*) filter (where r.ntype in ('streak_risk', 'streak_restart') or nt.always_sent = false) as capped_7d    -- what the 30 a week hard cap counts
from (select l.user_id, coalesce(l.notify_type, public.notify_type_for(l.category, l.kind)) as ntype
      from public.push_delivery_log l where l.decision = 'sent' and l.created_at > now() - interval '7 days') r
join public.notify_types nt on nt.type = r.ntype
group by r.user_id;
revoke all on public.notify_member_week from public, anon, authenticated;

create or replace function public.notify_stop_rules(p_days integer DEFAULT 14)
returns jsonb language sql stable security definer set search_path = '' as
$$
  with win as (select now() - make_interval(days => p_days) as since),
  per_type as (
    select o.notify_type, count(*) as sends, round(avg(o.opened_2h::int)::numeric, 4) as opened_2h_rate, round(avg(o.acted_2h::int)::numeric, 4) as acted_2h_rate
    from public.notify_push_outcomes o, win where o.created_at > win.since and o.notify_type is not null group by 1),
  per_group as (
    select g.grp, count(distinct l.user_id) as members_pushed, count(*) as sends,
           round(count(*)::numeric / nullif(count(distinct l.user_id), 0) / (p_days / 7.0), 2) as pushes_per_member_per_week
    from public.push_delivery_log l
    join public.notify_member_groups g on g.user_id = l.user_id
    cross join win
    where l.decision = 'sent' and l.created_at > win.since group by 1),
  active as (select count(*) as n from public.notify_member_groups where grp in ('new', 'active', 'less_active'))
  select jsonb_build_object(
    'days', p_days,
    'opened_within_2h_by_type', coalesce((select jsonb_object_agg(notify_type, jsonb_build_object('sends', sends, 'opened_2h', opened_2h_rate, 'acted_2h', acted_2h_rate)) from per_type), '{}'::jsonb),
    'pushes_per_member_per_week_by_group', coalesce((select jsonb_object_agg(grp, jsonb_build_object('members', members_pushed, 'sends', sends, 'per_member_week', pushes_per_member_per_week)) from per_group), '{}'::jsonb),
    'members_over_30_a_week', (select count(*) from public.notify_member_week where capped_7d > 30),
    'matches_per_active_member', (select round(count(*)::numeric / nullif((select n from active), 0), 3)
                                  from public.matches m, win where m.created_at > win.since),
    'chat_messages_per_active_member', (select round(count(*)::numeric / nullif((select n from active), 0), 3)
                                        from public.chats c, win where c.created_at > win.since),
    -- members created 8-14 days ago who opened the app at least 7 days after signing up
    'retention_7d', (select round(avg((public.user_last_open_at(p.id) >= p.created_at + interval '7 days')::int)::numeric, 3)
                     from public.profiles p where p.created_at between now() - interval '14 days' and now() - interval '8 days'),
    'push_permission_denied_share', (select round(avg((notification_permission = 'denied')::int)::numeric, 4)
                                     from public.profiles where coalesce(account_status, 'active') = 'active'),
    'dead_tokens_removed', (select coalesce(sum(tokens_removed), 0) from public.push_delivery_log l, win where l.created_at > win.since),
    'email', jsonb_build_object(
      'marketing_sent', (select count(*) from public.email_send_queue q, win where q.kind = 'marketing' and q.status = 'sent' and q.sent_at > win.since),
      'unsubscribes', (select count(*) from public.email_suppression_list s, win where s.reason = 'unsubscribed' and s.created_at > win.since),
      'complaints', (select count(*) from public.email_complaint_log c, win where c.at > win.since),
      'cutback_active', public.notify_email_cutback()),
    'verified_friends_per_100_active_members', (select round(100.0 * count(*) / nullif((select n from active), 0), 2)
                                                from public.invites i, win where i.qualified_at > win.since)
  );
$$;
revoke all on function public.notify_stop_rules(integer) from public, anon, authenticated;
grant execute on function public.notify_stop_rules(integer) to service_role;

-- Replay: the pushes the old senders actually sent in [p_from, p_to), through the new rules, for one hash bucket of members.
create or replace function public.notify_replay(p_from timestamptz, p_to timestamptz, p_bucket integer DEFAULT 0, p_buckets integer DEFAULT 1)
returns jsonb language plpgsql volatile security definer set search_path = '' as
$$
declare
  r record;
  e jsonb;
  v_ntype text;
begin
  create temp table if not exists pg_temp.notify_sim_log (user_id uuid, created_at timestamptz, ntype text, notification_id uuid) on commit drop;
  create temp table if not exists pg_temp.notify_replay_out (user_id uuid, grp text, ntype text, decision text, reason text) on commit drop;
  truncate pg_temp.notify_sim_log; truncate pg_temp.notify_replay_out;
  perform set_config('notify.sim', '1', true);

  for r in
    select l.user_id, l.created_at, l.category, l.kind, l.notification_id
    from public.push_delivery_log l
    where l.decision = 'sent' and l.created_at >= p_from and l.created_at < p_to
      and abs(hashtext(l.user_id::text)) % greatest(p_buckets, 1) = p_bucket
    order by l.created_at, l.id
  loop
    e := public.notify_gate_eval(r.user_id, r.category, r.kind, null, '{}'::jsonb, r.created_at);
    v_ntype := e ->> 'type';
    insert into pg_temp.notify_replay_out values (r.user_id, coalesce(e ->> 'grp', 'no_group'), v_ntype, e ->> 'decision', e ->> 'reason');
    if e ->> 'decision' in ('send', 'silent') then
      insert into pg_temp.notify_sim_log values (r.user_id, r.created_at, v_ntype, coalesce(r.notification_id, gen_random_uuid()));
    end if;
  end loop;
  perform set_config('notify.sim', '', true);

  return jsonb_build_object(
    'by_group', (select coalesce(jsonb_object_agg(grp, jsonb_build_object('members', members, 'old', old, 'plan', plan, 'plan_always_sent', always_sent,
                 'plan_budgeted', plan - always_sent)), '{}'::jsonb)
                 from (select o.grp, count(distinct o.user_id) as members, count(*) as old,
                              count(*) filter (where o.decision in ('send', 'silent')) as plan,
                              count(*) filter (where o.decision in ('send', 'silent') and nt.always_sent) as always_sent
                       from pg_temp.notify_replay_out o join public.notify_types nt on nt.type = o.ntype group by o.grp) x),
    'by_decision', (select coalesce(jsonb_object_agg(k, n), '{}'::jsonb) from (select decision || '/' || coalesce(reason, '-') as k, count(*) as n from pg_temp.notify_replay_out group by 1) y),
    'by_type', (select coalesce(jsonb_object_agg(ntype, jsonb_build_object('old', old, 'plan', plan)), '{}'::jsonb)
                from (select ntype, count(*) as old, count(*) filter (where decision in ('send', 'silent')) as plan from pg_temp.notify_replay_out group by 1) z));
end;
$$;
revoke all on function public.notify_replay(timestamptz, timestamptz, integer, integer) from public, anon, authenticated;
grant execute on function public.notify_replay(timestamptz, timestamptz, integer, integer) to service_role;

-- A pass is remembered for longer each time the same person is passed again, and ends early when there is a real reason.
--   first pass            30 days   (unchanged)
--   passed again          60 days
--   third time            90 days
--   fourth time and more  120 days  (the ceiling - nobody is hidden for good by a pass)
--   early release (after 14 days): the person has since liked the member, or added a new approved photo - something changed,
--   so they are worth a second look.
-- Likes stay hidden for good, matches stay hidden, hellos and unmatch cool-downs keep their own rules.

alter table public.passes add column if not exists pass_count integer not null default 1;

create or replace function public.passes_count_repeat()
returns trigger language plpgsql set search_path = '' as
$$
begin
  -- a pass written again (the old one had ended) counts as another time; a same-day rewrite does not
  if new.passed_at > old.passed_at + interval '1 day' then
    new.pass_count := coalesce(old.pass_count, 1) + 1;
  else
    new.pass_count := old.pass_count;
  end if;
  return new;
end;
$$;
drop trigger if exists passes_count_repeat on public.passes;
create trigger passes_count_repeat before update of passed_at on public.passes
  for each row execute function public.passes_count_repeat();

-- Is this pass still keeping the person out of the member's queue?
create or replace function public.pass_is_hidden(p_passer uuid, p_passed uuid, p_at timestamptz, p_count integer)
returns boolean language sql stable security definer set search_path = '' as
$$
  select p_at + make_interval(days => least(120, 30 * greatest(1, coalesce(p_count, 1)))) > now()
     and not (p_at < now() - interval '14 days' and (
           exists (select 1 from public.likes l where l.liker_id = p_passed and l.liked_id = p_passer and l.created_at > p_at)
        or exists (select 1 from public.user_images ui where ui.user_id = p_passed and ui.is_approved = true
                   and ui.image_order <> -1 and ui.created_at > p_at)));
$$;
revoke all on function public.pass_is_hidden(uuid, uuid, timestamptz, integer) from public, anon, authenticated;

create or replace function public.queue_hidden_ids(p_viewer uuid)
returns uuid[] language sql stable security definer set search_path = '' as
$$
  select coalesce(array_agg(distinct x) filter (where x is not null), '{}'::uuid[])
  from (
    select p_viewer as x
    -- I already said yes
    union all select l.liked_id from public.likes l where l.liker_id = p_viewer
    -- I said no: remembered 30 days, longer each time the same person is passed again (see pass_is_hidden)
    union all select ps.passed_id from public.passes ps
      where ps.passer_id = p_viewer and public.pass_is_hidden(ps.passer_id, ps.passed_id, ps.passed_at, ps.pass_count)
    -- already matched, which includes a conversation opened by a hello
    union all select case when m.user1_id = p_viewer then m.user2_id else m.user1_id end
      from public.matches m where m.user1_id = p_viewer or m.user2_id = p_viewer
    -- blocked, either way (never reveals who blocked whom)
    union all select b.blocked_id from public.blocks b where b.blocker_id = p_viewer
    union all select b.blocker_id from public.blocks b where b.blocked_id = p_viewer
    -- unmatched recently: both stay out of each other's queue for the cool-down
    union all select case when c.user1_id = p_viewer then c.user2_id else c.user1_id end
      from public.match_cooldowns c
      where (c.user1_id = p_viewer or c.user2_id = p_viewer) and c.expires_at > now()
    -- a hello between us, either direction: while it waits for its answer, and for good if it was declined
    union all select case when i.sender_id = p_viewer then i.recipient_id else i.sender_id end
      from public.icebreakers i
      where (i.sender_id = p_viewer or i.recipient_id = p_viewer)
        and ((i.status = 'pending' and i.expires_at > now()) or i.status = 'declined')
  ) s;
$$;

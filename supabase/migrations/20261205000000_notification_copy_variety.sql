-- =====================================================================================
-- STAGED MIGRATION - NOT APPLIED. Review the wording, then apply deliberately.
--
-- Notification wording only: more variety, cleaner voice, no new sends.
--
--   * No logic, schedule, cap, recipient or quiet-hours rule changes. Members get exactly as many pushes as
--     today; they just stop seeing the same few phrases.
--   * Rotation pushes (scheduled_broadcasts, repeat_type = 'rotation'): +34 new messages. Each new row is a
--     CLONE of an existing live row for the same time-of-day window (same audience, activity, smart quiet,
--     windows and tap action unless noted), so it is scheduled and capped by the same engine.
--   * Event pushes (push_copy_variants): more phrasings for likes, grouped likes, matches, Break the ice
--     hellos and profile views. pick_push_copy() already rotates them and never repeats the last one.
--
-- House style (same as the 2026-11-28 refresh): plain sentences, no emoji, no fake urgency, no guilt, nothing
-- that promises something the app does not do (free members cannot see WHO liked them, so like pushes never say
-- "see who"). Every sentence is true on the day it is sent.
--
-- Safe to run twice: every insert checks for an existing row with the same title first.
--
-- ROLLBACK (only rows this file added, and only while they have never been sent):
--   delete from public.scheduled_broadcasts
--    where repeat_type = 'rotation' and total_sends = 0 and created_at >= '<timestamp you applied this>'
--      and title in (select title from <the list below>);   -- or simply set is_active = false for them
--   update public.push_copy_variants set active = false where created_at >= '<timestamp you applied this>';
-- =====================================================================================

-- ---------------------------------------------------------------------------------------------------------------
-- 1) Rotation messages. (template title, new title, new message, tap action or NULL = keep template's)
--    Templates are live rows that exist today; if a template is missing, that line is simply skipped.
with new_rows(template, title, message, tap) as (values
  -- Morning (template: Good morning)
  ('Good morning', 'Coffee and a quick look',      'Your morning could include a new conversation.', null),
  ('Good morning', 'Rise and shine',               'A fresh batch of people is waiting for you.', null),
  ('Good morning', 'Start the day softly',         'Read a profile or two and see who feels like your kind of person.', null),
  ('Good morning', 'New day, new maybe',           'Open DripLove and see who is around you this morning.', null),

  -- Midday (template: Lunch break?)
  ('Lunch break?', 'Midday pause',                 'Spend your lunch meeting someone new.', null),
  ('Lunch break?', 'Between meetings?',            'A two-minute break can turn into a good conversation.', null),
  ('Lunch break?', 'Something to look forward to', 'Meet someone interesting while you eat.', null),

  -- Afternoon (template: Afternoon check-in)
  ('Afternoon check-in', 'A quick detour',         'Step away from the to-do list and meet someone new.', null),
  ('Afternoon check-in', 'Make room for you',      'A few minutes on DripLove makes a nice reset.', null),
  ('Afternoon check-in', 'Slow afternoon?',        'Fill it with a good conversation.', null),

  -- Early evening and evening (template: Tonight?)
  ('Tonight?', 'Your evening, your pace',          'Browse a few profiles and message the ones that stand out.', null),
  ('Tonight?', 'Wind down with someone new',       'A good chat is a great way to end the day.', null),
  ('Tonight?', 'After-work hello',                 'You have earned an easy, friendly conversation.', null),
  ('Tonight?', 'Tonight''s plan',                  'Say hello to someone you have been curious about.', null),

  -- Late evening (template: End the day well)
  ('End the day well', 'Before you call it a night', 'One message tonight could be a nice surprise tomorrow.', null),
  ('End the day well', 'One last look',              'Someone new might already be here.', null),

  -- Any time (template: Take a look)
  ('Take a look', 'Plot twist',                    'The person you click with could be one like away.', null),
  ('Take a look', 'Stay curious',                  'Ask someone about their favorite place. It almost always works.', null),
  ('Take a look', 'Good chemistry takes a moment', 'Read their profile properly, then say something specific.', null),
  ('Take a look', 'A friendly opener',             'A warm hello beats a perfect one. Send one today.', null),
  ('Take a look', 'Meet someone this week',        'Your next great conversation can start with a single like.', null),
  ('Take a look', 'Worth a second look',           'Some people take a moment to notice. Give a profile a little time.', null),

  -- Profile care (template: Get noticed, taps the profile)
  ('Get noticed', 'First impressions',             'Swap in your best recent photo.', null),
  ('Get noticed', 'Show your good side',           'A clear, smiling photo makes it easier to say hello.', null),
  ('Get noticed', 'Tell a short story',            'Add a detail to your profile that starts a conversation.', null),
  ('Get noticed', 'Share a favorite',              'Add a favorite song, place or food. It gives people something to ask about.', null),
  ('Get noticed', 'Keep it current',               'A fresh photo or answer makes your profile feel alive.', null),

  -- Conversation nudges (template: Keep it going, taps the chat)
  ('Keep it going', 'Pick up the thread',          'Reply to a match and keep the conversation going.', null),
  ('Keep it going', 'Ask something fun',           'Try: what is the best trip you have ever taken?', null),
  ('Keep it going', 'Be specific',                 'Mention something from their profile. It shows you read it.', null),
  ('Keep it going', 'Say it your way',             'Your own words beat a copied line every time.', null),
  ('Keep it going', 'A kind word goes far',        'Send a message that makes someone smile.', null),
  ('Keep it going', 'Lead with a question',      'Ask one thing you really want to know.', null),
  ('Keep it going', 'Small talk, upgraded',        'Skip "how are you" and ask what made their week.', null)
)
insert into public.scheduled_broadcasts
select (jsonb_populate_record(
          null::public.scheduled_broadcasts,
          to_jsonb(t)
          || jsonb_build_object(
               'id',           gen_random_uuid(),
               'title',        n.title,
               'message',      n.message,
               'tap_action',   coalesce(n.tap, t.tap_action),
               'is_active',    true,
               'last_sent_at', null,
               'next_send_at', null,
               'total_sends',  0,
               'created_at',   now(),
               'updated_at',   now())
        )).*
from new_rows n
join lateral (
  select b.* from public.scheduled_broadcasts b
  where b.repeat_type = 'rotation' and b.title = n.template and b.is_active
  order by b.created_at
  limit 1
) t on true
where not exists (
  select 1 from public.scheduled_broadcasts x
  where x.repeat_type = 'rotation' and x.title = n.title
);

-- ---------------------------------------------------------------------------------------------------------------
-- 2) Event pushes: more phrasings. {name} = the other person's first name, {count} = a number.
--    An empty body means "keep the sender's own body" (Break the ice keeps its message preview).
insert into public.push_copy_variants (kind, title, body)
select v.kind, v.title, v.body
from (values
  -- like (someone liked you; free members cannot see who, so never "see who")
  ('like', 'Someone had you in mind',         'Open Liked Me to find out more.'),
  ('like', 'You made someone smile',          'A new like is waiting in Liked Me.'),
  ('like', 'Good news',                       'Someone just liked your profile.'),
  ('like', 'A little spark',                  'You have a new like. Take a look.'),
  ('like', 'Your profile did its job',        'Someone just liked it.'),
  ('like', 'Someone is a fan',                'Open Liked Me to see.'),

  ('like_group', '{count} people noticed you',     'Open Liked Me to see.'),
  ('like_group', 'Busy day in Liked Me',           '{count} new likes are waiting.'),
  ('like_group', '{count} likes and counting',     'Take a look in Liked Me.'),

  ('match', 'A match with {name}',            'Say hello while it is fresh.'),
  ('match', 'You and {name} clicked',         'Start with a simple hello.'),
  ('match', '{name} is a match',              'Your move.'),
  ('match', 'Good news from DripLove',        'You and {name} like each other.'),
  ('match', 'Matched with {name}',            'Say hello.'),

  ('icebreaker', '{name} reached out',        ''),
  ('icebreaker', '{name} sent a hello',       ''),
  ('icebreaker', '{name} said hello first',   ''),

  ('profile_view', 'Someone is interested',            'Your profile just got a visit.'),
  ('profile_view', 'Heads up',                         'Someone looked at your profile.'),
  ('profile_view', 'You are on someone''s radar',      'Open DripLove and see who is around.'),
  ('profile_view', 'A quiet admirer?',                 'Someone just viewed you.'),
  ('profile_view', 'You are getting attention',        'Someone just checked your profile.'),
  ('profile_view', 'Someone checked you out',          'They just viewed your profile.')
) as v(kind, title, body)
where not exists (
  select 1 from public.push_copy_variants c where c.kind = v.kind and c.title = v.title
);

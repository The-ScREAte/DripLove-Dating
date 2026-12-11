-- =====================================================================================
-- STAGED MIGRATION - NOT APPLIED. Review the wording, then apply deliberately.
--
-- NOTIFICATION VOICE: warmer, flirtier, more inviting (owner, 2026-12-11: "enticing ... our goal is to seduce, just like a dating
-- app does, but better"). Wording only: no schedule, cap, audience, recipient, quiet-hours or tap-action change - members get exactly
-- as many pushes as today.
--
--   1) The 81 live rotation pushes (public.scheduled_broadcasts): each row is rewritten in place, matched on its CURRENT title AND
--      message, so schedule, caps, audience and total_sends are untouched. A row that no longer matches is simply skipped.
--   2) The event pushes (public.push_copy_variants, 52 lines): the new lines are added and the old ones switched off (kept, not
--      deleted, so this is reversible). pick_push_copy() keeps rotating them and never repeats the last one. {name} and {count} work as before.
--
-- STYLE: a little teasing and curiosity, one emoji at most, short. Still true on the day it is sent: no fake urgency, no guilt, nothing the
-- app does not do. Like pushes never say who (free members cannot see WHO liked them); Premium lines say only what both tiers have
-- ("extra countries", "see who likes you"), because Silver sees the latest 25 likers and Gold all of them.
--
-- Safe to run twice.
--
-- ROLLBACK:
--   update public.push_copy_variants set active = (created_at < '<time you applied this>');
--   -- and for the rotation rows, run the same statement below with the old/new columns swapped.
-- =====================================================================================

-- 1) Rotation pushes: (old title, old message) -> (new title, new message)
with rewrites(old_title, old_message, new_title, new_message) as (values
  ('A friendly opener', 'A warm hello beats a perfect one. Send one today.', 'Make the first move 😉', 'A warm hello beats a perfect line. Send one today.'),
  ('A kind word goes far', 'Send a message that makes someone smile.', 'Make someone smile', 'One kind message can brighten a whole evening.'),
  ('A lot can change', 'New people join DripLove all the time. See who''s here now.', 'Fresh faces on DripLove', 'New people join every day. Come see who''s here.'),
  ('A quick detour', 'Step away from the to-do list and meet someone new.', 'Treat yourself', 'Step away from the to-do list and meet someone new.'),
  ('Add a recent photo', 'Recent photos help people get to know the real you.', 'Show them the real you', 'A recent photo helps the right people find you.'),
  ('After-work hello', 'You have earned an easy, friendly conversation.', 'After-work hello 💬', 'You''ve earned a little flirting. Say hi to someone.'),
  ('Afternoon check-in', 'Take a short break and see who''s around on DripLove.', 'Afternoon spark ✨', 'Take a short break and see who''s around.'),
  ('Ask a question', 'Not sure what to say? Ask about something in their profile.', 'Not sure what to say?', 'Ask about something in their profile. It''s an easy way in.'),
  ('Ask something fun', 'Try: what is the best trip you have ever taken?', 'Try this opener', '"What''s the best trip you''ve ever taken?" An easy, fun way in.'),
  ('Be specific', 'Mention something from their profile. It shows you read it.', 'Be a little specific', 'Mention something from their profile. It shows you paid attention.'),
  ('Be yourself', 'The best profiles feel real. Add a detail that shows who you are.', 'Be unforgettable', 'The best profiles feel real. Add a detail only you would write.'),
  ('Before you call it a night', 'One message tonight could be a nice surprise tomorrow.', 'Before you call it a night 🌙', 'One message tonight could be a lovely surprise tomorrow.'),
  ('Between meetings?', 'A two-minute break can turn into a good conversation.', 'Two minutes to spare?', 'A quick look could turn into a great conversation.'),
  ('Check your Liked Me', 'With Premium you can see everyone who likes you. Take a look.', 'Your Liked Me is waiting 👀', 'Premium lets you see who likes you. Take a look.'),
  ('Coffee and a quick look', 'Your morning could include a new conversation.', 'Coffee and a little flirting ☕', 'Your morning could include a new conversation.'),
  ('Curious who likes you?', 'New people join every day. With Premium, you see everyone who likes you.', 'Curious who likes you? 👀', 'Premium lets you see who''s into you, so you can like them back.'),
  ('End the day well', 'Before you sleep, see who''s on DripLove tonight.', 'End the day well 🌙', 'Before you sleep, see who''s on DripLove tonight.'),
  ('Evening plans?', 'Wind down with a few profiles. Someone might catch your eye.', 'Evening plans? 😉', 'Wind down with a few profiles. Someone might catch your eye.'),
  ('Explore somewhere new', 'Your Premium includes up to 3 extra countries. Try a new one this week.', 'Explore somewhere new 🌍', 'Your Premium includes extra countries. Try a new one this week.'),
  ('First impressions', 'Swap in your best recent photo.', 'First impressions matter', 'Swap in your best recent photo and see what happens.'),
  ('Fresh faces today', 'Take a look at who''s on DripLove today.', 'Fresh faces today ✨', 'Take a look at who''s on DripLove.'),
  ('Fresh start', 'New week, new possibilities. See who catches your eye today.', 'New week, new possibilities', 'See who catches your eye today.'),
  ('Friday energy', 'The weekend is here. See who you might meet.', 'Friday energy 🔥', 'The weekend is here. See who you might meet.'),
  ('Get noticed', 'A clear photo and a little personality go a long way. Give your profile a quick refresh.', 'Get noticed', 'A clear photo and a little personality go a long way. Refresh your profile.'),
  ('Good chemistry takes a moment', 'Read their profile properly, then say something specific.', 'Chemistry takes a moment', 'Read their profile properly, then say something specific.'),
  ('Good morning', 'Start your day with a quick look at who''s on DripLove.', 'Good morning, you ☀️', 'Start your day with a quick look at who''s on DripLove.'),
  ('Keep it current', 'A fresh photo or answer makes your profile feel alive.', 'Keep it fresh', 'A new photo or answer makes your profile feel alive.'),
  ('Keep it going', 'Good conversations grow when you keep them going. Reply to someone today.', 'Don''t let the spark fade 💬', 'Good conversations grow when you keep them going. Reply to someone today.'),
  ('Lead with a question', 'Ask one thing you really want to know.', 'Lead with curiosity', 'Ask one thing you really want to know.'),
  ('Love has no borders', 'Your Premium unlocks up to 3 more countries. Switch it up and meet someone new.', 'Love has no borders 🌍', 'Your Premium unlocks extra countries. Switch it up and meet someone new.'),
  ('Love has no borders', 'Your match might be in another country. Premium lets you explore up to 3 more.', 'Love has no borders 🌍', 'Your match might be in another country. Premium lets you explore extra countries.'),
  ('Lunch break?', 'Take a few minutes and see who catches your eye today.', 'Lunch break? 🍴', 'Take a few minutes and see who catches your eye.'),
  ('Make a move', 'Someone has to start the conversation. Why not you?', 'Make a move 😏', 'Someone has to start the conversation. Why not you?'),
  ('Make room for you', 'A few minutes on DripLove makes a nice reset.', 'Make room for you', 'A few minutes on DripLove makes a lovely reset.'),
  ('Make today count', 'Spend a few minutes on DripLove and see who catches your eye.', 'Make today count ✨', 'Spend a few minutes on DripLove and see who catches your eye.'),
  ('Meet beyond borders', 'Premium lets you explore up to 3 more countries. Your match could be anywhere.', 'Meet beyond borders 🌍', 'Premium lets you explore extra countries. Your match could be anywhere.'),
  ('Meet someone this week', 'Your next great conversation can start with a single like.', 'Meet someone this week', 'Your next great conversation can start with a single like.'),
  ('Midday pause', 'Spend your lunch meeting someone new.', 'Midday pause 😊', 'Spend your lunch meeting someone new.'),
  ('Midweek moment', 'Halfway through the week. A good time to start a new conversation.', 'Midweek moment', 'Halfway through the week. A good time to start something new.'),
  ('New day, new maybe', 'Open DripLove and see who is around you this morning.', 'New day, new maybe ☀️', 'Open DripLove and see who is around you this morning.'),
  ('New faces', 'New people join DripLove all the time. Take a look.', 'New faces, new chances', 'New people join DripLove every day. Take a look.'),
  ('One last look', 'Someone new might already be here.', 'One last look 🌙', 'Someone new might already be here.'),
  ('One small step', 'A like or a hello today could be the start of something real.', 'One small step 💗', 'A like or a hello today could be the start of something real.'),
  ('Open to something new?', 'Meet people who share your values. Take a look today.', 'Open to something new?', 'Meet people who share your values. Take a look today.'),
  ('Pick up the thread', 'Reply to a match and keep the conversation going.', 'Pick up the thread 💬', 'Reply to a match and keep the conversation going.'),
  ('Pick up where you left off', 'It only takes a minute to see who''s on DripLove today.', 'Pick up where you left off 💗', 'It only takes a minute to see who''s on DripLove today.'),
  ('Plot twist', 'The person you click with could be one like away.', 'Plot twist 😉', 'The person you click with could be one like away.'),
  ('Profile check', 'Give your profile a little love. Show people what makes you different.', 'Give your profile some love', 'Show people what makes you different.'),
  ('Quality over quantity', 'Take a moment with each profile. The right person is worth it.', 'Quality over quantity', 'Take a moment with each profile. The right person is worth it.'),
  ('Rise and shine', 'A fresh batch of people is waiting for you.', 'Rise and shine ☀️', 'A fresh batch of people is waiting for you.'),
  ('Say hello', 'Have a match? Send the first message and start the conversation.', 'Say hello 👋', 'Have a match? Send the first message and start the conversation.'),
  ('Say it your way', 'Your own words beat a copied line every time.', 'Say it your way', 'Your own words beat a copied line every time.'),
  ('Say something real', 'Thoughtful messages get better replies. Try one today.', 'Say something real', 'Thoughtful messages get better replies. Try one today.'),
  ('See who likes you', 'Premium shows you everyone who liked your profile, so you can like them back.', 'See who likes you 👀', 'Premium shows you who liked your profile, so you can like them back.'),
  ('Share a favorite', 'Add a favorite song, place or food. It gives people something to ask about.', 'Share a favorite', 'Add a favorite song, place or food. It gives people something to ask about.'),
  ('Show your good side', 'A clear, smiling photo makes it easier to say hello.', 'Show your good side 😊', 'A clear, smiling photo makes it easier to say hello.'),
  ('Slow afternoon?', 'Fill it with a good conversation.', 'Slow afternoon? 😏', 'Fill it with a good conversation.'),
  ('Small talk, upgraded', 'Skip "how are you" and ask what made their week.', 'Small talk, upgraded', 'Skip "how are you" and ask what made their week.'),
  ('Something real', 'Sometimes the right connection starts with one simple hello.', 'Something real 💗', 'Sometimes the right connection starts with one simple hello.'),
  ('Something to look forward to', 'Meet someone interesting while you eat.', 'Something to look forward to', 'Meet someone interesting while you eat.'),
  ('Stand out', 'A full profile helps people get to know you. Add a new photo or a few details.', 'Stand out from the crowd', 'A full profile helps people get to know you. Add a photo or a few details.'),
  ('Start the day softly', 'Read a profile or two and see who feels like your kind of person.', 'Start the day softly', 'Read a profile or two and see who feels like your kind of person.'),
  ('Start with hello', 'A simple hello is often all it takes. Send a message today.', 'Start with hello 👋', 'A simple hello is often all it takes. Send a message today.'),
  ('Stay curious', 'Ask someone about their favorite place. It almost always works.', 'Stay curious', 'Ask someone about their favorite place. It''s an easy way in.'),
  ('Still curious?', 'There are people you haven''t met yet. Come take a look.', 'Still curious? 👀', 'There are people you haven''t met yet. Come take a look.'),
  ('Sunday reset', 'A calm Sunday is a good time to refresh your profile and say hello.', 'Sunday reset', 'A calm Sunday is a good time to refresh your profile and say hello.'),
  ('Swipe smarter', 'Take your time. The connection you least expect could be the one.', 'Swipe with intention', 'Take your time. The connection you least expect could be the one.'),
  ('Take a look', 'A few minutes on DripLove could lead to your next great conversation.', 'Take a look 😉', 'A few minutes on DripLove could lead to your next great conversation.'),
  ('Tell a short story', 'Add a detail to your profile that starts a conversation.', 'Tell a short story', 'Add a detail to your profile that starts a conversation.'),
  ('Tonight?', 'Your next great conversation could start tonight.', 'Tonight? 🌙', 'Your next great conversation could start tonight.'),
  ('Tonight''s plan', 'Say hello to someone you have been curious about.', 'Tonight''s plan 😏', 'Say hello to someone you have been curious about.'),
  ('We miss you', 'Your profile is still here. Come see who''s new.', 'We miss you 💗', 'Your profile is still here. Come see who''s new.'),
  ('We saved you a spot', 'New people joined DripLove this week. Your next match could be one of them.', 'We saved you a spot ✨', 'New people joined DripLove this week. Your next match could be one of them.'),
  ('Weekend mood', 'Weekends are made for meeting new people. See who''s on DripLove.', 'Weekend mood 😎', 'Weekends are made for meeting new people. See who''s on DripLove.'),
  ('Who''s your type?', 'Take a look around. Someone interesting could be next.', 'Who''s your type? 😏', 'Take a look around. Someone interesting could be next.'),
  ('Wind down with someone new', 'A good chat is a great way to end the day.', 'Wind down with someone new', 'A good chat is a great way to end the day.'),
  ('Worth a second look', 'Some people take a moment to notice. Give a profile a little time.', 'Worth a second look', 'Some people take a moment to notice. Give a profile a little time.'),
  ('Your evening, your pace', 'Browse a few profiles and message the ones that stand out.', 'Your evening, your pace', 'Browse a few profiles and message the ones that stand out.'),
  ('Your likes are here', 'See everyone who liked you and make the first move.', 'Your likes are here 💗', 'See who liked you and make the first move.'),
  ('Your next hello', 'Someone could be waiting for a message like yours. Come say hello.', 'Your next hello 💬', 'Someone could be waiting for a message like yours. Come say hello.'),
  ('Your type is out there', 'Keep exploring. The right person could be one profile away.', 'Your type is out there 😍', 'Keep exploring. The right person could be one profile away.')
)
update public.scheduled_broadcasts b
   set title = r.new_title, message = r.new_message
  from rewrites r
 where b.title = r.old_title and b.message = r.old_message;

-- 2) Event pushes
create temp table _new_copy(kind text, title text, body text) on commit drop;
insert into _new_copy(kind, title, body) values
  ('like', 'A little spark ✨', 'You have a new like. Take a look.'),
  ('like', 'Someone has their eye on you 👀', 'Open Liked Me to see more.'),
  ('like', 'You caught someone''s attention', 'A new like is waiting for you.'),
  ('like', 'Someone likes what they see 💗', 'Open Liked Me to take a look.'),
  ('like', 'A secret admirer? 😉', 'Someone just liked your profile.'),
  ('like', 'Your profile is turning heads', 'A new like is waiting in Liked Me.'),
  ('like', 'You made someone smile', 'A new like is waiting in Liked Me.'),
  ('like', 'Heads up, heartbreaker 😏', 'You have a new like.'),
  ('like', 'Someone''s into you', 'Take a look in Liked Me.'),
  ('like', 'Good news 💗', 'Someone just liked your profile.'),
  ('like', 'Someone''s feeling you', 'A new like just landed.'),
  ('like', 'New like ✨', 'Someone is interested in you.'),
  ('like_group', '{count} people are into you 🔥', 'Take a look in Liked Me.'),
  ('like_group', 'You''re on a roll: {count} new likes', 'Open Liked Me to take a look.'),
  ('like_group', '{count} likes and counting 💗', 'Your profile is working.'),
  ('like_group', '{count} people noticed you', 'Open Liked Me to take a look.'),
  ('like_group', 'Busy day in Liked Me', '{count} new likes are waiting.'),
  ('like_group', 'You''re popular: {count} new likes ✨', 'Take a look in Liked Me.'),
  ('like_group', 'Your likes are adding up', '{count} new likes are waiting in Liked Me.'),
  ('like_group', '{count} new likes 😍', 'Someone out there has good taste.'),
  ('match', 'It''s a match with {name} 💘', 'You two like each other. Make the first move.'),
  ('match', '{name} likes you too', 'It''s mutual. Say hello.'),
  ('match', 'You and {name} clicked ✨', 'Start with a simple hello.'),
  ('match', 'New match: {name}', 'Say hi while it''s fresh.'),
  ('match', '{name} is a match 🔥', 'Your move.'),
  ('match', 'Matched with {name}', 'The first message is the hardest. Make it a good one.'),
  ('match', 'It''s mutual 💗', 'You and {name} like each other. Break the ice.'),
  ('match', '{name} said yes 😉', 'You matched. Say hello.'),
  ('match', 'A match with {name}', 'Send the first message.'),
  ('match', 'You matched with {name} 💞', 'Start the conversation.'),
  ('icebreaker', '{name} said hello 👋', ''),
  ('icebreaker', '{name} broke the ice 💬', ''),
  ('icebreaker', '{name} wants to chat', ''),
  ('icebreaker', 'A hello from {name}', ''),
  ('icebreaker', '{name} reached out', ''),
  ('icebreaker', '{name} is saying hi 😊', ''),
  ('icebreaker_liked_back', '{name} liked you back 💗', 'It''s a match.'),
  ('icebreaker_liked_back', 'It''s a match with {name}', 'Your hello got a like back.'),
  ('icebreaker_liked_back', 'You and {name} matched ✨', '{name} liked you back.'),
  ('icebreaker_match', '{name} replied to your hello 💬', 'It''s a match.'),
  ('icebreaker_match', '{name} said hi back', 'You two matched.'),
  ('icebreaker_match', 'It''s a match with {name} 💘', 'Your hello got an answer.'),
  ('icebreaker_match', 'You and {name} matched', '{name} answered your hello.'),
  ('icebreaker_match', 'Your hello worked 😉', '{name} wrote back. It''s a match.'),
  ('profile_view', 'Someone just checked you out 👀', 'Your profile caught their eye.'),
  ('profile_view', 'Someone''s curious about you', 'They just viewed your profile.'),
  ('profile_view', 'Eyes on you', 'Someone just viewed your profile.'),
  ('profile_view', 'Your profile got a visit', 'Someone stopped by to take a look.'),
  ('profile_view', 'You''re getting noticed 😉', 'Someone just looked at your profile.'),
  ('profile_view', 'Looking good', 'Your profile just got a visit.'),
  ('profile_view', 'On someone''s radar', 'Your profile caught their attention.'),
  ('profile_view', 'Heads turned', 'Someone stopped to take a look at your profile.');

insert into public.push_copy_variants(kind, title, body, active)
select n.kind, n.title, n.body, true
  from _new_copy n
 where not exists (select 1 from public.push_copy_variants v where v.kind = n.kind and v.title = n.title and v.body = n.body);

-- make sure a line that already existed (an older run) is switched on, then switch the old wording off
update public.push_copy_variants v set active = true
 where exists (select 1 from _new_copy n where n.kind = v.kind and n.title = v.title and n.body = v.body);
update public.push_copy_variants v set active = false
 where v.active
   and v.kind in (select distinct kind from _new_copy)
   and not exists (select 1 from _new_copy n where n.kind = v.kind and n.title = v.title and n.body = v.body);

-- VERIFY (after applying)
--   select kind, count(*) from public.push_copy_variants where active group by 1 order by 1;
--     -- expect: icebreaker 6, icebreaker_liked_back 3, icebreaker_match 5, like 12, like_group 8, match 10, profile_view 8
--   select count(*) from public.scheduled_broadcasts where is_active and title in ('Make the first move 😉','Rise and shine ☀️');  -- expect 2


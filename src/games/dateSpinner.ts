/**
 * First Date Spinner - date ideas plus the pure filtering / drawing / invite helpers.
 *
 * Every idea is a public, first-date-friendly plan with a "make it great" tip and a conversation starter that fits
 * the setting. Budget: 0 = free, 1 = low cost, 2 = a treat.
 */
import { drawUnseen, type Rng } from './random';
import { MORE_IDEAS } from './content/dateSpinner.more';

export type Vibe = 'chill' | 'active' | 'creative' | 'foodie';
export type Budget = 0 | 1 | 2;

export interface DateIdea {
  id: string;
  title: string;
  emoji: string;
  vibe: Vibe;
  budget: Budget;
  /** Fits "Want to ___ this weekend?" */
  invite: string;
  why: string;
  tip: string;
  starter: string;
}

export const VIBES: { id: Vibe; label: string; emoji: string }[] = [
  { id: 'chill', label: 'Chill', emoji: '🌿' },
  { id: 'active', label: 'Active', emoji: '⚡' },
  { id: 'creative', label: 'Creative', emoji: '🎨' },
  { id: 'foodie', label: 'Foodie', emoji: '🍜' },
];

export const BUDGETS: { id: Budget; label: string }[] = [
  { id: 0, label: 'Free' },
  { id: 1, label: 'Low cost' },
  { id: 2, label: 'Treat' },
];

export const MAX_SAVED = 3;

const BASE_IDEAS: DateIdea[] = [
  // ---- chill ----
  { id: 'coffee-walk', title: 'Coffee and a walk', emoji: '☕', vibe: 'chill', budget: 1, invite: 'grab a coffee and go for a walk', why: 'Short, easy and low pressure. If it clicks, the walk can always get longer.', tip: 'Pick a café near a park or waterfront so the walk is half the fun.', starter: 'What\'s your go-to order, and what does it say about you?' },
  { id: 'sunset', title: 'Catch the sunset', emoji: '🌅', vibe: 'chill', budget: 0, invite: 'catch the sunset somewhere nice', why: 'Free, beautiful, and the view does half the talking.', tip: 'Choose a busy public spot and check the sunset time beforehand.', starter: 'Best sunset you\'ve ever seen. Where was it?' },
  { id: 'picnic', title: 'Picnic in the park', emoji: '🧺', vibe: 'chill', budget: 1, invite: 'have a picnic in the park', why: 'Relaxed, personal, and you can talk without shouting over music.', tip: 'Each bring one snack you love. Instant conversation.', starter: 'What snack did you bring, and why is it the best one?' },
  { id: 'bookshop', title: 'Bookshop browse', emoji: '📚', vibe: 'chill', budget: 0, invite: 'browse a bookshop and pick a book for each other', why: 'You learn a lot about someone from what they pick up.', tip: 'Give yourselves 15 minutes to find a book for each other.', starter: 'What book changed the way you think?' },
  { id: 'gardens', title: 'Botanical gardens', emoji: '🌿', vibe: 'chill', budget: 1, invite: 'walk around the botanical gardens', why: 'Calm, pretty, and full of things to point at and talk about.', tip: 'Go in the late afternoon when it\'s cooler and the light is golden.', starter: 'If you could live anywhere in the world, where would it be?' },
  { id: 'tea-house', title: 'Tea house', emoji: '🍵', vibe: 'chill', budget: 1, invite: 'try a tea house I\'ve heard about', why: 'Cosy and quiet, perfect for actually getting to know someone.', tip: 'Order something neither of you has tried and swap sips.', starter: 'What\'s something you\'re weirdly picky about?' },
  { id: 'beach-walk', title: 'Beach walk', emoji: '🏖️', vibe: 'chill', budget: 0, invite: 'take a walk along the beach', why: 'Sea air, open space and no awkward silences.', tip: 'Go in daylight to a popular stretch of beach and grab a cold drink after.', starter: 'Beach holiday or city break, and why?' },
  { id: 'rooftop', title: 'Rooftop drinks', emoji: '🌃', vibe: 'chill', budget: 2, invite: 'get a drink at a rooftop spot', why: 'Feels special without being too much for a first date.', tip: 'Book a table if you can, and keep it to one or two drinks.', starter: 'What\'s the best thing that happened to you this month?' },
  { id: 'acoustic', title: 'Acoustic night', emoji: '🎸', vibe: 'chill', budget: 1, invite: 'catch some live acoustic music', why: 'Live music sets the mood, and quiet sets mean you can still talk.', tip: 'Arrive early to get a table where you can hear each other.', starter: 'What song is stuck in your head right now?' },
  { id: 'market-stroll', title: 'Weekend market stroll', emoji: '🛍️', vibe: 'chill', budget: 0, invite: 'stroll around the weekend market', why: 'Busy, public and full of things to chat about.', tip: 'Split up for ten minutes and find each other a tiny surprise.', starter: 'What\'s the best thing you\'ve ever found at a market?' },
  { id: 'lake', title: 'Lakeside or riverside walk', emoji: '🦢', vibe: 'chill', budget: 0, invite: 'go for a walk by the water', why: 'Walking side by side makes conversation easier than staring across a table.', tip: 'Stick to well-used paths and finish at a café.', starter: 'What do you do when you need to recharge?' },

  // ---- active ----
  { id: 'mini-golf', title: 'Mini golf', emoji: '⛳', vibe: 'active', budget: 1, invite: 'play a round of mini golf', why: 'Playful competition breaks the ice fast.', tip: 'Make a silly bet, like the loser picks the next song or snack.', starter: 'Are you competitive? Be honest.' },
  { id: 'bowling', title: 'Bowling', emoji: '🎳', vibe: 'active', budget: 1, invite: 'go bowling', why: 'Something to do with your hands and plenty of laughs.', tip: 'Celebrate every strike, and especially every gutter ball.', starter: 'What\'s a skill you\'re secretly proud of?' },
  { id: 'arcade', title: 'Arcade games', emoji: '🕹️', vibe: 'active', budget: 1, invite: 'hit the arcade', why: 'Nostalgia, friendly rivalry and no pressure to be cool.', tip: 'Pool your tickets at the end for the silliest prize.', starter: 'What game were you obsessed with as a kid?' },
  { id: 'hike', title: 'Easy daytime hike', emoji: '🥾', vibe: 'active', budget: 0, invite: 'do an easy hike', why: 'Fresh air and a shared goal. Great for active people.', tip: 'Choose a popular, busy trail, go in daylight and bring water.', starter: 'Mountains, beach or city. Pick one forever.' },
  { id: 'bikes', title: 'Rent bikes', emoji: '🚲', vibe: 'active', budget: 1, invite: 'rent bikes and explore a bit', why: 'Fun, light exercise and you see a lot in a short time.', tip: 'Plan a route with a snack stop in the middle.', starter: 'What\'s your favourite part of this city?' },
  { id: 'dance-class', title: 'Dance class', emoji: '💃', vibe: 'active', budget: 1, invite: 'try a beginner dance class', why: 'Laughing at yourselves together builds a connection fast.', tip: 'Pick a drop-in beginner class like salsa or afrobeats.', starter: 'Be honest: dance floor or wall?' },
  { id: 'climbing', title: 'Climbing gym', emoji: '🧗', vibe: 'active', budget: 2, invite: 'try the climbing gym', why: 'You cheer each other on, which is a great first-date feeling.', tip: 'Book a taster session so staff can show you the basics.', starter: 'What\'s the bravest thing you\'ve done this year?' },
  { id: 'karts', title: 'Go-karting', emoji: '🏎️', vibe: 'active', budget: 2, invite: 'go go-karting', why: 'Pure adrenaline and an easy story to laugh about after.', tip: 'Grab a drink afterwards to argue about who actually won.', starter: 'What\'s on your bucket list?' },
  { id: 'pool', title: 'Pool or table tennis', emoji: '🎱', vibe: 'active', budget: 1, invite: 'play some pool or table tennis', why: 'Easy to chat between turns, and it\'s fun even if you\'re bad.', tip: 'Best of three. Loser buys the drinks (soft drinks count).', starter: 'What\'s something you\'re terrible at but love anyway?' },
  { id: 'skating', title: 'Roller skating', emoji: '🛼', vibe: 'active', budget: 1, invite: 'go roller skating', why: 'Wobbly and hilarious, the perfect icebreaker.', tip: 'Hold the rail, hold the laughs, and go at a quiet time.', starter: 'What\'s the most fun you\'ve had this year?' },
  { id: 'paddle', title: 'Paddle boats or kayaks', emoji: '🛶', vibe: 'active', budget: 2, invite: 'rent a paddle boat or kayak', why: 'Teamwork, sunshine and a great photo.', tip: 'Pick a lake or harbour with rentals and staff around.', starter: 'Are you more of a planner or a "let\'s just go" person?' },
  { id: 'park-run', title: 'Morning park run', emoji: '🏃', vibe: 'active', budget: 0, invite: 'do an easy park run together', why: 'Endorphins, fresh air and a built-in reason to grab breakfast after.', tip: 'Keep it a gentle pace where you can still chat, then reward yourselves with brunch.', starter: 'Are you a morning person, or is this a huge sacrifice for you?' },
  { id: 'frisbee', title: 'Frisbee in the park', emoji: '🥏', vibe: 'active', budget: 0, invite: 'throw a frisbee around in the park', why: 'Silly, active and free. Nobody is good at it, which is the point.', tip: 'Pick a busy park on a sunny afternoon and bring cold water.', starter: 'What was your sport at school, if any?' },
  { id: 'football', title: 'Watch a local match', emoji: '⚽', vibe: 'active', budget: 1, invite: 'watch a local match together', why: 'Big atmosphere, built-in things to react to, and easy conversation.', tip: 'Pick a fun team to support for the day if neither of you has one.', starter: 'Who\'s your team, and how bad does a loss hurt?' },

  // ---- creative ----
  { id: 'paint-sip', title: 'Paint and sip', emoji: '🎨', vibe: 'creative', budget: 2, invite: 'go to a paint and sip class', why: 'You both leave with something to laugh about.', tip: 'Paint each other\'s portrait. Bad art is better art.', starter: 'If you could master any creative skill overnight, what would it be?' },
  { id: 'pottery', title: 'Pottery class', emoji: '🏺', vibe: 'creative', budget: 2, invite: 'try a pottery class', why: 'Hands busy, conversation easy, and a keepsake at the end.', tip: 'Choose a one-off taster class, no commitment needed.', starter: 'What\'s something you made that you were really proud of?' },
  { id: 'gallery', title: 'Museum or gallery', emoji: '🖼️', vibe: 'creative', budget: 0, invite: 'check out a museum or gallery', why: 'Endless things to talk about, and many are free.', tip: 'Each pick your favourite piece and explain why.', starter: 'What\'s the last thing that really inspired you?' },
  { id: 'photo-walk', title: 'Photo walk', emoji: '📸', vibe: 'creative', budget: 0, invite: 'go on a photo walk around town', why: 'You see the city through each other\'s eyes.', tip: 'Give each other a theme, like "something yellow" or "something old".', starter: 'Show me your favourite photo on your phone and tell me the story.' },
  { id: 'comedy', title: 'Comedy show', emoji: '🎤', vibe: 'creative', budget: 1, invite: 'catch a comedy show', why: 'Laughing together is one of the best first-date feelings.', tip: 'Avoid the front row unless you want to be part of the show.', starter: 'Who\'s the funniest person you know?' },
  { id: 'open-mic', title: 'Open mic night', emoji: '🎙️', vibe: 'creative', budget: 0, invite: 'check out an open mic night', why: 'Unpredictable and fun, with plenty to talk about between acts.', tip: 'Rate each act on a secret scale and compare scores at the end.', starter: 'If you had to perform tonight, what would you do?' },
  { id: 'cooking-class', title: 'Cooking class', emoji: '👩‍🍳', vibe: 'creative', budget: 2, invite: 'take a cooking class together', why: 'You team up, make a mess and eat the results.', tip: 'Pick a cuisine neither of you has cooked before.', starter: 'What dish reminds you of home?' },
  { id: 'craft-fair', title: 'Craft fair', emoji: '🧵', vibe: 'creative', budget: 0, invite: 'wander a craft fair', why: 'Colourful, relaxed, and full of little conversation starters.', tip: 'Find the strangest handmade thing there and give it a backstory.', starter: 'What\'s a hobby you\'d love to pick up?' },
  { id: 'trivia', title: 'Quiz night', emoji: '🧠', vibe: 'creative', budget: 0, invite: 'join a quiz night', why: 'Instant team, instant inside jokes.', tip: 'Come up with a ridiculous team name together.', starter: 'What random topic do you know way too much about?' },
  { id: 'theatre', title: 'Theatre or a play', emoji: '🎭', vibe: 'creative', budget: 2, invite: 'see a play', why: 'A shared experience you can talk about for ages after.', tip: 'Grab dessert afterwards to swap reviews.', starter: 'Who\'s someone you\'d love to see live?' },
  { id: 'board-games', title: 'Board-game café', emoji: '🎲', vibe: 'creative', budget: 1, invite: 'go to a board-game café', why: 'You learn how someone plays, and laughs, fast.', tip: 'Pick a quick co-op game so you\'re on the same team.', starter: 'Board games or video games? Defend your answer.' },

  // ---- foodie ----
  { id: 'street-food', title: 'Street food tour', emoji: '🌮', vibe: 'foodie', budget: 1, invite: 'do a little street food tour', why: 'Lots of small bites means lots of things to talk about.', tip: 'Share everything and rate each stop out of ten.', starter: 'What\'s the best thing you\'ve ever eaten from a street stall?' },
  { id: 'night-market', title: 'Night market', emoji: '🏮', vibe: 'foodie', budget: 1, invite: 'check out the night market', why: 'Lively, bright and busy, with food you can graze on together.', tip: 'Agree to try one thing neither of you has had before.', starter: 'Most adventurous thing you\'ve ever eaten?' },
  { id: 'brunch', title: 'Brunch date', emoji: '🥞', vibe: 'foodie', budget: 1, invite: 'get brunch', why: 'Daytime, relaxed, and great food. A safe bet.', tip: 'Go sweet and savoury and share.', starter: 'Are you a morning person or a "don\'t talk to me yet" person?' },
  { id: 'dessert-crawl', title: 'Dessert crawl', emoji: '🍰', vibe: 'foodie', budget: 1, invite: 'go on a dessert crawl', why: 'Sweet, fun and it moves, so there\'s no awkward sitting still.', tip: 'Three stops, one dessert each, and a final vote.', starter: 'What\'s your ultimate comfort dessert?' },
  { id: 'new-cuisine', title: 'Try a new cuisine', emoji: '🍜', vibe: 'foodie', budget: 2, invite: 'try a cuisine neither of us has had', why: 'A little adventure you share from the very first bite.', tip: 'Ask the staff for their favourite dish and order that.', starter: 'What food could you eat every day for the rest of your life?' },
  { id: 'food-festival', title: 'Food festival', emoji: '🎪', vibe: 'foodie', budget: 1, invite: 'go to a food festival', why: 'Music, food and people. The energy carries the date.', tip: 'Split up for five minutes and bring back a surprise for each other.', starter: 'What\'s a dish from home you think everyone should try?' },
  { id: 'ice-cream', title: 'Ice cream and a stroll', emoji: '🍦', vibe: 'foodie', budget: 1, invite: 'grab ice cream and go for a stroll', why: 'Sweet, simple and easy to extend if it\'s going well.', tip: 'Order the weirdest flavour on the menu. Respect.', starter: 'What flavour are you, and why?' },
  { id: 'suya', title: 'Suya and a stroll', emoji: '🔥', vibe: 'foodie', budget: 1, invite: 'get some suya and take a walk', why: 'Smoky, spicy and best shared, with an easy walk after.', tip: 'Ask how hot they like it before you order.', starter: 'How spicy is too spicy for you?' },
  { id: 'bakery', title: 'Bakery hop', emoji: '🥐', vibe: 'foodie', budget: 1, invite: 'do a bakery hop', why: 'Little treats and short walks between them.', tip: 'Grab one pastry at each stop and split it down the middle.', starter: 'What\'s a smell that instantly takes you back to childhood?' },
  { id: 'dinner', title: 'Dinner somewhere nice', emoji: '🍽️', vibe: 'foodie', budget: 2, invite: 'have dinner somewhere nice', why: 'A classic for a reason. Dressing up a little makes it feel special.', tip: 'Book ahead and choose somewhere quiet enough to talk.', starter: 'What\'s a goal you\'re working towards right now?' },
  { id: 'samples', title: 'Market tasting tour', emoji: '🧀', vibe: 'foodie', budget: 0, invite: 'wander the food market and try the free samples', why: 'A free way to eat your way around and find new favourites.', tip: 'Each pick your favourite stall and come back to buy one thing next time.', starter: 'What\'s a food you hated as a kid but love now?' },
  { id: 'snack-swap', title: 'Snack swap picnic', emoji: '🍪', vibe: 'foodie', budget: 0, invite: 'do a snack swap picnic in the park', why: 'You each bring a homemade or favourite snack. Instant story and taste test.', tip: 'Meet in a busy park and rate each other\'s snack out of ten.', starter: 'Who taught you to cook, if anyone?' },
  { id: 'smoothie', title: 'Juice or smoothie bar', emoji: '🥤', vibe: 'foodie', budget: 0, invite: 'grab a smoothie', why: 'Quick, healthy and perfect for a first meet.', tip: 'Make it a quick first meet, then plan something longer if it clicks.', starter: 'What does your perfect Saturday look like?' },
];

/** Every idea: the original ones above plus the newer ones in ./content/dateSpinner.more.ts. */
export const IDEAS: DateIdea[] = [...BASE_IDEAS, ...MORE_IDEAS];

export interface Filters { vibe: Vibe | 'any'; budget: Budget | 'any' }

/** Ideas matching the filters. `budget` is a ceiling: "Low cost" also includes free ideas. */
export function filterIdeas(filters: Filters, ideas: readonly DateIdea[] = IDEAS): DateIdea[] {
  return ideas.filter((idea) =>
    (filters.vibe === 'any' || idea.vibe === filters.vibe)
    && (filters.budget === 'any' || idea.budget <= filters.budget));
}

export interface Spin {
  idea: DateIdea;
  /** The seen list to save: ids spun since the last fresh shuffle, oldest first. */
  seen: string[];
  /** True when every idea in this mix had been spun and a new cycle began. */
  fresh: boolean;
}

/**
 * The next idea for a spin: one the player has not spun yet, never the one just shown. A filter that leaves fewer than
 * two ideas widens to the whole vibe, then to everything. Null only if there are no ideas at all.
 */
export function spinIdea(filters: Filters, seen: readonly string[] = [], rng: Rng = Math.random): Spin | null {
  let pool = filterIdeas(filters);
  // A one-idea pool can only repeat itself: widen to the whole vibe (then everything) instead.
  if (pool.length < 2) pool = filterIdeas({ vibe: filters.vibe, budget: 'any' });
  if (pool.length < 2) pool = IDEAS;
  const drawn = drawUnseen(pool, 1, seen, rng);
  const idea = drawn.picked[0];
  return idea ? { idea, seen: drawn.seen, fresh: drawn.fresh } : null;
}

/** The next idea for a newest-first "recent" list (the older helper's shape). */
export function nextIdea(filters: Filters, recent: readonly string[], rng: Rng = Math.random): DateIdea | null {
  return spinIdea(filters, recent.slice().reverse(), rng)?.idea ?? null;
}

export function budgetLabel(b: Budget): string {
  return b === 0 ? 'Free' : b === 1 ? 'Low cost' : 'Treat';
}

/** A ready-to-send invite. */
export function inviteLine(idea: DateIdea, day = 'this weekend'): string {
  return `Want to ${idea.invite} ${day}?`;
}

/** Toggle an idea in a saved list capped at MAX_SAVED (a full list ignores new additions). */
export function toggleSaved(saved: readonly string[], id: string): string[] {
  if (saved.includes(id)) return saved.filter((x) => x !== id);
  if (saved.length >= MAX_SAVED) return saved.slice();
  return [...saved, id];
}

export const SAFETY_TIP = 'First dates: meet somewhere public, get there and back on your own, and tell a friend where you\'ll be.';

/**
 * Two Truths & a Lie: Profile Edition - content, round building, scoring and the "write your own" helper.
 *
 * Each set is a short dating profile (name, age, bio) plus three statements. The lie always contradicts a clue in
 * the bio, so careful readers can spot it - the same habit that makes for great openers in real chats. After each
 * guess the player sees a follow-up question worth asking about one of the truths.
 */
import { drawUnseen, shuffle, type Rng } from './random';
import { MORE_SETS, MORE_TIPS } from './content/twoTruths.more';

export interface TruthSet {
  id: string;
  name: string;
  age: number;
  bio: string;
  truths: [string, string];
  lie: string;
  clue: string;
  followUp: string;
}

export const ROUND_SIZE = 6;

const BASE_SETS: TruthSet[] = [
  { id: 'ama', name: 'Ama', age: 26, bio: 'Nurse on night shifts. Coffee is basically my personality.', truths: ['I once helped deliver a baby in a hospital lift.', 'I\'ve run two half-marathons.'], lie: 'I can\'t stand the taste of coffee.', clue: 'Her bio says coffee is basically her personality.', followUp: 'Wait, a baby in a lift? How did that even happen?' },
  { id: 'kofi', name: 'Kofi', age: 29, bio: 'Software engineer. Terrified of heights. My mum\'s jollof is undefeated.', truths: ['I\'ve been to nine countries.', 'I won a cooking contest with my mum\'s jollof recipe.'], lie: 'I went bungee jumping at Victoria Falls last year.', clue: 'He\'s terrified of heights.', followUp: 'What\'s the secret to the jollof, or is it classified?' },
  { id: 'chioma', name: 'Chioma', age: 24, bio: 'Law student. Allergic to cats, obsessed with dogs.', truths: ['I made the final of a moot court competition.', 'I can quote every Nollywood classic from the 2000s.'], lie: 'I\'ve adopted two rescue cats.', clue: 'She\'s allergic to cats.', followUp: 'Okay, top three Nollywood classics. No pressure.' },
  { id: 'jake', name: 'Jake', age: 31, bio: 'Vegetarian for ten years. Weekend hiker.', truths: ['I\'ve hiked part of the Appalachian Trail.', 'I grow my own chillies on my balcony.'], lie: 'My brisket is famous at every barbecue.', clue: 'He\'s been vegetarian for ten years.', followUp: 'How hot are we talking with those chillies?' },
  { id: 'priya', name: 'Priya', age: 27, bio: 'Junior doctor. Never learned to drive, and proud of my bus pass.', truths: ['I\'ve watched every season of Bake Off twice.', 'I can still do a perfect cartwheel.'], lie: 'I drove across Canada on a solo road trip.', clue: 'She never learned to drive.', followUp: 'Which Bake Off season is the best one?' },
  { id: 'tunde', name: 'Tunde', age: 30, bio: 'Chef. Can\'t handle spicy food. Weak stomach, strong heart.', truths: ['I\'ve cooked for a wedding of 300 guests.', 'I learned to cook from YouTube videos.'], lie: 'I hold the record at my local hot-wing challenge.', clue: 'He can\'t handle spicy food.', followUp: '300 guests? What was on the menu?' },
  { id: 'sophie', name: 'Sophie', age: 25, bio: 'Primary school teacher from Manchester. Never been on a plane.', truths: ['I taught 30 seven-year-olds to line dance.', 'I can recite the whole Lion King script.'], lie: 'I spent my gap year backpacking in Bali.', clue: 'She\'s never been on a plane.', followUp: 'Which Lion King scene do you do best?' },
  { id: 'kwame', name: 'Kwame', age: 28, bio: 'Banker by day, drummer in a band by night.', truths: ['I played a set at my best friend\'s wedding.', 'I\'ve read 40 books this year.'], lie: 'I\'ve never played a musical instrument.', clue: 'He\'s the drummer in a band.', followUp: 'What\'s the best book out of those 40?' },
  { id: 'aisha', name: 'Aisha', age: 23, bio: 'Marine biology student. I could swim before I could walk.', truths: ['I\'ve seen a whale shark up close.', 'I keep a list of every beach I\'ve visited.'], lie: 'I\'ve never learned to swim.', clue: 'She could swim before she could walk.', followUp: 'Where did you see the whale shark? That\'s unreal.' },
  { id: 'liam', name: 'Liam', age: 33, bio: 'Firefighter in Toronto. Proud member of the 5am club.', truths: ['I\'ve rescued a cat from a tree. Literally.', 'I make pancakes shaped like maple leaves.'], lie: 'I\'ve never seen a sunrise.', clue: 'He\'s up at 5am every day.', followUp: 'Did the cat appreciate the rescue?' },
  { id: 'zara', name: 'Zara', age: 26, bio: 'Graphic designer. Only child, and yes, I was spoiled.', truths: ['I designed a logo you\'ve probably seen on a bus.', 'I collect vintage film cameras.'], lie: 'I grew up sharing a room with my three sisters.', clue: 'She\'s an only child.', followUp: 'Which bus? Now I need to look out for it.' },
  { id: 'daniel', name: 'Daniel', age: 29, bio: 'Accountant. Sadly lactose intolerant.', truths: ['I ran a marathon in under four hours.', 'I speak three languages.'], lie: 'I\'ve been a judge at a cheese-tasting competition.', clue: 'He\'s lactose intolerant.', followUp: 'Which three languages? Which one do you dream in?' },
  { id: 'nia', name: 'Nia', age: 27, bio: 'Trainee pilot. I\'ve lived in five countries.', truths: ['I can say "thank you" in twelve languages.', 'I\'ve flown solo along the coast at sunset.'], lie: 'I\'ve never left my hometown.', clue: 'She\'s lived in five countries.', followUp: 'What did the coast look like from up there?' },
  { id: 'femi', name: 'Femi', age: 32, bio: 'Architect. In bed by 10pm, every night, no exceptions.', truths: ['I designed a school in my grandmother\'s village.', 'I built a treehouse with my nephews.'], lie: 'I\'m always the last one to leave the party at 4am.', clue: 'He\'s in bed by 10pm every night.', followUp: 'What was the hardest part of designing the school?' },
  { id: 'grace', name: 'Grace', age: 25, bio: 'Nursery teacher. My biggest fear is deep water.', truths: ['I\'ve knitted a blanket for every new baby in my family.', 'I know every word to "Water No Get Enemy".'], lie: 'I\'m a certified scuba diver.', clue: 'Her biggest fear is deep water.', followUp: 'How many blankets are we talking?' },
  { id: 'ryan', name: 'Ryan', age: 30, bio: 'Personal trainer. Never had a drink in my life.', truths: ['I trained a grandmother to deadlift her body weight.', 'I make the best smoothie bowls you\'ll ever taste.'], lie: 'I\'ve tried every craft beer in the city.', clue: 'He\'s never had a drink.', followUp: 'What goes in the perfect smoothie bowl?' },
  { id: 'hannah', name: 'Hannah', age: 28, bio: 'Photographer from Leeds. Vegan for six years.', truths: ['I shot a wedding on top of a mountain.', 'I met a famous singer by accident in a lift.'], lie: 'I won our local burger-eating contest.', clue: 'She\'s been vegan for six years.', followUp: 'Which singer?! Please tell me you said something.' },
  { id: 'kemi', name: 'Kemi', age: 24, bio: 'Medical student. The youngest of six.', truths: ['I won a national spelling bee.', 'I can braid hair in under an hour.'], lie: 'I\'ve never had to share a bathroom in my life.', clue: 'She\'s the youngest of six.', followUp: 'What word won you the spelling bee?' },
  { id: 'chidi', name: 'Chidi', age: 31, bio: 'Electrician. I hate the cold with a passion.', truths: ['I rewired my parents\' entire house.', 'I\'ve seen Burna Boy live three times.'], lie: 'My dream holiday is two weeks in the Arctic.', clue: 'He hates the cold.', followUp: 'Which of the three Burna Boy shows was the best?' },
  { id: 'olivia', name: 'Olivia', age: 29, bio: 'Vet nurse. Proud mum of three rescue dogs.', truths: ['I helped deliver a litter of nine puppies.', 'I did a bungee jump in New Zealand.'], lie: 'I\'ve never had a pet.', clue: 'She has three rescue dogs.', followUp: 'Nine puppies! Did you get to name any of them?' },
  { id: 'malik', name: 'Malik', age: 27, bio: 'Barber. I can\'t sing to save my life.', truths: ['I\'ve done over 5,000 haircuts.', 'I make my own beard oil.'], lie: 'I sang the national anthem at a stadium.', clue: 'He can\'t sing to save his life.', followUp: 'What\'s the biggest haircut glow-up you\'ve ever done?' },
  { id: 'adwoa', name: 'Adwoa', age: 26, bio: 'Fashion designer. I\'ve never owned a pair of heels.', truths: ['I dressed a bride and all eight of her bridesmaids.', 'I learned to sew on my grandmother\'s machine.'], lie: 'My heel collection has its own wardrobe.', clue: 'She\'s never owned heels.', followUp: 'Eight bridesmaids. How did you keep everyone happy?' },
  { id: 'ben', name: 'Ben', age: 34, bio: 'Chemistry teacher. Grew up on a farm in Saskatchewan.', truths: ['I can drive a tractor.', 'I still love a good (safe) explosion in class.'], lie: 'I\'d never seen a cow until I was 20.', clue: 'He grew up on a farm.', followUp: 'What\'s the best experiment you show your class?' },
  { id: 'fatima', name: 'Fatima', age: 25, bio: 'Pharmacist. Tea person. Coffee is a hard no.', truths: ['I\'ve climbed Mount Kilimanjaro.', 'I bake fresh bread every Sunday.'], lie: 'I drink four espressos a day.', clue: 'Coffee is a hard no for her.', followUp: 'What was the view like from the top of Kilimanjaro?' },
  { id: 'sam', name: 'Sam', age: 28, bio: 'Journalist. Never learned to ride a bike.', truths: ['I once interviewed a president.', 'I host a podcast about street food.'], lie: 'I cycled from London to Paris for charity.', clue: 'Sam never learned to ride a bike.', followUp: 'What\'s the best street food you\'ve covered on the podcast?' },
  { id: 'esi', name: 'Esi', age: 27, bio: 'Event planner. I sleep with the light on. Don\'t judge.', truths: ['I planned a wedding for 800 guests.', 'I\'ve danced at Chale Wote every single year.'], lie: 'My favourite hobby is exploring caves.', clue: 'She sleeps with the light on.', followUp: 'What\'s Chale Wote like for someone who\'s never been?' },
  { id: 'marcus', name: 'Marcus', age: 30, bio: 'Data analyst. Seriously allergic to peanuts.', truths: ['I can solve a Rubik\'s cube in under a minute.', 'I coach a kids\' basketball team.'], lie: 'Peanut butter on toast is my daily breakfast.', clue: 'He\'s allergic to peanuts.', followUp: 'How\'s the team doing this season?' },
  { id: 'ifeoma', name: 'Ifeoma', age: 29, bio: 'Bank manager. Not a morning person. At all.', truths: ['I\'ve visited 20 of Nigeria\'s 36 states.', 'I make my own zobo.'], lie: 'I go for a run at 5am every day.', clue: 'She\'s not a morning person.', followUp: 'Which state surprised you the most?' },
  { id: 'yaw', name: 'Yaw', age: 26, bio: 'Student in Kumasi. Never been outside Ghana.', truths: ['I won a football tournament as goalkeeper.', 'I cook waakye better than my aunty.'], lie: 'I spent last Christmas in New York.', clue: 'He\'s never been outside Ghana.', followUp: 'Bold claim about the waakye. Does your aunty know?' },
  { id: 'jess', name: 'Jess', age: 32, bio: 'Nurse in London. Horror films are a no from me.', truths: ['I\'ve sung karaoke in Tokyo.', 'I volunteer in the first-aid tent at festivals.'], lie: 'I\'ve watched every Saw film twice.', clue: 'Horror films are a no for her.', followUp: 'What did you sing in Tokyo?' },
  { id: 'tomi', name: 'Tomi', age: 25, bio: 'Content creator. Terrible with directions.', truths: ['My cooking page has 50k followers.', 'I baked a five-tier cake for my sister\'s wedding.'], lie: 'I worked as a city tour guide for three summers.', clue: 'She\'s terrible with directions.', followUp: 'Five tiers! What flavour was it?' },
  { id: 'emeka', name: 'Emeka', age: 33, bio: 'Doctor. Never owned a car. I cycle everywhere.', truths: ['I cycle 20 km to work.', 'I\'ve played saxophone in church since I was 12.'], lie: 'I spent my first salary on a sports car.', clue: 'He\'s never owned a car.', followUp: 'What\'s your go-to song on the sax?' },
];

/** Every profile: the original ones above plus the newer ones in ./content/twoTruths.more.ts. */
export const SETS: TruthSet[] = [...BASE_SETS, ...MORE_SETS];

export interface RoundItem { set: TruthSet; statements: string[]; lieIndex: number }

export interface RoundDraw {
  round: RoundItem[];
  /** The seen list to save: ids shown since the last fresh shuffle, oldest first. */
  seen: string[];
  /** True when every profile had been shown and a new cycle began. */
  fresh: boolean;
}

/** ROUND_SIZE profiles the player has not seen yet, each with its three statements in random order. */
export function buildRoundFromSeen(seen: readonly string[] = [], rng: Rng = Math.random): RoundDraw {
  const drawn = drawUnseen(SETS, ROUND_SIZE, seen, rng);
  const round = drawn.picked.map((set) => {
    const statements = shuffle([set.truths[0], set.truths[1], set.lie], rng);
    return { set, statements, lieIndex: statements.indexOf(set.lie) };
  });
  return { round, seen: drawn.seen, fresh: drawn.fresh };
}

/** A round for a newest-first "recent" list (the older helper's shape). */
export function buildRound(recent: readonly string[] = [], rng: Rng = Math.random): RoundItem[] {
  return buildRoundFromSeen(recent.slice().reverse(), rng).round;
}

export interface Rating { title: string; message: string }

export function rateScore(correct: number, total: number): Rating {
  const share = total > 0 ? correct / total : 0;
  if (share === 1) return { title: 'Profile detective', message: 'You read every bio like a pro. That attention is exactly what great first messages are made of.' };
  if (share >= 2 / 3) return { title: 'Sharp reader', message: 'You catch the details most people scroll past. Use them in your openers.' };
  if (share >= 1 / 3) return { title: 'Getting there', message: 'The clue is always in the bio. Slow down and read it twice.' };
  return { title: 'Read the bio first', message: 'Every lie clashed with the bio. Read it first, then guess.' };
}

/** Lessons shown under each reveal, about writing a prompt people want to reply to. */
const BASE_TIPS: string[] = [
  'Specific beats general. "I\'ve run two half-marathons" says more than "I like fitness".',
  'A great prompt invites a question. If nobody could ask "wait, how?", add a detail.',
  'Numbers make things real: 300 guests, 40 books, nine countries.',
  'Little stories beat lists of hobbies. One moment is more memorable than five interests.',
  'Keep it light. A two truths and a lie prompt should be fun to guess, not a test.',
  'Make your lie believable. The best ones almost sound true.',
  'Mix it up: one adventure, one skill, one funny fact.',
  'Read their bio before you reply. Mentioning a detail shows you actually looked.',
];

export const TIPS: string[] = [...BASE_TIPS, ...MORE_TIPS];

// ---------------- "Write your own" helper ----------------

const CLICHES = [
  'love to travel', 'love travelling', 'love traveling', 'love food', 'love music', 'love to laugh',
  'good vibes', 'netflix', 'work hard play hard', 'adventurous', 'foodie', 'gym', 'just ask', 'chill',
];

export interface LineCheck { score: 0 | 1 | 2 | 3; label: 'Add more' | 'Good start' | 'Great'; tips: string[] }

/**
 * A quick, friendly read on one line: long enough, specific (a number, a name, a "once"/"first" moment) and not a
 * cliché. Short and punchy is better, so anything over 120 characters gets a nudge.
 */
export function checkLine(raw: string): LineCheck {
  const text = raw.trim().replace(/\s+/g, ' ');
  const tips: string[] = [];
  if (text.length < 12) return { score: 0, label: 'Add more', tips: ['Write a little more: a real moment works best.'] };

  let score = 1;
  const lower = text.toLowerCase();
  const words = text.split(' ');
  const specific = /\d/.test(text)
    || /\b(once|first|last|only|ever|never|every)\b/i.test(text)
    || words.slice(1).some((w) => /^[A-Z][a-z]/.test(w) && w !== 'I' && !/^I'/.test(w));
  // The cliché note comes first: it's the more useful fix when both apply.
  const cliche = CLICHES.find((c) => lower.includes(c));
  if (!cliche) score += 1;
  else tips.push(`"${cliche}" is in a lot of profiles. Say what actually happened.`);

  if (specific) score += 1;
  else tips.push('Add a detail: a number, a place or a moment.');

  if (text.length > 120) {
    score -= 1;
    tips.push('Keep it under 120 characters. Short lines get more replies.');
  }
  const s = Math.max(1, Math.min(3, score)) as 1 | 2 | 3;
  return { score: s, label: s === 3 ? 'Great' : s === 2 ? 'Good start' : 'Add more', tips };
}

/** The finished prompt, with the lie hidden in a random spot. */
export function formatPrompt(truths: readonly string[], lie: string, rng: Rng = Math.random): string {
  const clean = (t: string) => t.trim().replace(/\s+/g, ' ');
  const lines = shuffle([...truths.map(clean), clean(lie)].filter(Boolean), rng);
  return ['Two truths and a lie:', ...lines.map((l, i) => `${i + 1}. ${l}`), 'Guess the lie in your first message.'].join('\n');
}

import type { Pair } from '../thisOrThat';

/** Newer pairs (ids continue e15, t15, p15 ...). Same rules as the base pairs: one axis each, plus side first. */
export const MORE_PAIRS: Pair[] = [
  // ---- energy: out & about (+) vs cozy (-) ----
  { id: 'e15', axis: 'energy', prompt: 'Match day', plus: { label: 'At the stadium', emoji: '⚽' }, minus: { label: 'On the sofa', emoji: '📺' } },
  { id: 'e16', axis: 'energy', prompt: 'This December', plus: { label: 'Detty December events', emoji: '🎆' }, minus: { label: 'Quiet December at home', emoji: '🏡' } },
  { id: 'e17', axis: 'energy', prompt: 'After work', plus: { label: 'Street kebab walk', emoji: '🍢' }, minus: { label: 'Cooking at home', emoji: '🍳' } },
  { id: 'e18', axis: 'energy', prompt: 'Food shopping', plus: { label: 'Lively open market', emoji: '🍅' }, minus: { label: 'Delivery to the door', emoji: '🛵' } },
  { id: 'e19', axis: 'energy', prompt: 'Rainy evening', plus: { label: 'Walk in the rain', emoji: '☔' }, minus: { label: 'Tea and a blanket', emoji: '🍵' } },
  { id: 'e20', axis: 'energy', prompt: 'Try something new', plus: { label: 'Dance class', emoji: '🕺' }, minus: { label: 'Pottery class', emoji: '🏺' } },
  { id: 'e21', axis: 'energy', prompt: 'Short trip', plus: { label: 'Camping trip', emoji: '⛺' }, minus: { label: 'Cozy cabin', emoji: '🔥' } },
  { id: 'e22', axis: 'energy', prompt: 'Hot afternoon', plus: { label: 'Splash in the pool', emoji: '🏊' }, minus: { label: 'Nap in the shade', emoji: '🌴' } },
  { id: 'e23', axis: 'energy', prompt: "Friend's invite", plus: { label: "Yes, let's go out!", emoji: '🙌' }, minus: { label: "I'd rather stay home", emoji: '🛌' } },
  { id: 'e24', axis: 'energy', prompt: 'Workout', plus: { label: 'Group fitness class', emoji: '💪' }, minus: { label: 'Stretching at home', emoji: '🏠' } },

  // ---- talk: deep (+) vs playful (-) ----
  { id: 't15', axis: 'talk', prompt: 'Family chat', plus: { label: 'A wise proverb', emoji: '📜' }, minus: { label: 'A funny story', emoji: '😁' } },
  { id: 't16', axis: 'talk', prompt: 'A hard day', plus: { label: 'Talk about it', emoji: '💬' }, minus: { label: 'Make me laugh', emoji: '😃' } },
  { id: 't17', axis: 'talk', prompt: 'Their name', plus: { label: 'Ask what it means', emoji: '📛' }, minus: { label: 'Give them a nickname', emoji: '😝' } },
  { id: 't18', axis: 'talk', prompt: 'Your bio', plus: { label: 'Warm and sincere', emoji: '💖' }, minus: { label: 'Witty and playful', emoji: '🙃' } },
  { id: 't19', axis: 'talk', prompt: 'After the movie', plus: { label: 'Discuss the lesson', emoji: '🎥' }, minus: { label: 'Quote the funny lines', emoji: '🤹' } },
  { id: 't20', axis: 'talk', prompt: 'Stuck in traffic', plus: { label: 'Real talk about life', emoji: '🌍' }, minus: { label: 'Banter and jokes', emoji: '🎊' } },
  { id: 't21', axis: 'talk', prompt: 'A great view', plus: { label: 'Say what you feel', emoji: '💞' }, minus: { label: 'Make a joke about it', emoji: '😛' } },
  { id: 't22', axis: 'talk', prompt: 'Friend group', plus: { label: 'The one for advice', emoji: '🦉' }, minus: { label: 'The one for laughs', emoji: '🃏' } },
  { id: 't23', axis: 'talk', prompt: 'Our song', plus: { label: 'Lyrics with meaning', emoji: '🎼' }, minus: { label: 'A catchy sing-along', emoji: '🎶' } },
  { id: 't24', axis: 'talk', prompt: 'A short speech', plus: { label: 'Speak from the heart', emoji: '💗' }, minus: { label: 'Get everyone smiling', emoji: '😊' } },

  // ---- pace: planner (+) vs go with the flow (-) ----
  { id: 'p15', axis: 'pace', prompt: 'Party outfit', plus: { label: 'Planned weeks ahead', emoji: '👗' }, minus: { label: 'Pick it at the mirror', emoji: '😎' } },
  { id: 'p16', axis: 'pace', prompt: 'Visiting friends', plus: { label: 'Arrange a time first', emoji: '📆' }, minus: { label: 'Just drop in', emoji: '👋' } },
  { id: 'p17', axis: 'pace', prompt: 'Finding the place', plus: { label: 'Share a location pin', emoji: '📍' }, minus: { label: 'Ask people on the way', emoji: '🙋' } },
  { id: 'p18', axis: 'pace', prompt: 'New Year', plus: { label: 'Goals written down', emoji: '📔' }, minus: { label: 'Just see what happens', emoji: '🍃' } },
  { id: 'p19', axis: 'pace', prompt: 'A trip home', plus: { label: 'Book it all early', emoji: '🛫' }, minus: { label: 'Decide when I land', emoji: '🛬' } },
  { id: 'p20', axis: 'pace', prompt: 'Group trip', plus: { label: 'Plan in the group chat', emoji: '📲' }, minus: { label: 'Figure it out there', emoji: '🤷' } },
  { id: 'p21', axis: 'pace', prompt: 'Gift shopping', plus: { label: 'Bought last month', emoji: '🎀' }, minus: { label: 'Grabbed on the day', emoji: '🏪' } },
  { id: 'p22', axis: 'pace', prompt: 'A busy day', plus: { label: 'Write a to-do list', emoji: '📓' }, minus: { label: 'Do what feels right', emoji: '🦋' } },
  { id: 'p23', axis: 'pace', prompt: 'Party music', plus: { label: 'Playlist made ahead', emoji: '🎵' }, minus: { label: 'Whatever comes on', emoji: '📻' } },
  { id: 'p24', axis: 'pace', prompt: 'Daily meals', plus: { label: 'Set meal times', emoji: '🕛' }, minus: { label: 'Eat when hungry', emoji: '😋' } },
];

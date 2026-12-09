import type { LoveLanguage } from '../loveLanguages';

/** Newer statements per language; they are appended after the original 8, so the ids (words9, time9 ...) follow on. */
export const MORE_TEXTS: Record<LoveLanguage, string[]> = {
  words: [
    'A voice note on their way to work saying you make their day.',
    'They text "I knew you would shine" after your exam.',
    'A "thinking of you" message in the middle of your workday.',
    'They say how happy they are when you share good news.',
    'A goodnight text saying you did great today.',
    'They say thank you for the little things you do.',
    'They tell you how lucky they feel to have met you.',
    'They have a sweet nickname for you that nobody else uses.',
  ],
  time: [
    'They chat with you on the phone through your whole commute.',
    'They remember your mum\'s name and always ask after her.',
    'An evening of ludo or cards, laughing the whole time.',
    'Cooking a meal together, tasting and chatting as you go.',
    'A dinner where you are still talking when the place closes.',
    'They just sit with you on a rough day and listen.',
    'They ask about your dreams and give you their full attention.',
    'Watching the sun go down at the beach, just the two of you.',
  ],
  acts: [
    'They help carry your shopping home from the market.',
    'They take over a task at work when you are overloaded.',
    'They walk you to the trotro stop and wait until it comes.',
    'They wash the dishes after dinner so you can rest.',
    'They set up your new phone and move your photos over.',
    'They help you with the paperwork you have been avoiding.',
    'They do exactly what they said they would, every time.',
    'They come early to help set up for your family event.',
  ],
  gifts: [
    'A plate from the family party, saved just for you.',
    'They surprise you with a bag of warm kelewele.',
    'A little bracelet they chose because it looked like you.',
    'A keyring with your initials on it.',
    'A small plant for your window, chosen by them.',
    'A surprise parcel full of small things they picked for you.',
    'A funny little drawing of the two of you, made by them.',
    'They give you a good-luck gift for your first day at work.',
  ],
  touch: [
    'A happy dance together at a wedding, ending in a big hug.',
    'Resting your head on their shoulder on a long bus ride.',
    'A big hug and a high five when you finish something hard.',
    'They open their arms and ask if you need a hug.',
    'They warm your cold hands between theirs.',
    'An arm around your shoulders in a loud, crowded place.',
    'A playful elbow bump when you both laugh at the same joke.',
    'A promise sealed by linking little fingers together.',
  ],
};

/** Newer "ask a match" questions. */
export const MORE_ASKS: string[] = [
  'What do you do when you want to show someone you care?',
  'What would make you feel special on your birthday, big or small?',
  'Who makes you feel really looked after, and how do they do it?',
  'How do you like to celebrate when something good happens to you?',
  'What is a small thing a friend once did that you still remember?',
  'What helps you most on a stressful day: space, company or help?',
  'What does a really good day with someone you like look like?',
  'How do you know when someone really cares about you?',
];

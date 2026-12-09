import { ScenarioPack } from '../types';

// PACK 12: GLOBAL AND DIASPORA (long distance, time zones, visiting home, language swaps, video calls, moving abroad)
export const pack12: ScenarioPack = {
  packId: 12,
  scenarios: [
    {
      id: 1201,
      personality: 'London Returner',
      situation: "Profile: 'Born in Kumasi, living in London. Home every December.'",
      options: [
        "London is so cold and rainy. Why would you live there?",
        "Akwaaba home, in advance! What is the first meal you eat when you land?",
        "That is nice.",
        "I have never been to London, and I think I would not like it. It is too crowded."
      ],
      correctIndex: 1,
      quality: 'optimal',
      tier: 1,
      feedback: {
        correct: "You pick up their home tradition and ask a warm, easy question about it.",
        incorrect: "Do not criticize where they live, stay flat, or make it about you. Ask about their story."
      }
    },
    {
      id: 1202,
      personality: 'First Snow Survivor',
      situation: "Story: they clear snow outside in Toronto. Caption: 'First snow. I am not okay.'",
      options: [
        "Snow is beautiful! You should be grateful.",
        "Cold.",
        "I have never seen snow. Can you send me a video? And photos? And tell me how it feels?",
        "Clearing snow on day one is a brave start. I hope a hot meal is waiting for you."
      ],
      correctIndex: 3,
      quality: 'optimal',
      tier: 1,
      feedback: {
        correct: "A kind, funny nod to their struggle, with a warm wish. No question needed.",
        incorrect: "Do not lecture, stay flat, or ask for a lot. Sympathize with their first snow day."
      }
    },
    {
      id: 1203,
      personality: 'Nyama Choma Fan',
      situation: "Profile: 'Nairobi. Weekends are for nyama choma and long walks.'",
      options: [
        "Nyama choma and long walks? Which spot is your favorite?",
        "Kenya looks so beautiful! I'd love to visit, take me with you one day!",
        "Do you like meat? Do you eat it often? What kinds do you like?",
        "Nairobi is the capital of Kenya, a big city with a long history and many people."
      ],
      correctIndex: 0,
      quality: 'optimal',
      tier: 1,
      feedback: {
        correct: "You show you understood their weekend and ask a simple, specific question.",
        incorrect: "Avoid a pushy wish, a generic question or a fact sheet. Ask about their favorite spot."
      }
    },
    {
      id: 1204,
      personality: 'German Learner',
      situation: "Profile: 'Berlin. Learning German, failing beautifully.'",
      options: [
        "Do you like Berlin?",
        "I speak three languages, so German would be easy for me.",
        "Failing beautifully is how we learn. Teach me a German word and I'll trade you one.",
        "Learning German is hard. Maybe you should just speak English there."
      ],
      correctIndex: 2,
      quality: 'optimal',
      tier: 1,
      feedback: {
        correct: "You cheer their effort and suggest a fun word swap. That is easy to answer.",
        incorrect: "A flat question, a brag or discouragement will not help. Encourage them and keep it playful."
      }
    },
    {
      id: 1205,
      personality: 'Time Zone Mix-up',
      situation: "From Atlanta they text: 'Oops, it is 2am for you! Did I wake you?'",
      options: [
        "Yes! You woke me up. Please be careful next time.",
        "No, I'm always awake at night waiting for your messages.",
        "I don't mind at all! Wake me any hour, every night, I'm always here for you!",
        "You did, but no stress! Let's find a time that works for both of us."
      ],
      correctIndex: 3,
      quality: 'optimal',
      tier: 2,
      feedback: {
        correct: "Honest and warm: you admit it, keep it light, and suggest a fair plan for both time zones.",
        incorrect: "Do not scold, pretend, or promise to be available at any hour. Be honest and propose a time."
      }
    },
    {
      id: 1206,
      personality: 'Visiting Home',
      situation: "From Toronto they write: 'I'll be home in Kumasi from 20 December. Let's meet?'",
      options: [
        "I'd like that! Jet lag first, so would a short lunch on the 23rd work for you?",
        "Great! I'll pick you up from the airport!",
        "We'll see. It depends.",
        "Sure! Tell me your whole schedule: flight, hotel, family plans, so I can plan around you."
      ],
      correctIndex: 0,
      quality: 'optimal',
      tier: 2,
      feedback: {
        correct: "Kind and specific: you allow for jet lag, suggest a date, and make it easy to say yes.",
        incorrect: "Do not rush to the airport, stay vague, or ask for their whole schedule. Suggest one simple day."
      }
    },
    {
      id: 1207,
      personality: 'Word Swapper',
      situation: "They write: 'Teach me one word in your language and I will teach you mine.'",
      options: [
        "My language is too hard. Let's just speak English.",
        "Deal! Mine is 'medaase'. It means thank you, and I use it all day. Your turn!",
        "Deal! But you teach me ten words first, then I'll think about it.",
        "Why would you want to learn that? It is not useful abroad."
      ],
      correctIndex: 1,
      quality: 'optimal',
      tier: 2,
      feedback: {
        correct: "You say yes, share a real, simple word with its meaning, and hand the turn back.",
        incorrect: "Do not dismiss your language, bargain, or doubt their interest. Share one word and enjoy the swap."
      }
    },
    {
      id: 1208,
      personality: 'Shy on Camera',
      situation: "You suggest a video call. They reply: 'I'm shy on video. Can we do voice first?'",
      options: [
        "Why shy? Just turn the camera on, I don't bite. Everyone does video calls these days.",
        "Sure! Let's call every night for two hours, voice is better than texting anyway!",
        "Of course! Voice first is perfect. 8pm your time? Camera only if you want.",
        "Fine, whatever you want. I'll wait until you feel ready, I guess. No hurry at all."
      ],
      correctIndex: 2,
      quality: 'optimal',
      tier: 3,
      feedback: {
        correct: "Kind and clear: you accept their pace, offer a concrete time, and leave the camera to them.",
        incorrect: "Do not pressure, plan too much, or answer coldly. Accept their pace and offer one simple plan."
      }
    },
    {
      id: 1209,
      personality: 'Moving Abroad',
      situation: "They write: 'Big news! My company is moving me to Berlin in March.'",
      options: [
        "Berlin? That is too far. I don't do long distance.",
        "Congrats! Please don't forget me when you're there, and call me every day, okay?",
        "Congratulations! That is great news for your career and your future, you must be proud.",
        "Congrats! I'd like to keep getting to know you, wherever you are. How are you feeling?"
      ],
      correctIndex: 3,
      quality: 'optimal',
      tier: 3,
      feedback: {
        correct: "Happy and honest: you celebrate, show you are still interested, and ask how they feel.",
        incorrect: "Do not shut the door, cling, or sound formal. Celebrate with them and ask how they feel."
      }
    },
    {
      id: 1210,
      personality: 'Work Trip Visitor',
      situation: "They live in Lagos. They write: 'I'll be in Accra for work next week, three days.'",
      options: [
        "How nice! If work allows, I'd love a quick lunch. No pressure at all.",
        "Great! I'll take three days off work and show you everything, the whole city.",
        "Which hotel are you staying at? I'll come by.",
        "Welcome! Let me know when you're free and we'll see."
      ],
      correctIndex: 0,
      quality: 'optimal',
      tier: 3,
      feedback: {
        correct: "Warm and specific, with no pressure: one small plan that leaves room for their schedule.",
        incorrect: "Do not over-plan, ask where they sleep, or stay vague. Offer one small plan and keep it light."
      }
    }
  ]
};

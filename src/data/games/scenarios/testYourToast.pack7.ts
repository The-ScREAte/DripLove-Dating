import { ScenarioPack } from '../types';

// PACK 7: REAL CHAT MOMENTS (one-word replies, late replies, voice notes, flopped jokes, long gaps, good news)
export const pack7: ScenarioPack = {
  packId: 7,
  scenarios: [
    {
      id: 701,
      personality: 'Short Texter',
      situation: "You asked about their day. They answered with one word: 'Fine.'",
      options: [
        "Just 'fine'? Why are your replies always so short?",
        "Alright. We can talk whenever you feel like it, I guess.",
        "Fine works! Quiet fine or busy fine?",
        "Mine was awful. Woke up late, missed my bus, my boss shouted, and my phone died. You?"
      ],
      correctIndex: 2,
      quality: 'optimal',
      tier: 2,
      feedback: {
        correct: "A light either/or makes it easy for a short replier to say more. No pressure, no essay.",
        incorrect: "Do not push, sulk or pour out your whole day. Keep it light and easy to answer."
      }
    },
    {
      id: 702,
      personality: 'Late Replier',
      situation: "They answer two days late: 'Sorry, only seeing this now!'",
      options: [
        "Two whole days? I nearly thought you were ignoring me. Please tell me if something is wrong.",
        "No wahala, life gets busy. Glad you are here! What was the best part of your week?",
        "It's fine.",
        "No worries! Can we do a call tonight instead? Texting is too slow."
      ],
      correctIndex: 1,
      quality: 'optimal',
      tier: 2,
      feedback: {
        correct: "No guilt, a warm welcome back, and an easy question to restart the chat.",
        incorrect: "Skip the guilt and the big jumps. A late reply is usually just a busy day."
      }
    },
    {
      id: 703,
      personality: 'Voice Note Fan',
      situation: "They send a 2 minute voice note. You are on a noisy bus and cannot listen.",
      options: [
        "Voice notes are too long. Can you just type it?",
        "Haha so true, I agree with everything you said!",
        "Sorry!! I'm terrible at this, you must hate me now. I'll listen later, I promise!",
        "Got your voice note! This bus is too loud, so I will listen tonight and reply properly."
      ],
      correctIndex: 3,
      quality: 'optimal',
      tier: 2,
      feedback: {
        correct: "Honest and warm: you say why you cannot listen now, and when you will reply.",
        incorrect: "Do not fake a reaction, demand text, or over-apologize. Be honest and give a time."
      }
    },
    {
      id: 704,
      personality: 'Pun Maker',
      situation: "They send a pun, then add: 'Okay, that joke flopped, right?'",
      options: [
        "Bold try! 4 out of 10 for the joke, 10 out of 10 for confidence. Go again.",
        "Honestly, yes. It was not funny.",
        "HAHAHA best joke ever!!! I'm crying 😂",
        "I did not get it at all. Can you explain it step by step? Maybe I'm missing something."
      ],
      correctIndex: 0,
      quality: 'optimal',
      tier: 2,
      feedback: {
        correct: "Playful and kind: you tease a little, praise the effort, and invite another try.",
        incorrect: "Blunt honesty stings, fake praise feels false, and explaining kills a joke. Stay playful."
      }
    },
    {
      id: 705,
      personality: 'Question Returner',
      situation: "You asked where they like to eat out. They reply: 'Where do you like to eat?'",
      options: [
        "You did not answer my question. I asked first, so please go ahead and answer.",
        "Fair, I asked first! Mine is a tiny noodle spot near my office. Yours?",
        "Anywhere is fine, I'm easy. Whatever you like, I honestly don't mind at all!",
        "I like everything: Italian, Lebanese, Chinese, Indian, my own cooking. And you?"
      ],
      correctIndex: 1,
      quality: 'optimal',
      tier: 2,
      feedback: {
        correct: "Answer first with one real detail, then pass the question back. It feels fair and fun.",
        incorrect: "Do not call them out or stay vague. One specific detail gives them something to react to."
      }
    },
    {
      id: 706,
      personality: 'Overbooked Planner',
      situation: "They text: 'Work is crazy this week, sorry if I am slow to reply.'",
      options: [
        "Okay, but please don't disappear on me. I hate it when people just vanish.",
        "Everyone is busy, you know. It is all about priorities and making time for people.",
        "No pressure at all. Go crush your week, and I'll be around.",
        "Same! My boss gave me three reports today and I haven't slept. Let me tell you everything..."
      ],
      correctIndex: 2,
      quality: 'optimal',
      tier: 2,
      feedback: {
        correct: "Warm and low pressure: you remove the stress about replying and wish them well.",
        incorrect: "Do not cling, lecture, or turn it into your own story. Give them space with a kind word."
      }
    },
    {
      id: 707,
      personality: 'Good News Sharer',
      situation: "They write: 'I passed my driving test on the first try!'",
      options: [
        "First try?! Big congratulations! I want the full story. Were you calm or shaking?",
        "Wow, nice. Well done.",
        "I failed mine twice, so I'm a bit jealous. My instructor was awful, I could write a book!",
        "Great! Now you can drive me around on our first date."
      ],
      correctIndex: 0,
      quality: 'optimal',
      tier: 2,
      feedback: {
        correct: "Share their joy first, then invite the story with an easy either/or. The spotlight stays on them.",
        incorrect: "Celebrate before you add your own story or plans. Keep the moment about their win."
      }
    },
    {
      id: 708,
      personality: 'Back After Silence',
      situation: "After 5 quiet days they write: 'Hey you :)' You last talked about music.",
      options: [
        "Hey! How have you been? What have you been up to? How is work? How is the family?",
        "Five days, and now just 'hey you'? Where have you been?",
        "Hey!! I missed you! Can we talk on the phone tonight? I have so much to tell you!",
        "Hey you! Good to see your name pop up. I still want your top three songs."
      ],
      correctIndex: 3,
      quality: 'optimal',
      tier: 3,
      feedback: {
        correct: "Warm, no guilt, and it revives an old topic. That gives them an easy way back in.",
        incorrect: "Skip the guilt and the pile of questions. Welcome them back and pick up one easy thread."
      }
    },
    {
      id: 709,
      personality: 'Playful Dodger',
      situation: "You asked what they want from dating. They answer: 'A free jollof plate 😂'",
      options: [
        "That is not an answer. I asked a serious question.",
        "Ha, plate first, noted! And seriously, I'd love to know what you hope for here.",
        "Haha same, free food is the dream.",
        "Jollof it is! I'll get the plates. When are you free?"
      ],
      correctIndex: 1,
      quality: 'optimal',
      tier: 3,
      feedback: {
        correct: "You enjoy the joke, then ask again kindly. Honest and warm, with no pressure.",
        incorrect: "Do not scold, rush into a plan, or only joke back. Smile first, then ask again gently."
      }
    },
    {
      id: 710,
      personality: 'Direct Asker',
      situation: "Early in the chat they ask: 'So what are you looking for on here?'",
      options: [
        "A serious relationship, soon. I want to marry this year, so I don't want to waste time.",
        "Just vibes and good energy, nothing deep. What about you?",
        "Honestly, someone I can laugh with and talk to about real life. One chat at a time.",
        "Someone kind, funny, ambitious, family-minded, stable, who loves travel and cooking and..."
      ],
      correctIndex: 2,
      quality: 'optimal',
      tier: 3,
      feedback: {
        correct: "Honest and warm: you share what you want, without pressure or a long checklist.",
        incorrect: "Avoid rushing, staying vague or listing a checklist. Say what you want in one warm line."
      }
    }
  ]
};

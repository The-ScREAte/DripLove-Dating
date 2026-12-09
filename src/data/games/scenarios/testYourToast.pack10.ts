import { ScenarioPack } from '../types';

// PACK 10: DELICATE MOMENTS (kind declines, not ready, bad news, boundaries, silences, apologies, reconnecting, not a match)
export const pack10: ScenarioPack = {
  packId: 10,
  scenarios: [
    {
      id: 1001,
      personality: 'Hopeful Admirer',
      situation: "They ask you on a date. You enjoy chatting, but you only feel friendship.",
      options: [
        "Maybe someday! Let's see how things go.",
        "I'm just really busy these days, sorry.",
        "Thank you for asking, I enjoy our chats. I only feel friendship, and I want to be honest.",
        "I'm so, so sorry! You deserve so much better than me. I feel terrible, please don't hate me."
      ],
      correctIndex: 2,
      quality: 'optimal',
      tier: 3,
      feedback: {
        correct: "Kind and clear: you thank them, say the truth gently, and do not give false hope.",
        incorrect: "A maybe, an excuse or a flood of apologies leaves them guessing. Be gentle and honest."
      }
    },
    {
      id: 1002,
      personality: 'Not Ready Yet',
      situation: "You want something serious. They say: 'I'm not ready for anything serious.'",
      options: [
        "Thanks for being honest. I want something serious, so we may want different things.",
        "Okay, I can wait. I'll be here whenever you're ready, even if it takes a long time.",
        "So you're just playing with me?",
        "That's fine, I'm not looking for anything serious either! Totally casual for me too."
      ],
      correctIndex: 0,
      quality: 'optimal',
      tier: 3,
      feedback: {
        correct: "Honest, kind and clear: you thank them, say what you want, and avoid false promises.",
        incorrect: "Do not wait without a plan, accuse, or hide what you want. Say the truth kindly."
      }
    },
    {
      id: 1003,
      personality: 'Worried Grandchild',
      situation: "They write: 'My grandmother is in hospital. I am very worried tonight.'",
      options: [
        "Everything happens for a reason. Just stay positive!",
        "Oh no. Anyway, are we still meeting on Saturday?",
        "I'm sorry. Which hospital? What happened? How long has your grandmother been there?",
        "I'm so sorry. I'm thinking of you and your grandmother. Reply only when you feel like it."
      ],
      correctIndex: 3,
      quality: 'optimal',
      tier: 3,
      feedback: {
        correct: "Gentle and present: you show care for them and their family, and remove any pressure to reply.",
        incorrect: "Avoid cliches, your own plans or a list of questions. Offer warmth and time."
      }
    },
    {
      id: 1004,
      personality: 'Chat-First Person',
      situation: "You ask for their number. They reply: 'I'd rather keep chatting here for now.'",
      options: [
        "Why not? Is there a reason? What are you hiding from me? I only asked for a number.",
        "Of course, no pressure. I'm happy to chat here as long as you like.",
        "Everyone shares numbers by now. It is normal, you know. Do not be shy about it.",
        "Okay, no problem. But how will we plan a date without it? It makes things so difficult."
      ],
      correctIndex: 1,
      quality: 'optimal',
      tier: 3,
      feedback: {
        correct: "You accept their boundary with a smile and keep the chat warm. No pressure, no tricks.",
        incorrect: "Do not question, compare, or hint at consequences. A boundary is a full answer."
      }
    },
    {
      id: 1005,
      personality: 'Quiet Responder',
      situation: "You told a long story. They only said 'haha yeah', then the chat went quiet.",
      options: [
        "That story ran long, sorry! Fresh topic: what was the best meal you ate this month?",
        "Hello? Are you still there? Did you fall asleep?",
        "Never mind, it was a boring story anyway. I should not have sent such a long message.",
        "Fresh topic: what is your favorite movie?"
      ],
      correctIndex: 0,
      quality: 'optimal',
      tier: 3,
      feedback: {
        correct: "A light joke at your own story plus a specific, easy question restarts the chat.",
        incorrect: "Do not chase them, fish for comfort, or pick a generic topic. Make the new question specific."
      }
    },
    {
      id: 1006,
      personality: 'Caring Checker',
      situation: "You went quiet for three days. They write: 'Hey, is everything okay?'",
      options: [
        "I'm so sorry!! I'm the worst at texting, you deserve better, I always mess things up.",
        "Sorry for the silence, work ate my week. Thanks for checking in! How are you?",
        "I was busy. It's not a big deal.",
        "You also take long to reply sometimes, so we are even."
      ],
      correctIndex: 1,
      quality: 'optimal',
      tier: 3,
      feedback: {
        correct: "A short, honest sorry plus thanks, then you turn the focus back to them.",
        incorrect: "Do not spiral in guilt, brush it off, or hit back. A brief apology and a thank you is enough."
      }
    },
    {
      id: 1007,
      personality: 'Old Chat Friend',
      situation: "You went quiet 3 weeks ago. Your last chat was about their cousin's graduation.",
      options: [
        "Hey stranger! Long time no talk. What's up? How are you? How is everything?",
        "Hi. I know it has been weeks, but I had a lot going on: work, family, my car, my landlord...",
        "Hi! I know it's been weeks, but I'm free this weekend. Can we meet?",
        "Hi, sorry I went quiet! How did your cousin's graduation go?"
      ],
      correctIndex: 3,
      quality: 'optimal',
      tier: 3,
      feedback: {
        correct: "A short sorry and a question about something they shared make it easy and warm to reply.",
        incorrect: "A vague greeting, a list of excuses or a rushed plan will not restart the chat. Pick up their story."
      }
    },
    {
      id: 1008,
      personality: 'Honest Decliner',
      situation: "After a few days of chatting they write: 'I do not think we are a match.'",
      options: [
        "Thank you for being honest. I wish you well.",
        "Why not? What is wrong with me? Was it something I said or did?",
        "Fine, your loss. I'm sure you'll regret this one day.",
        "Okay, I see. Take care of yourself and have a good life."
      ],
      correctIndex: 0,
      quality: 'optimal',
      tier: 3,
      feedback: {
        correct: "Gracious and warm: you thank them for the honesty and end kindly in one line.",
        incorrect: "Do not argue, sting back, or shut the door coldly. A kind goodbye keeps your dignity."
      }
    },
    {
      id: 1009,
      personality: 'Fast Mover',
      situation: "Two days in, they write: 'Good morning my love!' You feel it is too fast.",
      options: [
        "Good morning my love! I already feel the same way about you.",
        "Please don't call me that. We don't even know each other.",
        "Good morning! That is sweet, but a bit fast for me. Let's get to know each other first.",
        "Haha okay."
      ],
      correctIndex: 2,
      quality: 'optimal',
      tier: 2,
      feedback: {
        correct: "Kind and clear: you take the sweetness, state your pace, and keep the door open.",
        incorrect: "Do not mirror feelings you do not have, snap, or dodge. Say your pace gently."
      }
    },
    {
      id: 1010,
      personality: 'Exam Week Student',
      situation: "They write: 'Exam week is killing me. I have not slept.'",
      options: [
        "You should sleep more. Lack of sleep ruins your memory.",
        "Exams are not that hard. Just relax!",
        "Same! I have a huge project and I haven't slept either. Mine is worse, honestly.",
        "Exhausting! No need to reply. When is your last paper, so I can check in?"
      ],
      correctIndex: 3,
      quality: 'optimal',
      tier: 2,
      feedback: {
        correct: "Kind and light: you show you care, remove the pressure to reply, and plan to check in.",
        incorrect: "Do not lecture, wave it away or compete. Offer support and let them rest."
      }
    }
  ]
};

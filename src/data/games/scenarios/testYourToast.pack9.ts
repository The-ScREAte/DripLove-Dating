import { ScenarioPack } from '../types';

// PACK 9: PLANS AND FIRST DATES (suggesting a meet-up, public places, day and time, running late, rescheduling, nerves)
export const pack9: ScenarioPack = {
  packId: 9,
  scenarios: [
    {
      id: 901,
      personality: 'Ready to Meet',
      situation: "After two weeks of chatting they say: 'We should meet sometime.'",
      options: [
        "Sometime sounds good! Let's keep chatting and see.",
        "I'd like that! Saturday at 3pm at a busy cafe works for me. Tell me which spot you prefer.",
        "Great! Come to my place on Saturday, I'll cook for you.",
        "Yes! Free Friday, Saturday or Sunday, any time. Cafe, park, cinema, restaurant, you choose!"
      ],
      correctIndex: 1,
      quality: 'optimal',
      tier: 2,
      feedback: {
        correct: "A clear day, time and public spot make it easy to say yes, and they still get a say.",
        incorrect: "Vague, rushed or too open plans stall the chat. Offer one clear public plan."
      }
    },
    {
      id: 902,
      personality: 'Place Picker',
      situation: "They ask: 'Where should we meet for our first date?'",
      options: [
        "How about my place? I live nearby and it is calm, so we can talk freely.",
        "Anywhere is fine for me, honestly. You choose, and I will follow.",
        "Somewhere really fancy! I want to take you to the best restaurant in town and impress you.",
        "A busy cafe in the afternoon? Is there one near you?"
      ],
      correctIndex: 3,
      quality: 'optimal',
      tier: 2,
      feedback: {
        correct: "A public, relaxed idea in one line, plus a question that lets them help choose.",
        incorrect: "A private place, a shrug or a big show can feel off. Suggest a simple public spot."
      }
    },
    {
      id: 903,
      personality: 'Friday Free',
      situation: "You ask when they are free. They answer: 'Friday after prayers works for me.'",
      options: [
        "Friday at 3pm at the cafe by the main junction? I can wait if you need more time.",
        "Friday it is! See you then.",
        "Friday is not good for me. How about Saturday night instead?",
        "Great! What time exactly? And where? Should I pick you up? How long will you need?"
      ],
      correctIndex: 0,
      quality: 'optimal',
      tier: 3,
      feedback: {
        correct: "A clear time and public spot, with room for their schedule. Specific and kind.",
        incorrect: "Vague plans, a different day or a pile of questions make it harder. Give one clear option."
      }
    },
    {
      id: 904,
      personality: 'Late Arrival',
      situation: "You are at the cafe. They text: 'Stuck in traffic, 15 minutes late. So sorry!'",
      options: [
        "Okay. I have been here for ten minutes already.",
        "Where exactly are you? Send me your live location so I can see.",
        "No stress! I'll grab us a table by the window. Want me to order you something?",
        "Don't worry, I will wait as long as it takes, even two hours. I really don't mind!"
      ],
      correctIndex: 2,
      quality: 'optimal',
      tier: 2,
      feedback: {
        correct: "Calm and kind: you remove the pressure, offer a small help, and keep the mood easy.",
        incorrect: "Do not sound cold, controlling or over-patient. A short, relaxed reply helps them arrive happy."
      }
    },
    {
      id: 905,
      personality: 'Last-Minute Cancel',
      situation: "An hour before your date they write: 'Family matter came up. Can we move it?'",
      options: [
        "An hour before? That is very disrespectful of my time.",
        "I hope everything is okay. Family comes first. We'll find a new day when things settle.",
        "No problem! How about tomorrow, same time? Or the day after?",
        "Ok, let me know."
      ],
      correctIndex: 1,
      quality: 'optimal',
      tier: 3,
      feedback: {
        correct: "Kind first, plan second: you care about their situation and leave the next step open.",
        incorrect: "Do not scold, rush a new plan, or reply with a cold line. Show care before you reschedule."
      }
    },
    {
      id: 906,
      personality: 'Smiling Date',
      situation: "Mid-date, they smile and say: 'I'm having such a good time.'",
      options: [
        "Yeah, it's okay. The food is good, at least, and the music is nice.",
        "Same! Let's plan the next ten dates right now, every weekend until December.",
        "Me too, you're easy to talk to! Dessert before we go?",
        "Thanks, you look great tonight. That color is perfect on you."
      ],
      correctIndex: 2,
      quality: 'optimal',
      tier: 2,
      feedback: {
        correct: "You match their warmth with a real reason, then suggest one small next step.",
        incorrect: "A flat answer, a huge plan or a looks compliment misses the moment. Be warm and keep it simple."
      }
    },
    {
      id: 907,
      personality: 'Open to Anything',
      situation: "You ask what they would like to do. They say: 'I'm open to anything, you choose!'",
      options: [
        "Two ideas: a beach walk with ice cream, or a street-food hunt. Which one?",
        "I asked you first, so it is your turn to decide.",
        "Let's do a full day: breakfast, beach, lunch, museum, sunset, dinner, and then a late movie!",
        "I'm easy too! We can figure it out when we meet."
      ],
      correctIndex: 0,
      quality: 'optimal',
      tier: 3,
      feedback: {
        correct: "Two light, public ideas give them an easy choice, so you share the effort.",
        incorrect: "Handing the choice back, planning too much or staying vague adds stress. Offer two simple options."
      }
    },
    {
      id: 908,
      personality: 'Plan Changer',
      situation: "They suggest: 'Let's skip the cafe and just meet at my friend's house.'",
      options: [
        "Sure, send me the address.",
        "Why would you suggest that? What kind of person do you think I am?",
        "Only if I can bring three friends as bodyguards.",
        "I'd feel better starting somewhere public. Coffee at the mall on Saturday would be lovely."
      ],
      correctIndex: 3,
      quality: 'optimal',
      tier: 3,
      feedback: {
        correct: "Kind and clear: you say what you prefer, without blame, and offer a simple alternative.",
        incorrect: "Do not accept it, accuse them, or joke it away. Say what you prefer and offer another plan."
      }
    },
    {
      id: 909,
      personality: 'Home Safe Texter',
      situation: "After the date they text: 'Home safe! I had a great time tonight.'",
      options: [
        "Cool, same.",
        "Glad you got home safe! I loved the story about the singing taxi driver. Next time, my pick!",
        "Thanks for tonight. You looked stunning in that outfit, honestly.",
        "I had a good time too. I think we should talk about where this is going soon."
      ],
      correctIndex: 1,
      quality: 'optimal',
      tier: 2,
      feedback: {
        correct: "Warm and specific: you recall one real moment and hint at a next date without pressure.",
        incorrect: "Flat replies, looks compliments or heavy talk about the future do not fit this moment."
      }
    },
    {
      id: 910,
      personality: 'Nervous Date',
      situation: "The night before your date they write: 'I'm a bit nervous about tomorrow.'",
      options: [
        "Nervous? Don't be silly, it's just coffee.",
        "Same, I barely slept. I changed my outfit nine times and nearly cancelled twice!",
        "Me too, a little! Let's take it small small: coffee, easy chat, no pressure.",
        "Don't worry, everyone says I'm the easiest person to talk to. You'll be fine!"
      ],
      correctIndex: 2,
      quality: 'optimal',
      tier: 3,
      feedback: {
        correct: "Honest and calming: you admit a little nerves too, then make the plan feel light and easy.",
        incorrect: "Do not dismiss their nerves, boast, or share your own panic. Be honest, then keep it light."
      }
    }
  ]
};

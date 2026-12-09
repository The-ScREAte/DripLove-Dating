import { ScenarioPack } from '../types';

// PACK 8: EVERYDAY GHANA AND AFRICA (food stalls, trotro, match day, music, fashion, festivals, family and market life)
export const pack8: ScenarioPack = {
  packId: 8,
  scenarios: [
    {
      id: 801,
      personality: 'Waakye Regular',
      situation: "Photo: waakye in a leaf with shito and egg. Caption: 'Found the best stall.'",
      options: [
        "Do you eat out a lot?",
        "Leaf, shito, egg: a proper waakye order. Chale, I'm hungry now. Where is this stall?",
        "Waakye is too heavy for me. I only eat oats in the morning.",
        "Waakye is a famous Ghanaian dish of rice and beans, usually eaten at breakfast."
      ],
      correctIndex: 1,
      quality: 'optimal',
      tier: 1,
      feedback: {
        correct: "You noticed their exact order and asked where the stall is in a friendly, easy way.",
        incorrect: "A generic question, a put-down or a lecture will not connect. React to the detail they showed."
      }
    },
    {
      id: 802,
      personality: 'Sunday Chef',
      situation: "Bio: 'Banku, grilled tilapia and pepper on Sundays. Do not disturb.'",
      options: [
        "Do you like fish? And meat? Do you eat other dishes on Sundays too, or only this?",
        "Do not disturb? Okay, I will not bother you then. Enjoy your fish, I guess.",
        "Banku and tilapia sounds delicious. Can I come over this Sunday and eat with you?",
        "Banku and tilapia, a sacred plan! Who makes the pepper at your house?"
      ],
      correctIndex: 3,
      quality: 'optimal',
      tier: 1,
      feedback: {
        correct: "You respect their Sunday ritual and ask a fun, specific question about it.",
        incorrect: "Avoid a flat question, a cold reply or inviting yourself over. Show interest in the ritual."
      }
    },
    {
      id: 803,
      personality: 'Highlife Dancer',
      situation: "Story: they dance to a live highlife band. Caption: 'My soul food.'",
      options: [
        "Highlife as soul food? Which old song always gets you on your feet?",
        "You dance so well! You look amazing in that story.",
        "I can't dance at all. I would only embarrass myself.",
        "Highlife began in Ghana and mixes local rhythms with guitars and horns."
      ],
      correctIndex: 0,
      quality: 'optimal',
      tier: 1,
      feedback: {
        correct: "You used their own words and asked about a favorite song. Easy and fun to answer.",
        incorrect: "Looks, talk about yourself or facts will not start a story. Ask about the music."
      }
    },
    {
      id: 804,
      personality: 'Kente Graduate',
      situation: "Photo: they wear a kente stole at graduation, holding a rolled certificate.",
      options: [
        "Congrats",
        "You look so good in this photo!",
        "Congratulations! That kente stole is beautiful, and you earned it. Tell me about the day!",
        "A kente stole is hand-woven cloth, and graduates wear it to show pride in their achievement."
      ],
      correctIndex: 2,
      quality: 'optimal',
      tier: 1,
      feedback: {
        correct: "You celebrated the achievement, praised the stole, and invited a story from the day.",
        incorrect: "Do not be flat, focus on looks, or explain what they already know. Celebrate their win."
      }
    },
    {
      id: 805,
      personality: 'Trotro Philosopher',
      situation: "Post: 'Trotro window seat is my thinking spot. Today's lesson: patience.'",
      options: [
        "Why not take a taxi or drive? It would save you so much time and stress.",
        "Trotro is too crowded for me. I could never do it every day.",
        "Window seat, traffic, deep thoughts: that is a podcast. I would subscribe.",
        "What is the traffic like in your area? Is it always this bad every single day?"
      ],
      correctIndex: 2,
      quality: 'optimal',
      tier: 2,
      feedback: {
        correct: "A playful compliment on their thinking spot, with an open door for them to share more.",
        incorrect: "Do not fix their commute or judge it. Enjoy their post and let them share the lesson."
      }
    },
    {
      id: 806,
      personality: 'Match Day Fan',
      situation: "Story: 'Black Stars play tonight. Do not text me before the final whistle.'",
      options: [
        "Understood! Phone down till the final whistle. Tell me the drama after!",
        "It's only a game, so I'll text anyway. You can reply at half time, no problem.",
        "Football is not really my thing. I never understand why people get so excited.",
        "Ok. Hope they win."
      ],
      correctIndex: 0,
      quality: 'optimal',
      tier: 2,
      feedback: {
        correct: "You respect their request, stay warm, and set up a chat for later.",
        incorrect: "Do not ignore their request or dismiss their passion. Give space and look forward to the story."
      }
    },
    {
      id: 807,
      personality: 'Street Art Fan',
      situation: "They post Chale Wote street art and say: 'Next year I will paint a wall.'",
      options: [
        "Painting is hard. Are you sure?",
        "Do it! A wall at the festival would be amazing. What would it say?",
        "I went three times and took hundreds of photos. Want to see them?",
        "You can do anything you set your mind to! Always believe in yourself!"
      ],
      correctIndex: 1,
      quality: 'optimal',
      tier: 2,
      feedback: {
        correct: "You back their dream with real excitement, then ask a question that lets them dream aloud.",
        incorrect: "Avoid doubt, a generic pep talk or making it about you. Cheer them on, then ask about their idea."
      }
    },
    {
      id: 808,
      personality: 'Wedding Guest',
      situation: "They say: 'My cousin's wedding is Saturday. I must dance in front of everyone!'",
      options: [
        "Dancing in public is embarrassing. I would stay in my seat.",
        "Can I come as your plus one? I would love to see you dance.",
        "Weddings are beautiful events that bring families and communities together every year.",
        "Everyone watches the couple! Pick one move and own it. Send me a report on Sunday."
      ],
      correctIndex: 3,
      quality: 'optimal',
      tier: 2,
      feedback: {
        correct: "Funny and supportive: you calm their nerves, give a simple tip, and plan a chat for after.",
        incorrect: "Do not share your own fears, invite yourself or give a generic speech. Cheer them on."
      }
    },
    {
      id: 809,
      personality: 'Choir Member',
      situation: "Post: 'Choir rehearsal tonight. I finally got a small solo for Sunday!'",
      options: [
        "A solo? Nice. I bet you will be great, and everyone will love it.",
        "Choirs are lovely, and singing is a wonderful way to serve and build community.",
        "A solo! Congratulations. Which song is it?",
        "I cannot sing at all, so I am amazed by people who can. I only sing in the shower."
      ],
      correctIndex: 2,
      quality: 'optimal',
      tier: 2,
      feedback: {
        correct: "You celebrate first, then ask one easy question about the song. Short and warm.",
        incorrect: "A vague wish, a speech or your own story will not help. Celebrate, then ask about the solo."
      }
    },
    {
      id: 810,
      personality: 'Market Day Regular',
      situation: "Post: 'Saturday market: I bargained a fair price and got a free tomato!'",
      options: [
        "Ei, a free tomato is the real prize. You must teach me your bargaining secret.",
        "Free tomato! You must have charmed the seller. You are so good-looking.",
        "I never bargain, I just pay what they ask. It is easier.",
        "Wow, that sounds great."
      ],
      correctIndex: 0,
      quality: 'optimal',
      tier: 2,
      feedback: {
        correct: "A playful nod to their small win, plus an invitation to share the secret.",
        incorrect: "A flat word, a looks-based compliment or your own habit will not land. Celebrate their win."
      }
    }
  ]
};

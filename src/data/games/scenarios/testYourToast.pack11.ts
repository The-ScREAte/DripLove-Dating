import { ScenarioPack } from '../types';

// PACK 11: BANTER AND CHARM (friendly teasing, light rivalry, specific compliments, inside jokes)
export const pack11: ScenarioPack = {
  packId: 11,
  scenarios: [
    {
      id: 1101,
      personality: 'Hearts Supporter',
      situation: "Bio: 'Hearts of Oak fan. Kotoko supporters may message, at their own risk.'",
      options: [
        "Football is not really my thing, honestly. Can we talk about something else instead?",
        "Nice. Who is your favorite player?",
        "Oh, Hearts is the best club ever! I'm a fan too!",
        "Risk accepted! Kotoko fan here. Want to predict the next derby score?"
      ],
      correctIndex: 3,
      quality: 'optimal',
      tier: 2,
      feedback: {
        correct: "You accept the challenge with a smile, stay friendly, and invite a playful prediction.",
        incorrect: "Do not wave off the banter or just copy their team. Play along and keep it friendly."
      }
    },
    {
      id: 1102,
      personality: 'Jollof Champion',
      situation: "They post their jollof pot: 'My jollof beats everyone's. No contest.'",
      options: [
        "I'm sure it is great! I love jollof.",
        "Big claim! Mine has never lost. Photo battle: you post yours, I post mine, friends vote.",
        "All jollof is the same rice and tomato. Nothing special.",
        "Let me try it! When can I come and taste it? Tonight?"
      ],
      correctIndex: 1,
      quality: 'optimal',
      tier: 3,
      feedback: {
        correct: "Playful and safe: you match their boast with your own and offer a fun contest, no pressure.",
        incorrect: "Do not stay flat, dismiss the pot or invite yourself over. Match their playful energy."
      }
    },
    {
      id: 1103,
      personality: 'Playlist Judge',
      situation: "They say: 'My playlist beats yours. Name your last song and I will judge.'",
      options: [
        "I do not tell people my songs. You will judge me.",
        "Mine is better. I have over 5000 songs, so there is really no contest at all.",
        "Brave! My last song was an old track my dad plays on Sundays. Yours?",
        "Whatever you like, I like it too!"
      ],
      correctIndex: 2,
      quality: 'optimal',
      tier: 2,
      feedback: {
        correct: "You play along, share one real detail, and hand the spotlight back to them.",
        incorrect: "Hiding, bragging or agreeing with everything ends the fun. Share one honest detail."
      }
    },
    {
      id: 1104,
      personality: 'Poet at Heart',
      situation: "They share a poem. One line: 'My tea went cold, waiting for the sunrise.'",
      options: [
        "The line about the tea going cold stayed with me. You notice small things so well.",
        "You are so talented! You must be a genius, honestly! I am amazed by everything you do!",
        "A poet and so good-looking too! You have everything, and I bet everyone tells you that.",
        "Poems are not really my thing, but it was okay."
      ],
      correctIndex: 0,
      quality: 'optimal',
      tier: 3,
      feedback: {
        correct: "A specific line plus a warm reason shows you read it closely. Specific praise lands best.",
        incorrect: "Big flattery, looks or lukewarm words feel empty. Name one thing you truly noticed."
      }
    },
    {
      id: 1105,
      personality: 'Snack Captain',
      situation: "You joked about always carrying snacks. They reply: 'Okay, Captain Snack.'",
      options: [
        "Please don't call me that. It is silly.",
        "Haha.",
        "I do carry snacks everywhere: work, the bus, the market, my sister's house, even school...",
        "Captain Snack accepts the title! What is your top snack, so I know what to pack?"
      ],
      correctIndex: 3,
      quality: 'optimal',
      tier: 2,
      feedback: {
        correct: "You accept the nickname and build on it. That is how an inside joke is born.",
        incorrect: "Do not reject the nickname, give a flat laugh, or explain it all. Play with it."
      }
    },
    {
      id: 1106,
      personality: 'Quick Teaser',
      situation: "They tease you: 'You reply so fast. Do you even have a life?'",
      options: [
        "Wow, that's really rude. I was only trying to be polite and friendly to you.",
        "I do! It comes with good signal. You replied fast too, detective.",
        "Fine, I will reply much slower from now on, just to keep you happy and calm.",
        "Haha, busted. I am very online, I admit it, and I do not even feel bad."
      ],
      correctIndex: 1,
      quality: 'optimal',
      tier: 3,
      feedback: {
        correct: "Confident and playful: you laugh with them, then tease back so the banter goes both ways.",
        incorrect: "Do not get hurt, sulk or just agree. Tease back lightly to keep the banter going."
      }
    },
    {
      id: 1107,
      personality: 'Kitchen Challenger',
      situation: "They tease: 'You say you can cook? I bet you burn water.'",
      options: [
        "I can cook better than you. Don't test me.",
        "Haha you're so rude.",
        "Burning water is my secret talent, but my stew is legendary. Want photo proof?",
        "Yes, I can cook. I started when I was ten years old, and I cook every single week."
      ],
      correctIndex: 2,
      quality: 'optimal',
      tier: 2,
      feedback: {
        correct: "You enjoy the tease, add a joke on yourself, and offer easy proof. Fun and confident.",
        incorrect: "Do not get defensive, sulk or explain at length. Answer the tease with a joke."
      }
    },
    {
      id: 1108,
      personality: 'Compliment Giver',
      situation: "They write: 'Honestly, you are the funniest person I have talked to on here.'",
      options: [
        "Careful, my ego needs a bigger room now! You make it easy.",
        "I know. Everybody says that about me, honestly. It happens all the time.",
        "Thank you. That is kind of you to say.",
        "Stop, you're just saying that. I'm not funny at all, I'm quite boring."
      ],
      correctIndex: 0,
      quality: 'optimal',
      tier: 3,
      feedback: {
        correct: "Warm and playful: you enjoy the compliment, joke about it, and pass credit back to them.",
        incorrect: "Do not brag, brush it off or give a flat thank-you. Accept it warmly and return it."
      }
    },
    {
      id: 1109,
      personality: 'Dare Maker',
      situation: "They dare you: 'Bet you cannot text me for a whole day without emojis.'",
      options: [
        "Emojis are silly anyway. Words are enough for me, and I never use them.",
        "Bet accepted! Winner picks a song, loser tells a joke.",
        "Obviously I can. That is easy, I do not even use that many.",
        "No way, I love emojis too much. I give up already, so you win this one easily!"
      ],
      correctIndex: 1,
      quality: 'optimal',
      tier: 2,
      feedback: {
        correct: "You accept the dare and add playful stakes. Simple, fun, and no pressure.",
        incorrect: "Do not dismiss it, answer flatly or give up at once. Accept the dare and make it fun."
      }
    },
    {
      id: 1110,
      personality: 'Line Detector',
      situation: "They write: 'Smooth talker. Are you like this with everyone?'",
      options: [
        "Yes, I talk like this to everyone.",
        "Only you! I have never felt like this about anyone before.",
        "What do you mean? I'm just being nice.",
        "No, I save my best lines for people who make me laugh. You are doing well so far."
      ],
      correctIndex: 3,
      quality: 'optimal',
      tier: 3,
      feedback: {
        correct: "Honest, warm and a little cheeky: you answer the question and still pay them a compliment.",
        incorrect: "Avoid a flat truth, an over-the-top claim or getting defensive. Be honest and playful."
      }
    }
  ]
};

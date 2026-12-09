import type { FlagScenario } from '../redFlagGreenFlag';

/** Newer scenarios (ids 101 and up). */
export const MORE_SCENARIOS: FlagScenario[] = [
  {
    id: 101,
    type: 'text',
    content: '"Please send me 50 cedis airtime now. It is an emergency. I will pay you back when we meet"',
    isRedFlag: true,
    explanation: "🚩 Money or airtime requests before you meet are a common scam sign. Do not send anything, and report the profile if you feel unsure.",
    tier: 1
  },
  {
    id: 102,
    type: 'behavior',
    content: 'Says "I love you" on day two, then explains a money problem that only you can fix',
    isRedFlag: true,
    explanation: "🚩 Big love words followed by a money story are a known scam pattern. Never send money to someone you have not met in person.",
    tier: 1
  },
  {
    id: 103,
    type: 'profile',
    content: 'Bio: "Rich, successful, and I spend big. Serious people only. Apply in my DMs"',
    isRedFlag: true,
    explanation: "🚩 Showing off money and asking people to 'apply' turns dating into a job interview. Look for someone who is curious about you.",
    tier: 1
  },
  {
    id: 104,
    type: 'text',
    content: '"Want waakye for lunch on Friday? I can come near your office so you do not travel far"',
    isRedFlag: false,
    explanation: "💚 A daytime lunch near your office is easy for you to reach. They think about your comfort and time, not only their own.",
    tier: 2
  },
  {
    id: 105,
    type: 'behavior',
    content: 'Greets your parents and older relatives first, without being reminded',
    isRedFlag: false,
    explanation: "💚 Greeting elders with respect shows care for you and your family, even when nobody tells them to.",
    tier: 2
  },
  {
    id: 106,
    type: 'profile',
    content: 'Bio: "Living in Toronto for work, family in Kumasi. Open to long distance with a weekly video date"',
    isRedFlag: false,
    explanation: "💚 They are clear about where they live and offer regular video calls. Long distance works best with honest plans like this.",
    tier: 2
  },
  {
    id: 107,
    type: 'text',
    content: '"My cousin is getting married next month. Come as my guest if you like. A no is fine, I promise"',
    isRedFlag: false,
    explanation: "💚 An invitation can feel fast, but they made it easy to say no. Pressure would be the problem, so answer honestly.",
    tier: 3
  },
  {
    id: 108,
    type: 'behavior',
    content: 'Cancels the date that morning because of a family funeral, apologizes, and offers two new days',
    isRedFlag: false,
    explanation: "💚 Last-minute canceling is a flag when there is no reason or plan. Here there is a real reason, an apology and new dates.",
    tier: 3
  },
  {
    id: 109,
    type: 'profile',
    content: 'Bio: "I work night shifts, so I reply late. Free for lunch on my days off"',
    isRedFlag: false,
    explanation: "💚 They explain why replies come late and offer real plans. A clear reason and effort matter more than the time of the message.",
    tier: 3
  },
  {
    id: 110,
    type: 'text',
    content: '"No pressure at all. Take your time to reply. I am happy to chat whenever you are free"',
    isRedFlag: false,
    explanation: "💚 They give you space and do not rush you. When you feel free to reply in your own time, trust can grow.",
    tier: 1
  },
  {
    id: 111,
    type: 'behavior',
    content: 'Gives up their seat to an older person on the trotro without making a show of it',
    isRedFlag: false,
    explanation: "💚 Kindness to strangers, with no audience, shows real character. It is a good sign for how they will treat you.",
    tier: 1
  },
  {
    id: 112,
    type: 'profile',
    content: 'Bio: "Choir on Sundays, kenkey on Fridays, Black Stars on match night. Looking for someone kind"',
    isRedFlag: false,
    explanation: "💚 Their bio is full of real, specific details about their life. It also gives you easy things to chat about, like food and football.",
    tier: 1
  },
  {
    id: 113,
    type: 'text',
    content: '"Click this link to verify yourself first. Then we can talk. I need to know you are real"',
    isRedFlag: true,
    explanation: "🚩 Unknown links can steal your details. Verify only inside the app, and never type passwords or codes into a link from a match.",
    tier: 2
  },
  {
    id: 114,
    type: 'behavior',
    content: 'Says "oops, I forgot my wallet" on every date, so you end up paying each time',
    isRedFlag: true,
    explanation: "🚩 Once can happen, but every time is a pattern. Kindly say you would like to take turns, and see how they react.",
    tier: 2
  },
  {
    id: 115,
    type: 'profile',
    content: 'Bio says they work on an oil rig overseas, but every video call "has a bad network"',
    isRedFlag: true,
    explanation: "🚩 Any job can be real, but repeated excuses to avoid video are a common scam sign. Ask for a short call, and pause if they refuse.",
    tier: 2
  },
  {
    id: 116,
    type: 'text',
    content: '"I need a good morning text by 6 and a good night call at 10 every day. That is how love works"',
    isRedFlag: true,
    explanation: "🚩 It sounds sweet, but caring messages should be a gift, not a daily duty. Tell them what rhythm works for you.",
    tier: 3
  },
  {
    id: 117,
    type: 'behavior',
    content: 'Pays for everything on every date and gets upset when you try to pay your share',
    isRedFlag: true,
    explanation: "🚩 Generosity is lovely, but being upset when you offer to pay can mean a wish for control. Offer to take turns and watch their reaction.",
    tier: 3
  },
  {
    id: 118,
    type: 'profile',
    content: 'Bio: "Gym 5 days a week. My partner will follow my schedule, my plan and my rules"',
    isRedFlag: true,
    explanation: "🚩 Fitness is a great hobby, but 'my partner will follow my rules' leaves no room for you. Look for someone who says 'we'.",
    tier: 3
  },
  {
    id: 119,
    type: 'text',
    content: '"Congratulations on your new job! You worked so hard. Let us celebrate with kelewele on Saturday"',
    isRedFlag: false,
    explanation: "💚 They are happy for your success and want to celebrate it. A partner who cheers for your wins does not compete with you.",
    tier: 1
  },
  {
    id: 120,
    type: 'behavior',
    content: 'Asks when you have Friday prayers or choir practice, so they can plan dates around them',
    isRedFlag: false,
    explanation: "💚 They respect what matters to you and plan around it. Asking before planning is a simple way to show care.",
    tier: 1
  },
  {
    id: 121,
    type: 'profile',
    content: 'Bio: "Learning to cook banku. My last try was a disaster. Send me your best tips?"',
    isRedFlag: false,
    explanation: "💚 They laugh at themselves and invite you to talk. Humor and a friendly question make it easy to say hello.",
    tier: 1
  },
  {
    id: 122,
    type: 'text',
    content: '"How is your mum? You said last week she was not feeling well. I hope she is better"',
    isRedFlag: false,
    explanation: "💚 They remember something personal and ask kindly about your family. Share only what you feel comfortable sharing.",
    tier: 2
  },
  {
    id: 123,
    type: 'behavior',
    content: 'Waits with you until your Bolt arrives and checks the car details with you before you get in',
    isRedFlag: false,
    explanation: "💚 Waiting and checking the car is a small safety habit that shows care. Good partners care about how you get home.",
    tier: 2
  },
  {
    id: 124,
    type: 'profile',
    content: 'Bio: "I work from home, so lunch walks are my favorite break. Want to join me?"',
    isRedFlag: false,
    explanation: "💚 A simple daytime idea that is easy to say yes or no to. Clear, relaxed invitations put no pressure on you.",
    tier: 2
  },
  {
    id: 125,
    type: 'text',
    content: '"We ended kindly last year. I learned a lot and wish them well" when you ask about their ex',
    isRedFlag: false,
    explanation: "💚 They answer briefly, kindly and without blame. Speaking about an ex with respect shows maturity.",
    tier: 3
  },
  {
    id: 126,
    type: 'behavior',
    content: 'In an argument says "I need a few hours to cool down, then let us talk" and comes back that evening',
    isRedFlag: false,
    explanation: "💚 A short break to calm down is healthy when they promise to return and do. That is different from going silent for days.",
    tier: 3
  },
  {
    id: 127,
    type: 'profile',
    content: 'Bio: "36 and never married. I built my life first. Now I want someone to share it with"',
    isRedFlag: false,
    explanation: "💚 Being single for a long time says nothing bad about a person. They are honest and clear about what they want now.",
    tier: 3
  },
  {
    id: 128,
    type: 'text',
    content: '"Send me a photo of your ID card and your bank details so I know you are serious"',
    isRedFlag: true,
    explanation: "🚩 Your ID and bank details are private, and a match does not need them. Do not share them, and block and report if they push.",
    tier: 1
  },
  {
    id: 129,
    type: 'behavior',
    content: 'Picks up your phone and reads your messages without asking',
    isRedFlag: true,
    explanation: "🚩 Your messages are private, and reading them without asking breaks trust. Tell them clearly that this is not okay.",
    tier: 1
  },
  {
    id: 130,
    type: 'profile',
    content: 'Bio: "Looking for someone who never argues, never asks questions, and always says yes"',
    isRedFlag: true,
    explanation: "🚩 This leaves no space for your voice. In a healthy couple, both people can ask questions and disagree kindly.",
    tier: 1
  },
  {
    id: 131,
    type: 'text',
    content: '"I do not like that outfit. Change before we go out. I know what looks good on you"',
    isRedFlag: true,
    explanation: "🚩 You choose what you wear, and giving orders about your clothes is control, even when it sounds like advice. Say the choice is yours.",
    tier: 2
  },
  {
    id: 132,
    type: 'behavior',
    content: 'After a small disagreement, goes silent for days instead of talking it through',
    isRedFlag: true,
    explanation: "🚩 Silence used as a punishment leaves you guessing. Healthy partners can pause, but then they come back and talk.",
    tier: 2
  },
  {
    id: 133,
    type: 'profile',
    content: 'A reverse image search shows their photos belong to a person with a different name',
    isRedFlag: true,
    explanation: "🚩 Borrowed photos are a common sign of a fake profile. Report it, and do not share personal details or money.",
    tier: 2
  },
  {
    id: 134,
    type: 'text',
    content: '"Do not tell your friends about us yet. Let us keep it just between us"',
    isRedFlag: true,
    explanation: "🚩 It sounds romantic, but secrecy cuts you off from people who can look out for you. Keep your friends in the loop.",
    tier: 3
  },
  {
    id: 135,
    type: 'behavior',
    content: 'Asks you to keep your live location on all day "just so I know you are safe"',
    isRedFlag: true,
    explanation: "🚩 It sounds caring, but constant tracking is control. You decide when and with whom to share your location.",
    tier: 3
  },
  {
    id: 136,
    type: 'profile',
    content: 'Bio: "I do not do verification. If you trust me, you do not need any proof"',
    isRedFlag: true,
    explanation: "🚩 It sounds confident, but a caring person understands why you want to feel safe. Do not skip checks like a video call.",
    tier: 3
  },
  {
    id: 137,
    type: 'text',
    content: '"Going to have dinner with my family now. I will message you later and tell you about my day"',
    isRedFlag: false,
    explanation: "💚 Leaving a chat can feel cold, but they said where they are going and promised to come back. That is clear and kind.",
    tier: 2
  },
  {
    id: 138,
    type: 'behavior',
    content: 'Sends a short, warm voice note to say good morning and wish you luck for your meeting',
    isRedFlag: false,
    explanation: "💚 A voice note adds warmth that text cannot. It is a small caring gesture that does not ask for anything back.",
    tier: 2
  },
  {
    id: 139,
    type: 'profile',
    content: 'Profile links to an Instagram with recent, real posts and friends who tag them',
    isRedFlag: false,
    explanation: "💚 A real, active page with friends in it is easy to check and hard to fake. It supports what the profile says.",
    tier: 2
  },
  {
    id: 140,
    type: 'text',
    content: '"Family comes first for me, and I help my parents every weekend. I will make time for us too"',
    isRedFlag: false,
    explanation: "💚 It can sound like you come second, but they are honest about their values and promise time for you. Ask what that looks like.",
    tier: 3
  },
  {
    id: 141,
    type: 'behavior',
    content: 'Takes a call from their mum during the date, apologizes, and is fully back with you after two minutes',
    isRedFlag: false,
    explanation: "💚 A short family call is not the same as being glued to a phone. They said sorry and gave you their attention again.",
    tier: 3
  },
  {
    id: 142,
    type: 'profile',
    content: 'Bio: "I need one quiet evening a week to recharge. I will ask about yours too"',
    isRedFlag: false,
    explanation: "💚 Needing time alone is normal, and offering the same to you is fair. Knowing your own needs helps a relationship stay calm.",
    tier: 3
  },
  {
    id: 143,
    type: 'text',
    content: '"Hi [NAME], I love that you enjoy [HOBBY]! Tell me more!"',
    isRedFlag: true,
    explanation: "🚩 The blanks show this message was copied and sent to many people. Choose someone who writes just to you.",
    tier: 1
  },
  {
    id: 144,
    type: 'behavior',
    content: 'Waits for your lunch break to call, because they know your mornings are full of work',
    isRedFlag: false,
    explanation: "💚 They respect your work hours and your time. A partner who respects your work respects your goals.",
    tier: 1
  },
  {
    id: 145,
    type: 'profile',
    content: 'Bio: "New in town for work and still learning the best food spots. Show me your favorite!"',
    isRedFlag: false,
    explanation: "💚 It is clear, friendly and easy to answer. Reply with your favorite spot and suggest a daytime meet-up.",
    tier: 1
  },
  {
    id: 146,
    type: 'text',
    content: '"My ex had a family that always sent us food. Why does your family never do that?"',
    isRedFlag: true,
    explanation: "🚩 Comparing you and your family to an ex makes you feel judged. Every family is different, and a kind partner knows this.",
    tier: 2
  },
  {
    id: 147,
    type: 'behavior',
    content: 'Laughs when you share your dream of opening a business and says "be serious"',
    isRedFlag: true,
    explanation: "🚩 Honest advice is fine, but laughing at your dream makes you feel small. Look for someone who cheers you on.",
    tier: 2
  },
  {
    id: 148,
    type: 'profile',
    content: 'Bio: "Family comes first. My partner must ask my family before any big decision"',
    isRedFlag: true,
    explanation: "🚩 Loving family is good, but needing their approval for your decisions removes your choice. Ask what this means in real life.",
    tier: 2
  },
  {
    id: 149,
    type: 'text',
    content: '"I found your sister and your auntie on Instagram and followed them. Lovely family!"',
    isRedFlag: true,
    explanation: "🚩 It sounds friendly, but contacting your family before you introduce them crosses a line. Kindly say you want to choose when.",
    tier: 3
  },
  {
    id: 150,
    type: 'behavior',
    content: 'Sends you an expensive surprise gift before you meet, then says you "owe" them a favour',
    isRedFlag: true,
    explanation: "🚩 Gifts with strings attached are pressure, and early costly gifts can start a scam. You owe nothing for a gift you did not ask for.",
    tier: 3
  },
  {
    id: 151,
    type: 'profile',
    content: 'Bio: "I run a small charity for children. Matches are welcome to donate on my MoMo"',
    isRedFlag: true,
    explanation: "🚩 Helping others is lovely, but a dating profile is not the place to ask for money. Never send money to a match.",
    tier: 3
  },
  {
    id: 152,
    type: 'text',
    content: '"I want kids one day. I am telling you early so we are both honest about what we want"',
    isRedFlag: false,
    explanation: "💚 Wanting children or not is a big topic. Saying it early is honest and respectful, and it spares you both pain later.",
    tier: 2
  },
  {
    id: 153,
    type: 'behavior',
    content: 'Invites you to a family Sunday lunch and says "no problem" if you would rather come another time',
    isRedFlag: false,
    explanation: "💚 It is warm to include you, and they do not push. An invitation with an easy way to say no is respectful.",
    tier: 2
  },
  {
    id: 154,
    type: 'profile',
    content: 'Bio: "Student on a small budget. My best dates are free: walks, street food and football on TV"',
    isRedFlag: false,
    explanation: "💚 Honest about money and full of ideas for cheap dates. Effort and fun matter more than spending.",
    tier: 2
  },
  {
    id: 155,
    type: 'text',
    content: '"I disagree with you on this, but I want to understand your view. Can you explain it to me?"',
    isRedFlag: false,
    explanation: "💚 Disagreeing politely and staying curious is healthy. A partner who does not need to win every talk makes you feel safe.",
    tier: 3
  },
  {
    id: 156,
    type: 'behavior',
    content: 'Posts a photo of the two of you on WhatsApp status with "my person" after date two, without asking',
    isRedFlag: true,
    explanation: "🚩 It looks sweet, but you should decide where your photo is shared. Posting without asking is also moving very fast.",
    tier: 3
  },
  {
    id: 157,
    type: 'profile',
    content: 'Bio: "Learning Twi and Spanish at the same time. Teach me a phrase and I will teach you one"',
    isRedFlag: false,
    explanation: "💚 It is playful and gives you a ready-made game to start a chat. People who enjoy learning are often open to new things.",
    tier: 2
  },
  {
    id: 158,
    type: 'text',
    content: '"How much money do you earn every month? I like to know this early"',
    isRedFlag: true,
    explanation: "🚩 Asking about pay on day one feels like a test, because real interest starts with who you are. Share money details when you are ready.",
    tier: 2
  },
  {
    id: 159,
    type: 'behavior',
    content: 'Chooses a quiet, empty place for the first meeting and says busy restaurants are "too loud"',
    isRedFlag: true,
    explanation: "🚩 A first meeting is safer where other people are around. Suggest a busy place, and notice if they agree or push back.",
    tier: 2
  },
  {
    id: 160,
    type: 'profile',
    content: 'Bio: "I call my grandmother every week. Looking for someone who also loves their family"',
    isRedFlag: false,
    explanation: "💚 It is a small, regular habit that shows care and loyalty. It also tells you something about their values.",
    tier: 2
  }
];

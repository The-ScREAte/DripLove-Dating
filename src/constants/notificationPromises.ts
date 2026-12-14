/**
 * DripLove's seven notification promises. They are shown in Account > Notifications (titles) and on the Notification promises
 * page (titles and detail), and every rule the notification system follows keeps them true. English defaults live here; the
 * keys are notifications.promises.<key>.title / .body.
 */
export interface NotificationPromise {
  key: string;
  title: string;
  body: string;
}

export const NOTIFICATION_PROMISES: readonly NotificationPromise[] = [
  { key: 'real', title: 'Every notification is real', body: 'Real people, real numbers, real deadlines. No fake likes and no fake urgency.' },
  { key: 'instant', title: 'You hear about people instantly', body: 'Every like, match and message is sent the moment it happens.' },
  { key: 'quiet', title: 'Quiet nights', body: 'Nothing makes a sound between 10 pm and 8 am. Messages still arrive, silently.' },
  { key: 'limit', title: 'A sensible limit', body: 'No more than 7 picks, reminders and offers a day, spread through the day and never two within 90 minutes.' },
  { key: 'offers', title: 'Offers only if you say yes', body: 'Premium offers and news go only to members who switch them on.' },
  { key: 'email', title: 'Light email while you are active', body: 'One weekly recap at most. Likes and matches by email only if push is off or you have been away.' },
  { key: 'control', title: 'You are in control', body: 'Switch off any type, use discreet mode, and unsubscribe in one tap.' },
];

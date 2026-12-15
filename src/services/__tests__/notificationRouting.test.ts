import { describe, expect, it, vi } from 'vitest';

const photoQuery = vi.hoisted(() => ({ result: { data: { image_url: 'https://cdn.example.com/kayla.jpg' } } as unknown, calls: 0, never: false }));
vi.mock('@/integrations/supabase/client', () => {
  const chain: Record<string, unknown> = {};
  for (const m of ['select', 'eq', 'neq', 'order', 'limit']) chain[m] = () => chain;
  chain.maybeSingle = () => {
    photoQuery.calls += 1;
    return photoQuery.never ? new Promise(() => undefined) : Promise.resolve(photoQuery.result);
  };
  return { supabase: { rpc: vi.fn(), from: vi.fn(() => chain), channel: vi.fn() } };
});
vi.mock('@capacitor/push-notifications', () => ({ PushNotifications: { addListener: vi.fn() } }));
vi.mock('@capacitor-firebase/messaging', () => ({ FirebaseMessaging: { addListener: vi.fn(() => Promise.resolve()) } }));

// The photo lookup times out with window.setTimeout; the service tests run without a DOM, so give it the real timers.
vi.stubGlobal('window', { setTimeout, clearTimeout, matchMedia: () => ({ matches: false }) });

import { bannerPersonPhoto, isBoostNotification, isRepeatBanner, resolveNotificationRoute, wantsPersonPhoto } from '../pushNotifications';

describe('where a notification tap goes', () => {
  it('opens the exact conversation for a message or a hello', () => {
    expect(resolveNotificationRoute('message', { chatId: 'm1' })).toBe('/?tab=chat&matchId=m1');
    expect(resolveNotificationRoute('message', {})).toBe('/?tab=chat');
    // a missing id that arrived as the text "null" is no id at all
    expect(resolveNotificationRoute('message', { chatId: 'null', senderId: 's' })).toBe('/?tab=chat');
  });
  it('opens the new conversation for a match', () => {
    expect(resolveNotificationRoute('match', { matchId: 'm2' })).toBe('/?tab=chat&matchId=m2');
    expect(resolveNotificationRoute('match', {})).toBe('/?tab=chat');
  });
  it('sends likes and like reminders to Liked', () => {
    expect(resolveNotificationRoute('like', { action: 'open_liked_me' })).toBe('/?tab=liked');
    expect(resolveNotificationRoute('system', { action: 'open_liked_me' })).toBe('/?tab=liked');
  });
  it('lets the action win over the type', () => {
    expect(resolveNotificationRoute('message', { action: 'open_boost', chatId: 'x' })).toBe('/?tab=dripcheck&boost=1');
    expect(resolveNotificationRoute('system', { action: 'open_circle_profile', profileId: 'p' })).toBe('/?tab=circle&circleUserId=p');
    expect(resolveNotificationRoute('system', { action: 'open_games' })).toBe('/games');
    expect(resolveNotificationRoute('system', { action: 'open_premium' })).toBe('/?tab=dripcheck&premium_offer=1');
    expect(resolveNotificationRoute('system', { action: 'open_invite' })).toBe('/?tab=profile');
  });
  it('sends a free smart suggestion to the locked teaser, a Premium one to the profile', () => {
    expect(resolveNotificationRoute('system', { action: 'open_suggestion', suggestionId: 's1' })).toBe('/?tab=dripcheck&suggestion=s1');
    expect(resolveNotificationRoute('system', { action: 'open_circle_profile', profileId: 'p1', suggestionId: 's1' })).toBe('/?tab=circle&circleUserId=p1');
  });
  it('opens the screen a scheduled/rotation push names (scheduled_broadcasts.tap_action)', () => {
    expect(resolveNotificationRoute('system', { action: 'open_profile', campaignId: 'c' })).toBe('/?tab=profile');
    expect(resolveNotificationRoute('system', { action: 'open_chat', campaignId: 'c' })).toBe('/?tab=chat');
    expect(resolveNotificationRoute('system', { action: 'open_liked', campaignId: 'c' })).toBe('/?tab=liked');
    expect(resolveNotificationRoute('system', { action: 'open_circle', campaignId: 'c' })).toBe('/?tab=circle');
    expect(resolveNotificationRoute('system', { action: 'open_discover', campaignId: 'c' })).toBe('/');
  });
  it('shows the streak banner for a streak reminder, not for a broken streak', () => {
    expect(resolveNotificationRoute('system', { action: 'open_discover', showStreakBanner: 'true' })).toBe('/?tab=dripcheck&showStreak=1');
    expect(resolveNotificationRoute('system', { action: 'open_discover' })).toBe('/');
  });
  it('opens the exact chat for a "say hi" nudge about one match, and the chat list for pushes that name no conversation', () => {
    expect(resolveNotificationRoute('system', { action: 'open_chat', chatId: 'm7', matchId: 'm7', senderId: 'p1' })).toBe('/?tab=chat&matchId=m7');
    expect(resolveNotificationRoute('system', { action: 'open_chat', matchId: 'm8' })).toBe('/?tab=chat&matchId=m8');
    // the grouped nudge ("You have 3 new matches") and scheduled campaigns have no conversation id
    expect(resolveNotificationRoute('system', { action: 'open_chat' })).toBe('/?tab=chat');
    expect(resolveNotificationRoute('system', { action: 'open_chat', campaignId: 'c' })).toBe('/?tab=chat');
    // an id that arrived as the text "null" is no id at all
    expect(resolveNotificationRoute('system', { action: 'open_chat', chatId: 'null' })).toBe('/?tab=chat');
    expect(resolveNotificationRoute('system', { action: 'open_icebreakers' })).toBe('/?tab=chat');
  });
  it('opens Profile for a photo that was not approved and for the welcome push', () => {
    expect(resolveNotificationRoute('image_rejected', {})).toBe('/?tab=profile');
    expect(resolveNotificationRoute('system', { action: 'open_profile' })).toBe('/?tab=profile');
  });
  it('falls back to DripCheck', () => {
    expect(resolveNotificationRoute('system', {})).toBe('/');
  });
});

describe('one in-app banner per event', () => {
  it('drops the second banner for the same notification or the same conversation', () => {
    expect(isRepeatBanner('message', { chatId: 'c-1', notificationId: 'n-1' })).toBe(false);
    expect(isRepeatBanner('message', { chatId: 'c-1' })).toBe(true); // trigger row for the same message
    expect(isRepeatBanner('system', { notificationId: 'n-2' })).toBe(false);
    expect(isRepeatBanner('system', { notificationId: 'n-2' })).toBe(true);
    expect(isRepeatBanner('message', { chatId: 'c-2' })).toBe(false); // another conversation still shows
  });
});

describe('a Boost push is for when the app is closed', () => {
  it('is recognised by its action or its kind, so neither in-app path pops a banner over the Boost timer', () => {
    expect(isBoostNotification({ action: 'open_boost' })).toBe(true);
    expect(isBoostNotification({ kind: 'boost_started' })).toBe(true);
    expect(isBoostNotification({ kind: 'boost_ended' })).toBe(true);
    expect(isBoostNotification({ action: 'open_chat', kind: 'new_message' })).toBe(false);
    expect(isBoostNotification({})).toBe(false);
    expect(isBoostNotification(undefined)).toBe(false);
  });
});

describe('a banner about a person shows the person, not the logo', () => {
  const A = '11111111-1111-4111-8111-111111111111';
  const B = '22222222-2222-4222-8222-222222222222';
  const C = '33333333-3333-4333-8333-333333333333';
  const D = '44444444-4444-4444-8444-444444444444';

  it('only a message or a match is about a person - never a like, never a Boost or a game', () => {
    expect(wantsPersonPhoto('message', { senderId: A })).toBe(true);
    expect(wantsPersonPhoto('match', { relatedUserId: A })).toBe(true);
    expect(wantsPersonPhoto('like', { senderId: A })).toBe(false);
    expect(wantsPersonPhoto('message', { action: 'open_liked_me', senderId: A })).toBe(false);
    expect(wantsPersonPhoto('system', { senderId: A })).toBe(false);
    expect(wantsPersonPhoto(undefined, {})).toBe(false);
  });

  it('looks up the sender\'s approved main photo when the notification row carried none', async () => {
    photoQuery.result = { data: { image_url: 'https://cdn.example.com/kayla.jpg' } };
    expect(await bannerPersonPhoto('message', { relatedUserId: A })).toBe('https://cdn.example.com/kayla.jpg');
  });

  it('remembers it, so the second message from the same person needs no second lookup', async () => {
    photoQuery.calls = 0;
    expect(await bannerPersonPhoto('message', { senderId: B })).toBe('https://cdn.example.com/kayla.jpg');
    expect(await bannerPersonPhoto('message', { senderId: B })).toBe('https://cdn.example.com/kayla.jpg');
    expect(photoQuery.calls).toBe(1);
  });

  it('a "say hi" nudge that opens one match\'s chat is about a person too - a chat-list campaign is not, a like never is', () => {
    expect(wantsPersonPhoto('system', { action: 'open_chat', chatId: 'm1', senderId: A })).toBe(true);
    expect(wantsPersonPhoto('system', { action: 'open_chat', matchId: 'm1', senderId: A })).toBe(true);
    expect(wantsPersonPhoto('system', { action: 'open_chat' })).toBe(false);
    expect(wantsPersonPhoto('system', { action: 'open_chat', campaignId: 'c' })).toBe(false);
    expect(wantsPersonPhoto('like', { action: 'open_chat', chatId: 'm1', senderId: A })).toBe(false);
    expect(wantsPersonPhoto('system', { action: 'open_liked_me', chatId: 'm1', senderId: A })).toBe(false);
  });

  it('looks up the nudge sender\'s photo like a message\'s, so the banner shows the person', async () => {
    photoQuery.result = { data: { image_url: 'https://cdn.example.com/kayla.jpg' } };
    expect(await bannerPersonPhoto('system', { action: 'open_chat', chatId: 'm1', senderId: '77777777-7777-4777-8777-777777777777' })).toBe('https://cdn.example.com/kayla.jpg');
    expect(await bannerPersonPhoto('system', { action: 'open_chat', senderId: '88888888-8888-4888-8888-888888888888' })).toBe('');
  });

  it('leaves a photo the notification already has alone, and asks nothing for a like', async () => {
    photoQuery.calls = 0;
    expect(await bannerPersonPhoto('message', { senderId: C, imageUrl: 'https://cdn.example.com/own.jpg' })).toBe('');
    expect(await bannerPersonPhoto('like', { senderId: C })).toBe('');
    expect(await bannerPersonPhoto('message', {})).toBe(''); // nobody to look up
    expect(photoQuery.calls).toBe(0);
  });

  it('only ever uses an https photo, and shows the logo (empty) when the person has no photo', async () => {
    photoQuery.result = { data: { image_url: 'javascript:alert(1)' } };
    expect(await bannerPersonPhoto('message', { senderId: D })).toBe('');
    photoQuery.result = { data: null };
    expect(await bannerPersonPhoto('message', { senderId: '55555555-5555-4555-8555-555555555555' })).toBe('');
  });

  it('never makes the banner wait on a slow network: past the wait it shows the logo', async () => {
    photoQuery.never = true;
    const started = Date.now();
    expect(await bannerPersonPhoto('message', { senderId: '66666666-6666-4666-8666-666666666666' }, 40)).toBe('');
    expect(Date.now() - started).toBeLessThan(500);
    photoQuery.never = false;
  });
});

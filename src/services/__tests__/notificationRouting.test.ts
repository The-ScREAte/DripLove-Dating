import { describe, expect, it, vi } from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({ supabase: { rpc: vi.fn(), from: vi.fn(), channel: vi.fn() } }));
vi.mock('@capacitor/push-notifications', () => ({ PushNotifications: { addListener: vi.fn() } }));
vi.mock('@capacitor-firebase/messaging', () => ({ FirebaseMessaging: { addListener: vi.fn(() => Promise.resolve()) } }));

import { isRepeatBanner, resolveNotificationRoute } from '../pushNotifications';

describe('where a notification tap goes', () => {
  it('opens the exact conversation for a message or a hello', () => {
    expect(resolveNotificationRoute('message', { chatId: 'm1' })).toBe('/?tab=chat&matchId=m1');
    expect(resolveNotificationRoute('message', {})).toBe('/?tab=chat');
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
  });
  it('sends a free smart suggestion to the locked teaser, a Premium one to the profile', () => {
    expect(resolveNotificationRoute('system', { action: 'open_suggestion', suggestionId: 's1' })).toBe('/?tab=dripcheck&suggestion=s1');
    expect(resolveNotificationRoute('system', { action: 'open_circle_profile', profileId: 'p1', suggestionId: 's1' })).toBe('/?tab=circle&circleUserId=p1');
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

import { describe, expect, it } from 'vitest';
import {
  ANDROID_CHANNELS,
  buildFcmMessage,
  buildGateContext,
  dispositionFor,
  fcmErrorCode,
  isDeadTokenError,
  legacyChannel,
  type GateResult,
} from '../notify-payload';

const base = {
  token: 't', title: 'Hi', body: 'There', type: 'like', data: { action: 'open_liked_me' },
  threadKey: 'like', uniqueKey: 'like-1', badge: 2,
};

describe('dispositionFor (what the sender does with the gatekeeper answer)', () => {
  it('sends, and sends silently at night', () => {
    expect(dispositionFor({ decision: 'send' }, 'event')).toEqual({ kind: 'send', silent: false });
    expect(dispositionFor({ decision: 'silent' }, 'event')).toEqual({ kind: 'send', silent: true });
  });
  it('keeps anything that is not a push in the inbox, and holds without storing', () => {
    expect(dispositionFor({ decision: 'inbox', reason: 'daily_budget' }, 'recommendation')).toEqual({ kind: 'inbox', store: true });
    expect(dispositionFor({ decision: 'hold', reason: 'spacing' }, 'engagement')).toEqual({ kind: 'hold', store: false });
  });
  it('drops "not true" answers without storing or emailing', () => {
    expect(dispositionFor({ decision: 'drop', reason: 'like_withdrawn' }, 'event')).toEqual({ kind: 'drop', store: false, emailInstead: false });
    expect(dispositionFor({ decision: 'drop', reason: 'offers_not_opted_in' }, 'broadcast')).toEqual({ kind: 'drop', store: false, emailInstead: false });
  });
  it('still emails people the phone cannot reach, and stores real-person events', () => {
    expect(dispositionFor({ decision: 'drop', reason: 'no_device' }, 'event')).toEqual({ kind: 'drop', store: true, emailInstead: true });
    expect(dispositionFor({ decision: 'drop', reason: 'notifications_off' }, 'engagement')).toEqual({ kind: 'drop', store: false, emailInstead: true });
    expect(dispositionFor({ decision: 'drop', reason: 'user_opted_out' }, 'event')).toEqual({ kind: 'drop', store: true, emailInstead: false });
  });
});

describe('buildGateContext', () => {
  it('reads the chat, the sender and the liker from what callers already send', () => {
    expect(buildGateContext({ kind: 'message', data: { chatId: 'c1', senderId: 's1' } })).toMatchObject({ chat_id: 'c1', sender_id: 's1' });
    expect(buildGateContext({ kind: 'like', data: {}, dedupeKey: 'like:abc' })).toMatchObject({ liker_id: 'abc' });
    expect(buildGateContext({ kind: 'like', data: { senderId: 'zzz' } })).toMatchObject({ liker_id: 'zzz' });
  });
  it('lets explicit vars win and ignores empty values', () => {
    const ctx = buildGateContext({ kind: 'match', data: { matchId: '', senderId: 5 as unknown as string }, vars: { chat_id: 'mine', name: 'Abena' }, trusted: true });
    expect(ctx).toEqual({ chat_id: 'mine', name: 'Abena' });
  });
});

describe('buildGateContext trust and previews', () => {
  it('keeps only name and preview from a signed-in member', () => {
    const ctx = buildGateContext({ kind: 'message', data: {}, vars: { name: 'Ama', preview: 'x'.repeat(200), flush: true, n: 99, due_at: 'x', reminder: 'reply' }, trusted: false });
    expect(ctx).toEqual({ name: 'Ama', preview: 'x'.repeat(80) });
  });
  it('lets servers and admins pass the rule keys', () => {
    expect(buildGateContext({ kind: 'message', data: {}, vars: { flush: true, n: 3 }, trusted: true })).toMatchObject({ flush: true, n: 3 });
  });
  it('fills preview and name for old app builds that send no vars', () => {
    const ctx = buildGateContext({ kind: 'message', data: { chatId: 'c1' }, title: 'Kofi', body: 'y'.repeat(120), trusted: false });
    expect(ctx).toMatchObject({ name: 'Kofi', chat_id: 'c1' });
    expect((ctx.preview as string).length).toBe(80);
  });
});

describe('buildFcmMessage', () => {
  it('uses the old channel ids when the plan is not live for the member', () => {
    const m = buildFcmMessage({ ...base, type: 'message' });
    expect(m.message.android.notification.channel_id).toBe('driplove_messages');
    expect(m.message.apns.payload.aps).not.toHaveProperty('interruption-level');
    expect(m.message.apns.payload.aps.sound).toBe('botificationsound.caf');
    expect(legacyChannel('system')).toBe('driplove_notifications');
  });
  it('uses the plan channel and level for live members', () => {
    const m = buildFcmMessage({ ...base, gate: { channel: 'likes', level: 'active', silent: false } });
    expect(m.message.android.notification.channel_id).toBe('likes');
    expect(m.message.apns.payload.aps['interruption-level']).toBe('active');
    expect(m.message.android.priority).toBe('high');
  });
  it('knows exactly the eight channels and falls back for anything else', () => {
    expect(ANDROID_CHANNELS).toEqual(['messages', 'matches', 'likes', 'daily_picks', 'streak', 'reminders', 'offers_news', 'account_safety']);
    const m = buildFcmMessage({ ...base, gate: { channel: 'made_up', level: 'passive', silent: false } });
    expect(m.message.android.notification.channel_id).toBe('driplove_likes');
  });
  it('sets Time Sensitive only when the gatekeeper says so, and Passive for offers', () => {
    expect(buildFcmMessage({ ...base, type: 'system', gate: { channel: 'account_safety', level: 'time-sensitive', silent: false } })
      .message.apns.payload.aps['interruption-level']).toBe('time-sensitive');
    expect(buildFcmMessage({ ...base, type: 'system', gate: { channel: 'offers_news', level: 'passive', silent: false } })
      .message.apns.payload.aps['interruption-level']).toBe('passive');
  });
  it('makes no sound at night: passive on iOS, low priority and no sound on Android', () => {
    const m = buildFcmMessage({ ...base, gate: { channel: 'messages', level: 'active', silent: true } });
    expect(m.message.apns.payload.aps).not.toHaveProperty('sound');
    expect(m.message.apns.payload.aps['interruption-level']).toBe('passive');
    expect(m.message.android.notification).not.toHaveProperty('sound');
    expect(m.message.android.notification.notification_priority).toBe('PRIORITY_LOW');
    expect(m.message.data.silent).toBe('true');
  });
  it('keeps the data payload strings and the thread id', () => {
    const m = buildFcmMessage(base);
    expect(m.message.data).toMatchObject({ action: 'open_liked_me', type: 'like', threadKey: 'like' });
    expect(m.message.apns.payload.aps['thread-id']).toBe('like');
  });
});

describe('dead tokens and failure codes', () => {
  it('removes a token only when the device is gone', () => {
    expect(isDeadTokenError(404, '')).toBe(true);
    expect(isDeadTokenError(400, JSON.stringify({ error: { status: 'INVALID_ARGUMENT', message: 'The registration token is not a valid FCM registration token' } }))).toBe(true);
    expect(isDeadTokenError(400, JSON.stringify({ error: { status: 'INVALID_ARGUMENT', message: 'Invalid JSON payload' } }))).toBe(false);
    expect(isDeadTokenError(500, 'oops')).toBe(false);
    expect(isDeadTokenError(403, JSON.stringify({ error: { details: [{ errorCode: 'UNREGISTERED' }] } }))).toBe(true);
  });
  it('turns a failure into a short loggable code', () => {
    expect(fcmErrorCode(400, JSON.stringify({ error: { details: [{ errorCode: 'QUOTA_EXCEEDED' }] } }))).toBe('QUOTA_EXCEEDED');
    expect(fcmErrorCode(500, 'not json')).toBe('http_500');
  });
});

describe('GateResult shape', () => {
  it('accepts the live answer', () => {
    const g: GateResult = { decision: 'send', type: 'like', live: true, channel: 'likes', level: 'active' };
    expect(g.decision).toBe('send');
  });
});

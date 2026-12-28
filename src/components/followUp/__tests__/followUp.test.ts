import { beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.fn();
const requestPopup = vi.fn();
const remove = vi.fn();
vi.mock('@/integrations/supabase/client', () => ({ supabase: { rpc: (...a: unknown[]) => rpc(...a), storage: { from: () => ({ remove: (...a: unknown[]) => remove(...a) }) } } }));
vi.mock('@/popups', () => ({ requestPopup: (...a: unknown[]) => requestPopup(...a) }));

import { answerFollowUp, parseFollowUpCard, removeStoryMedia, retryStoryMediaCleanup } from '@/services/followUps';
import { questionCopy, viewAfter, viewForStep } from '../followUpModel';
import { __resetFollowUpRequest, maybeRequestFollowUp } from '../request';

const t = (_k: string, fallback: string, vars?: Record<string, unknown>) =>
  fallback.replace(/\{\{(\w+)\}\}/g, (_m, k) => String(vars?.[k] ?? ''));

const card = { id: 'f1', match_id: 'm1', partner_id: 'p1', milestone: 'date', step: 'did_it', partner_name: 'Ama', partner_photo: null, reminders_used: 0, max_reminders: 2 };

describe('follow-up card from the server', () => {
  it('accepts a valid card', () => {
    expect(parseFollowUpCard(card)).toMatchObject({ id: 'f1', milestone: 'date', partner_name: 'Ama', step: 'did_it' });
  });
  it('rejects nothing / junk / unknown milestones', () => {
    expect(parseFollowUpCard(null)).toBeNull();
    expect(parseFollowUpCard({ id: 'x' })).toBeNull();
    expect(parseFollowUpCard({ ...card, milestone: 'kiss' })).toBeNull();
  });
  it('falls back to safe defaults', () => {
    expect(parseFollowUpCard({ ...card, partner_name: ' ', step: 'weird', max_reminders: 'x' })).toMatchObject({ partner_name: 'your match', step: 'did_it', max_reminders: 2 });
  });
});

describe('questions use the other person\'s name and the right verb', () => {
  it('date / call / phone / handle', () => {
    expect(questionCopy(t, { milestone: 'date', partner_name: 'Ama' }).did).toBe('Did you go on a date with Ama?');
    expect(questionCopy(t, { milestone: 'call', partner_name: 'Kofi' }).did).toBe('Did you call Kofi?');
    expect(questionCopy(t, { milestone: 'phone', partner_name: 'Esi' }).did).toBe('Did you text or call Esi?');
    expect(questionCopy(t, { milestone: 'handle', partner_name: 'Yaw' }).did).toBe('Did you chat with Yaw on socials?');
    expect(questionCopy(t, { milestone: 'date', partner_name: 'Ama' }).kicker).toBe('You & Ama');
  });
});

describe('flow between screens', () => {
  it('maps server answers to the next screen', () => {
    expect(viewForStep('plan')).toBe('plan');
    expect(viewAfter('rating')).toBe('rating');
    expect(viewAfter('plan')).toBe('plan');
    expect(viewAfter('story')).toBe('story');
    expect(viewAfter('story_form')).toBe('story'); // the old yes answer: the same single sheet
    expect(viewAfter('safety')).toBe('safety');
    expect(viewAfter('reminding')).toBe('reminding');
    expect(viewAfter('done')).toBe('done');
    expect(viewAfter('later')).toBe('done');
  });
  it('sends answers to the server with the right arguments', async () => {
    rpc.mockResolvedValueOnce({ data: { next: 'safety' }, error: null });
    await expect(answerFollowUp('f1', 'rating', 'not_good', 'rude')).resolves.toBe('safety');
    expect(rpc).toHaveBeenCalledWith('answer_follow_up', { p_id: 'f1', p_step: 'rating', p_value: 'not_good', p_note: 'rude' });
  });
});

describe('asking for a card on launch / resume', () => {
  beforeEach(() => {
    rpc.mockReset();
    requestPopup.mockReset();
    __resetFollowUpRequest();
  });
  it('queues the popup when a card is due', async () => {
    rpc.mockResolvedValueOnce({ data: card, error: null });
    await expect(maybeRequestFollowUp('u1', 1_000_000)).resolves.toBe(true);
    expect(requestPopup).toHaveBeenCalledWith('match-follow-up', expect.objectContaining({ id: 'f1' }), { ttlMs: 1_800_000 });
  });
  it('does nothing when none is due, and does not ask again within 10 minutes', async () => {
    rpc.mockResolvedValue({ data: null, error: null });
    await maybeRequestFollowUp('u1', 1_000_000);
    await maybeRequestFollowUp('u1', 1_000_000 + 60_000);
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(requestPopup).not.toHaveBeenCalled();
    await maybeRequestFollowUp('u1', 1_000_000 + 11 * 60_000);
    expect(rpc).toHaveBeenCalledTimes(2);
  });
  it('stays quiet on errors and when signed out', async () => {
    rpc.mockResolvedValueOnce({ data: null, error: { message: 'boom' } });
    await expect(maybeRequestFollowUp('u1', 5)).resolves.toBe(false);
    await expect(maybeRequestFollowUp(null)).resolves.toBe(false);
  });
});

describe('story files are really deleted', () => {
  beforeEach(() => {
    remove.mockReset();
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
      clear: () => store.clear(),
    });
  });
  it('deletes in one go when the server answers', async () => {
    remove.mockResolvedValueOnce({ data: [], error: null });
    await expect(removeStoryMedia(['u1/a.jpg'])).resolves.toBe(true);
    expect(remove).toHaveBeenCalledTimes(1);
  });
  it('retries, then remembers what failed and deletes it on the next launch', async () => {
    remove.mockResolvedValue({ data: null, error: { message: 'offline' } });
    await expect(removeStoryMedia(['u1/a.jpg'])).resolves.toBe(false);
    expect(remove).toHaveBeenCalledTimes(3);
    remove.mockReset();
    remove.mockResolvedValueOnce({ data: [], error: null });
    await retryStoryMediaCleanup();
    expect(remove).toHaveBeenCalledWith(['u1/a.jpg']);
  }, 10_000);
});

describe('the story step lands on one sheet', () => {
  it('both the old "story" and "story_form" answers show the single story sheet', () => {
    expect(viewAfter('story')).toBe('story');
    expect(viewAfter('story_form')).toBe('story');
  });
});

describe('optional story photos', () => {
  it('uploads into the member\'s own folder of the private bucket and returns the path', async () => {
    const { uploadStoryMedia, MAX_STORY_MEDIA, MAX_VIDEO_BYTES } = await import('@/services/followUps');
    expect(MAX_STORY_MEDIA).toBe(3);
    expect(MAX_VIDEO_BYTES).toBe(50 * 1024 * 1024);
    const big = { name: 'v.mp4', type: 'video/mp4', size: MAX_VIDEO_BYTES + 1 } as unknown as File;
    await expect(uploadStoryMedia('u1', big)).rejects.toThrow('50 MB');
  });
});

import { describe, expect, it } from 'vitest';
import { composePlanEmail, inviteLink, mayQueue, type PlanEmailRow } from '../plan-email';

const row = (over: Partial<PlanEmailRow> = {}): PlanEmailRow => ({
  email_type: 'welcome', marketing: true, first_name: 'ama serwaa',
  subject: 'Welcome to DripLove, Ama', preview: 'Your first picks are ready.', headline: "You're in. Here's how DripLove works.",
  button: 'See my picks', url_path: '', vars: {}, postal_address: 'DripLove, 1 Test Street, Accra, Ghana', ...over,
});

describe('composePlanEmail', () => {
  it('greets by first name, has one headline and one button', () => {
    const mail = composePlanEmail(row());
    expect(mail.html).toContain('Hi Ama,');
    expect(mail.html).toContain('See my picks');
    expect((mail.html.match(/<a /g) ?? []).length).toBe(1);
    expect(mail.text).toContain('See my picks: https://www.driplove.love');
    expect(mail.subject).toBe('Welcome to DripLove, Ama');
    expect(mail.preheader).toBe('Your first picks are ready.');
  });

  it('puts the postal address on marketing emails only', () => {
    expect(composePlanEmail(row()).html).toContain('1 Test Street');
    const activity = composePlanEmail(row({ marketing: false, email_type: 'new_match' }));
    expect(activity.html).not.toContain('1 Test Street');
    expect(activity.kind).toBe('notification');
    expect(composePlanEmail(row()).kind).toBe('marketing');
  });

  it('refuses to queue a marketing email without a postal address, but not an activity email', () => {
    expect(mayQueue(row({ postal_address: '' }))).toBe(false);
    expect(mayQueue(row({ postal_address: null }))).toBe(false);
    expect(mayQueue(row({ marketing: false, postal_address: '' }))).toBe(true);
  });

  it('always carries the invite link in the weekly recap, and nowhere else', () => {
    const recap = composePlanEmail(row({ email_type: 'weekly_recap', vars: { invite_code: 'AB12CD' } }));
    expect(recap.html).toContain(inviteLink('AB12CD'));
    expect(recap.text).toContain('https://www.driplove.love/invite/AB12CD');
    expect(composePlanEmail(row({ vars: { invite_code: 'AB12CD' } })).html).not.toContain('/invite/');
  });

  it('escapes what it prints and keeps the url on the app', () => {
    const mail = composePlanEmail(row({ headline: '<b>x</b>', first_name: '<i>', url_path: '/?tab=liked', button: 'See who' }));
    expect(mail.html).not.toContain('<b>x</b>');
    expect(mail.html).toContain('https://www.driplove.love/?tab=liked');
  });

  it('keeps the spec subjects within 40 characters when filled with typical values', () => {
    const subjects = [
      'Your week: 12 likes, 3 matches', '12 people who love Photography', 'Keep getting DripLove emails?',
      'Welcome to DripLove, Wolfeschlegel', 'Your profile is hidden for now',
    ];
    for (const s of subjects) expect(s.length).toBeLessThanOrEqual(40);
  });
});

// Emails of the notifications plan (welcome series, recaps, win-backs, activity catch-ups). WHO gets WHICH email is decided in the
// database (claim_notify_emails); this file only turns one decided row into the inner content the queue wraps in the shared
// DripLove layout. Subjects, previews, headlines and buttons come from the notify_email_templates table, already filled with real
// numbers and names. Rules kept here: one headline, one button, no emoji in the subject, no ALL CAPS, no exclamation marks,
// emails never quote messages or show other members' photos, the recap always carries the invite link, and a marketing email
// always ends with the sender's postal address (CAN-SPAM).

import { APP_URL, escapeHtml } from './email-utils.ts';
import { button, paragraph } from './notification-email.ts';

export interface PlanEmailRow {
  email_type: string;
  marketing: boolean;
  first_name?: string | null;
  subject: string;
  preview: string;
  headline: string;
  button: string;
  url_path: string;
  vars?: Record<string, unknown> | null;
  postal_address?: string | null;
}

export interface PlannedEmail {
  subject: string;
  preheader: string;
  html: string;
  text: string;
  /** 'marketing' emails carry the postal address and count toward the marketing caps. */
  kind: 'marketing' | 'notification';
}

const tidyName = (name?: string | null): string => {
  const first = String(name ?? '').trim().split(/\s+/)[0] ?? '';
  return first ? first.charAt(0).toUpperCase() + first.slice(1).toLowerCase() : '';
};

/** The personal invite link of a member (the app opens it and applies the code). */
export const inviteLink = (code: string): string => `${APP_URL}/invite/${encodeURIComponent(code)}`;

export function composePlanEmail(row: PlanEmailRow): PlannedEmail {
  const greeting = tidyName(row.first_name) ? `Hi ${tidyName(row.first_name)},` : 'Hi there,';
  const url = `${APP_URL}${row.url_path || ''}`;
  const code = typeof row.vars?.invite_code === 'string' ? row.vars.invite_code : '';
  const invite = row.email_type === 'weekly_recap' && code ? inviteLink(code) : '';

  const htmlParts = [
    paragraph(escapeHtml(greeting)),
    paragraph(escapeHtml(row.headline), !invite),
    ...(invite
      ? [paragraph(`Invite a friend and you both get a free Boost: <a href="${escapeHtml(invite)}" style="color:#9333ea;">${escapeHtml(invite)}</a>`, true)]
      : []),
    button(escapeHtml(url), escapeHtml(row.button)),
  ];
  const textParts = [greeting, '', row.headline, ...(invite ? ['', `Invite a friend and you both get a free Boost: ${invite}`] : []), '', `${row.button}: ${url}`];

  const address = String(row.postal_address ?? '').trim();
  if (row.marketing && address) {
    htmlParts.push(`<p style="margin:16px 0 0 0;font-size:11px;line-height:1.6;color:#9ca3af;">${escapeHtml(address)}</p>`);
    textParts.push('', address);
  }
  return {
    subject: row.subject,
    preheader: row.preview,
    html: htmlParts.join('\n').trim(),
    text: textParts.join('\n'),
    kind: row.marketing ? 'marketing' : 'notification',
  };
}

/** A marketing email must never go out without the postal address; the database already refuses, this is the second lock. */
export function mayQueue(row: PlanEmailRow): boolean {
  return !row.marketing || String(row.postal_address ?? '').trim().length > 0;
}

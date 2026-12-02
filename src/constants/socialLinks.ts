// DripLove's official social accounts - one list for the Profile page and the public /links page.
// Clean URLs (no share/tracking parameters).
export type SocialNetwork = 'x' | 'instagram' | 'facebook' | 'tiktok';

export interface SocialLink {
  id: SocialNetwork;
  name: string;
  handle: string;
  href: string;
}

export const SOCIAL_LINKS: SocialLink[] = [
  { id: 'instagram', name: 'Instagram', handle: '@driplove_official', href: 'https://www.instagram.com/driplove_official' },
  { id: 'tiktok', name: 'TikTok', handle: '@driplovedating', href: 'https://www.tiktok.com/@driplovedating' },
  { id: 'facebook', name: 'Facebook', handle: 'DripLove', href: 'https://www.facebook.com/share/196kNwaE1U/' },
  { id: 'x', name: 'X', handle: '@driploveinfo', href: 'https://x.com/driploveinfo' },
];

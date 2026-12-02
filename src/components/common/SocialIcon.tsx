import React from 'react';
import type { SocialNetwork } from '@/constants/socialLinks';

// Line-style brand marks (one weight, rounded joins) so the four read as one set.
const STROKE = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round' } as const;

export const SocialIcon: React.FC<{ id: SocialNetwork; className?: string }> = ({ id, className = 'h-[22px] w-[22px]' }) => {
  switch (id) {
    case 'x':
      // The X mark is itself an outline-like glyph; drawn filled, slightly smaller so it sits level with the others.
      return (
        <svg viewBox="0 0 24 24" className={className} aria-hidden="true">
          <path
            fill="currentColor"
            transform="translate(2.4 2.4) scale(0.8)"
            d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z"
          />
        </svg>
      );
    case 'instagram':
      return (
        <svg viewBox="0 0 24 24" className={className} aria-hidden="true">
          <rect x="3.5" y="3.5" width="17" height="17" rx="5" {...STROKE} />
          <circle cx="12" cy="12" r="4" {...STROKE} />
          <circle cx="17.1" cy="6.9" r="1.1" fill="currentColor" />
        </svg>
      );
    case 'facebook':
      return (
        <svg viewBox="0 0 24 24" className={className} aria-hidden="true">
          <rect x="3.5" y="3.5" width="17" height="17" rx="3.5" {...STROKE} />
          <path d="M15.6 7.9h-1.4a2 2 0 0 0-2 2v10.6M9.6 13h5.2" {...STROKE} />
        </svg>
      );
    case 'tiktok':
      return (
        <svg viewBox="0 0 24 24" className={className} aria-hidden="true">
          <path
            {...STROKE}
            strokeWidth={1.6}
            d="M13.2 3.2h2.6c.3 2.2 1.8 3.8 4 4.1v2.7a7 7 0 0 1-4-1.3v6.3a5.3 5.3 0 1 1-5.3-5.3c.3 0 .6 0 .9.1V12.6a2.6 2.6 0 1 0 1.8 2.5V3.2Z"
          />
        </svg>
      );
    default:
      return null;
  }
};

export default SocialIcon;

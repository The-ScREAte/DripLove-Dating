import React from 'react';
import { Briefcase, Camera, Coffee, Gem, Heart, HeartHandshake, Mail, MapPin, Music2, PenLine, Ruler, Sparkles, Star, User, MessageCircleHeart, UserRound } from 'lucide-react';

/* ------------------------------------------------------------------ *
 * App-made illustrations for the onboarding demos. Inline SVG only, so
 * nothing extra downloads on slow connections, and they scale from 320px
 * up. Motion is CSS (opacity/transform) and switches off under reduced
 * motion - see onboarding.css.
 * ------------------------------------------------------------------ */

// A warm mid-brown: the face in the face-check demo should look like most of the people signing up.
const SKIN = '#b9805a';
const HAIR = '#241a16';

interface FaceProps {
  cx: number;
  cy: number;
  r: number;
}

const Face = ({ cx, cy, r }: FaceProps) => (
  <g>
    <circle cx={cx} cy={cy - r * 0.15} r={r * 1.08} fill={HAIR} />
    <circle cx={cx} cy={cy} r={r} fill={SKIN} />
    <circle cx={cx - r * 0.36} cy={cy - r * 0.12} r={r * 0.09} fill="#1c1410" />
    <circle cx={cx + r * 0.36} cy={cy - r * 0.12} r={r * 0.09} fill="#1c1410" />
    <path
      d={`M ${cx - r * 0.38} ${cy + r * 0.28} Q ${cx} ${cy + r * 0.68} ${cx + r * 0.38} ${cy + r * 0.28}`}
      stroke="#7a2e2e"
      strokeWidth={r * 0.1}
      fill="none"
      strokeLinecap="round"
    />
  </g>
);

const Body = ({ cx, y, w, color }: { cx: number; y: number; w: number; color: string }) => (
  <path d={`M ${cx - w} ${y + 34} Q ${cx - w} ${y} ${cx} ${y} Q ${cx + w} ${y} ${cx + w} ${y + 34} Z`} fill={color} />
);

/** Animated face-in-the-oval demo for the verification step. */
export const FaceDemo = () => (
  <div className="ob-facedemo" aria-hidden="true">
    <svg viewBox="0 0 160 200" width="150" height="188">
      <defs>
        <clipPath id="ob-oval-clip">
          <ellipse cx="80" cy="100" rx="52" ry="68" />
        </clipPath>
        <linearGradient id="ob-scan-grad" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stopColor="hsl(var(--dl-brand, 330 81% 60%))" stopOpacity="0" />
          <stop offset="0.5" stopColor="hsl(var(--dl-brand, 330 81% 60%))" stopOpacity="0.95" />
          <stop offset="1" stopColor="hsl(var(--dl-brand, 330 81% 60%))" stopOpacity="0" />
        </linearGradient>
      </defs>
      <ellipse cx="80" cy="100" rx="52" ry="68" fill="rgba(255,255,255,0.04)" />
      <g clipPath="url(#ob-oval-clip)">
        <Body cx={80} y={150} w={44} color="#ec4899" />
        <Face cx={80} cy={96} r={30} />
        <rect className="ob-scan-line" x="20" y="34" width="120" height="3" rx="1.5" fill="url(#ob-scan-grad)" />
      </g>
      <ellipse className="ob-oval-ring" cx="80" cy="100" rx="52" ry="68" fill="none" stroke="hsl(var(--dl-brand, 330 81% 60%))" strokeWidth="3" strokeDasharray="7 6" strokeLinecap="round" />
      {[[16, 20, 1, 1], [144, 20, -1, 1], [16, 180, 1, -1], [144, 180, -1, -1]].map(([x, y, sx, sy], i) => (
        <path key={i} d={`M ${x} ${y + sy * 14} L ${x} ${y} L ${x + sx * 14} ${y}`} fill="none" stroke="rgba(255,255,255,0.55)" strokeWidth="3" strokeLinecap="round" />
      ))}
    </svg>
  </div>
);

type BurstSize = 'sm' | 'md' | 'lg';

const BURSTS: Record<BurstSize, { x: number; d: number; s: number }[]> = {
  // phase end: a few small hearts pop out of the riding heart
  sm: [
    { x: -22, d: 0, s: 8 },
    { x: -8, d: 60, s: 10 },
    { x: 10, d: 30, s: 8 },
    { x: 24, d: 90, s: 10 },
  ],
  md: [
    { x: -92, d: 0, s: 18 },
    { x: -52, d: 120, s: 12 },
    { x: -16, d: 40, s: 22 },
    { x: 24, d: 180, s: 14 },
    { x: 60, d: 80, s: 20 },
    { x: 96, d: 220, s: 12 },
  ],
  // the finish line: a bigger shower
  lg: [
    { x: -130, d: 0, s: 16 },
    { x: -104, d: 140, s: 22 },
    { x: -76, d: 60, s: 12 },
    { x: -48, d: 200, s: 26 },
    { x: -22, d: 100, s: 14 },
    { x: 4, d: 20, s: 30 },
    { x: 30, d: 160, s: 16 },
    { x: 56, d: 80, s: 24 },
    { x: 82, d: 240, s: 12 },
    { x: 108, d: 40, s: 20 },
    { x: 134, d: 180, s: 16 },
    { x: 0, d: 300, s: 18 },
  ],
};

/** Hearts that drift up once - a milestone flourish. Opacity/transform only. */
export const HeartsBurst = ({ size = 'md' }: { size?: BurstSize }) => (
  <div className="ob-burst" data-size={size} aria-hidden="true">
    {BURSTS[size].map((h, i) => (
      <Heart
        key={i}
        className="ob-burst-heart"
        style={{ ['--x' as string]: `${h.x}px`, animationDelay: `${h.d}ms`, width: h.s, height: h.s }}
        fill="url(#ob-heart-grad)"
        stroke="none"
      />
    ))}
  </div>
);

/**
 * A small, gently floating hero for each screen so every step looks like
 * something new (not one repeated form). Brand gradient, three hue accents by
 * phase. Pure CSS motion; stops under reduced motion.
 */
const HERO_ICONS = {
  account: Mail,
  you: User,
  looking: Heart,
  location: MapPin,
  work: Briefcase,
  signs: Star,
  photos: Camera,
  bio: PenLine,
  prompts: MessageCircleHeart,
  about: UserRound,
  details: Ruler,
  lifestyle: Coffee,
  interests: Sparkles,
  values: Gem,
  music: Music2,
  love: HeartHandshake,
} as const;

export type HeroKind = keyof typeof HERO_ICONS;

export const StepHero = ({ kind, phase }: { kind: HeroKind; phase: 1 | 2 | 3 | 5 }) => {
  const Icon = HERO_ICONS[kind];
  return (
    <div className="ob-hero" data-phase={phase} aria-hidden="true">
      <span className="ob-hero-ring" />
      <span className="ob-hero-core">
        <Icon />
      </span>
      <Sparkles className="ob-hero-spark ob-hero-spark-a" />
      <Sparkles className="ob-hero-spark ob-hero-spark-b" />
    </div>
  );
};

const DRIFT = [
  { x: 8, d: 0, s: 18, t: 5.2 },
  { x: 22, d: 1.4, s: 26, t: 6.4 },
  { x: 36, d: 0.6, s: 14, t: 5.6 },
  { x: 50, d: 2.2, s: 30, t: 6.8 },
  { x: 64, d: 0.9, s: 16, t: 5.4 },
  { x: 78, d: 1.8, s: 24, t: 6.2 },
  { x: 90, d: 0.3, s: 14, t: 5.8 },
];

/** Soft hearts drifting up behind the "You're in!" moment. Opacity/transform only. */
export const DriftingHearts = () => (
  <div className="ob-drift" aria-hidden="true">
    {DRIFT.map((h, i) => (
      <Heart
        key={i}
        className="ob-drift-heart"
        style={{ left: `${h.x}%`, width: h.s, height: h.s, animationDelay: `${h.d}s`, animationDuration: `${h.t}s` }}
        fill="url(#ob-heart-grad)"
        stroke="none"
      />
    ))}
  </div>
);

/** Shared gradient used to fill hearts (defined once, referenced by id). */
export const HeartDefs = () => (
  <svg width="0" height="0" aria-hidden="true" focusable="false" style={{ position: 'absolute' }}>
    <defs>
      <linearGradient id="ob-heart-grad" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0" stopColor="hsl(var(--dl-brand-from, 330 81% 60%))" />
        <stop offset="1" stopColor="hsl(var(--dl-brand-to, 271 81% 56%))" />
      </linearGradient>
    </defs>
  </svg>
);

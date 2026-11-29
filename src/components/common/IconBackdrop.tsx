import React from 'react';
import { Heart, MessageCircle, Sparkles, Star, Smile, Flame } from 'lucide-react';
import './iconBackdrop.css';

type Icon = React.ComponentType<{ className?: string }>;

/**
 * Faint icons drifting behind an empty page (Liked, Chat) - the same living background as the DripCheck info
 * cards: one big outlined icon that drifts and breathes, plus a handful of small icons each wandering on its
 * own loop.
 * Purely decorative (aria-hidden, no pointer events). transform/opacity only; fewer icons on weaker phones;
 * still under reduced motion.
 */
const ITEMS: Array<{ icon: Icon; x: string; y: string; size: number; dx: string; dy: string; rot: string; dur: string; delay: string; op: number }> = [
  { icon: Heart, x: '8%', y: '12%', size: 30, dx: '34px', dy: '-40px', rot: '28deg', dur: '2.2s', delay: '-1s', op: 0.18 },
  { icon: Sparkles, x: '80%', y: '10%', size: 22, dx: '-30px', dy: '36px', rot: '-32deg', dur: '2.5s', delay: '-2s', op: 0.17 },
  { icon: Star, x: '84%', y: '50%', size: 26, dx: '-36px', dy: '-32px', rot: '26deg', dur: '2.8s', delay: '-1.6s', op: 0.15 },
  { icon: Smile, x: '6%', y: '56%', size: 26, dx: '38px', dy: '30px', rot: '-28deg', dur: '2.4s', delay: '-0.8s', op: 0.16 },
  { icon: Flame, x: '22%', y: '84%', size: 22, dx: '30px', dy: '-34px', rot: '-34deg', dur: '2s', delay: '-1.4s', op: 0.15 },
  { icon: MessageCircle, x: '70%', y: '80%', size: 28, dx: '-32px', dy: '-38px', rot: '30deg', dur: '2.6s', delay: '-0.5s', op: 0.16 },
];

export const IconBackdrop = ({ watermark: Watermark = Heart }: { watermark?: Icon }) => (
  <div className="dl-backdrop" aria-hidden="true">
    <div className="dl-backdrop-mark"><Watermark /></div>
    {ITEMS.map(({ icon: I, ...d }, i) => (
      <span
        key={i}
        className="dl-backdrop-item"
        style={{ left: d.x, top: d.y, width: d.size, height: d.size, '--dx': d.dx, '--dy': d.dy, '--rot': d.rot, '--dur': d.dur, '--delay': d.delay, '--op': d.op } as React.CSSProperties}
      >
        <I />
      </span>
    ))}
  </div>
);

export default IconBackdrop;

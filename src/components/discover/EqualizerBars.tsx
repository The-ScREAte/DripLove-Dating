import React from 'react';

interface EqualizerBarsProps {
  animate?: boolean;
  className?: string;
  /** 'pink' on dark glass, 'white' inside the pink gradient orb. */
  tone?: 'pink' | 'white';
}

// Three-bar equalizer glyph used everywhere a music badge would otherwise
// show a 🎵 note - bars bounce (via the .eq-bar keyframes in index.css) only
// when `animate` is true (i.e. actually playing); otherwise they sit static
// at resting heights.
const EqualizerBars = ({ animate = false, className = '', tone = 'pink' }: EqualizerBarsProps) => {
  const bar = `${animate ? 'eq-bar' : ''} w-[2px] h-full ${tone === 'white' ? 'bg-white' : 'bg-pink-400'} rounded-full`;
  return (
    <span className={`flex items-end gap-[1.5px] h-2.5 ${className}`} aria-hidden="true">
      <span className={bar} style={!animate ? { transform: 'scaleY(0.4)' } : undefined} />
      <span className={bar} style={!animate ? { transform: 'scaleY(0.9)' } : undefined} />
      <span className={bar} style={!animate ? { transform: 'scaleY(0.6)' } : undefined} />
    </span>
  );
};

export default EqualizerBars;

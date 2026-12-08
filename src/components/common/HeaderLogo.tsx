import React, { useRef } from 'react';
import { useLogoWave } from '@/hooks/useLogoWave';

/** The DripLove heart in the app header. Gives a little wave now and then (see useLogoWave). */
const HeaderLogo: React.FC = () => {
  const ref = useRef<HTMLImageElement>(null);
  useLogoWave(ref);
  return (
    <img
      ref={ref}
      className="dl-logo-wave"
      src="/driplove-heart.webp"
      alt="DripLove"
      width={256}
      height={226}
      decoding="async"
      onError={(e) => {
        const img = e.currentTarget;
        if (!img.src.endsWith('.png')) img.src = '/driplove-heart.png';
      }}
      style={{ height: 'clamp(40px, 12vw, 50px)', width: 'auto', filter: 'drop-shadow(0 1px 3px rgba(0,0,0,0.35))' }}
    />
  );
};

export default React.memo(HeaderLogo);

import React, { useRef } from 'react';
import { useLogoWave } from '@/hooks/useLogoWave';

/** The DripLove wordmark in the app header. Gives a little wave now and then (see useLogoWave). */
const HeaderLogo: React.FC = () => {
  const ref = useRef<HTMLImageElement>(null);
  useLogoWave(ref);
  return (
    <img
      ref={ref}
      className="dl-logo-wave"
      src="/driplove-logo.webp"
      alt="DripLove Logo"
      loading="lazy"
      decoding="async"
      style={{ height: 'clamp(30px, 9vw, 40px)', filter: 'drop-shadow(0 1px 3px rgba(0,0,0,0.35))' }}
    />
  );
};

export default React.memo(HeaderLogo);

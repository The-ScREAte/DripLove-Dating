import React, { useCallback, useState } from 'react';
import { haptic } from '@/lib/feel';
import { MusicPlayerSheet } from './MusicPlayerSheet';

/**
 * State + element for opening the shared player from any control: `show()` opens it (with a light haptic), `sheet`
 * is rendered once next to the control. The sheet is a portal, so where it sits in the markup does not matter.
 */
export const useMusicPlayer = (link: string, label?: string) => {
  const [open, setOpen] = useState(false);
  const show = useCallback(() => {
    haptic('light');
    setOpen(true);
  }, []);
  const sheet: React.ReactNode = <MusicPlayerSheet open={open} onOpenChange={setOpen} link={link} label={label} />;
  return { open, show, sheet };
};

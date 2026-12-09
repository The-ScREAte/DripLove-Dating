import React from 'react';
import { MusicChip } from '../music/MusicChip';

interface MusicLinkBadgeProps {
  link: string;
  label?: string;
  // Kept so existing imports still type-check. 'circle' was the standalone 24px badge in the preview row and 'inline'
  // the 10px glyph inside a Favorites chip; both are now the one labelled MusicChip (a real 44px tap target that says
  // what it plays), so the value no longer changes anything.
  variant?: 'circle' | 'inline';
}

// Thin wrapper over the shared music chip (src/components/music): opens the shared player sheet on tap instead of
// navigating away. The profile surfaces use MusicChip directly; this stays for anything that still imports the badge.
const MusicLinkBadge = ({ link, label }: MusicLinkBadgeProps) => <MusicChip link={link} label={label} />;

export default MusicLinkBadge;

import React from 'react';
import { MusicPlayerSheet } from './music/MusicPlayerSheet';

interface MusicPlayerModalProps {
  link: string;
  label?: string;
  onClose: () => void;
}

// In-app music playback now lives in ONE place: the shared MusicPlayerSheet (src/components/music) - a bottom sheet
// with the real Spotify controller (true play/pause state), plain embeds for YouTube / SoundCloud / Apple Music /
// Deezer / Audiomack / TIDAL, load-failure states and an "Open in ..." way out.
// This stays as a thin alias for anything that still mounts a modal for a link: it is open while it is mounted.
const MusicPlayerModal = ({ link, label, onClose }: MusicPlayerModalProps) => (
  <MusicPlayerSheet
    open
    onOpenChange={(open) => {
      if (!open) onClose();
    }}
    link={link}
    label={label}
  />
);

export default MusicPlayerModal;

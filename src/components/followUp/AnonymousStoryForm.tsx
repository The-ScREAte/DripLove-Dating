import React, { useRef } from 'react';
import { ImagePlus, Loader2, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { MAX_STORY_MEDIA } from '@/services/followUps';
import { STORY_NOTE_MAX } from './followUpModel';

type Tr = (key: string, fallback: string) => string;

/** One photo / video the member added (optional): a local preview while it uploads, then its stored path. */
export interface StoryTile {
  key: string;
  preview: string;
  kind: 'image' | 'video';
  uploading: boolean;
  failed?: boolean;
}

/**
 * The whole success-story step, ONE sheet: a title, one text box, optional photos, "Share anonymously" and a quiet
 * "No thanks". It is shared anonymously (no name), photos are optional, and tapping Share is the consent.
 */
export const AnonymousStoryForm = ({
  tr,
  value,
  onChange,
  onFocus,
  onShare,
  onSkip,
  busy,
  tiles = [],
  onAddFiles,
  onRemoveTile,
  errorBox,
}: {
  tr: Tr;
  value: string;
  onChange: (v: string) => void;
  onFocus?: (e: React.FocusEvent<HTMLElement>) => void;
  onShare: () => void;
  onSkip: () => void;
  busy: string | null;
  tiles?: StoryTile[];
  onAddFiles?: (files: FileList | null) => void;
  onRemoveTile?: (key: string) => void;
  errorBox?: React.ReactNode;
}) => {
  const fileRef = useRef<HTMLInputElement>(null);
  const uploading = tiles.some((t) => t.uploading);
  const hasPhoto = tiles.some((t) => !t.uploading && !t.failed);
  const canShare = (!!value.trim() || hasPhoto) && !uploading && !busy;
  return (
    <div className="fu-body">
      <div className="pr-10">
        <h2 className="fu-title">{tr('followUp.story.askShort', 'Inspire someone with your story?')}</h2>
        <p className="fu-sub mt-1">{tr('followUp.story.askSubOne', 'Shared anonymously after our team reviews it.')}</p>
      </div>

      <div className="fu-field">
        <label className="sr-only" htmlFor="fu-story-note">{tr('followUp.story.titleShort', 'Your story')}</label>
        <textarea
          id="fu-story-note"
          className="fu-textarea"
          onFocus={onFocus}
          maxLength={STORY_NOTE_MAX}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          dir="auto"
          placeholder={tr('followUp.story.notePhShort', 'How it started, your first date, what made it special…')}
        />
      </div>

      <div className="fu-field">
        <div className="fu-media">
          {tiles.map((m) => (
            <div key={m.key} className="fu-thumb">
              {m.kind === 'video' ? <video src={m.preview} muted playsInline /> : <img src={m.preview} alt="" />}
              {m.uploading ? (
                <div className="fu-thumb-busy"><Loader2 className="h-4 w-4 animate-spin" aria-label={tr('followUp.story.uploading', 'Uploading')} /></div>
              ) : null}
              {m.failed ? <div className="fu-thumb-busy text-[10px] text-red-200">{tr('followUp.story.failed', 'Failed')}</div> : null}
              <button type="button" className="fu-thumb-remove dl-focus" aria-label={tr('followUp.story.remove', 'Remove')} onClick={() => onRemoveTile?.(m.key)}>
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          ))}
          {tiles.length < MAX_STORY_MEDIA ? (
            <button type="button" className="fu-add dl-focus" onClick={() => fileRef.current?.click()}>
              <ImagePlus className="h-4 w-4" aria-hidden="true" />
              {tr('followUp.story.addPhotos', 'Add photos')}
            </button>
          ) : null}
        </div>
        <input
          ref={fileRef}
          type="file"
          accept="image/*,video/*"
          multiple
          hidden
          onChange={(e) => {
            onAddFiles?.(e.target.files);
            e.target.value = '';
          }}
        />
        <span className="fu-note-line">{tr('followUp.story.photosNote', 'Photos are optional. Only add photos of yourself.')}</span>
      </div>

      {errorBox}
      <div className="flex flex-col gap-1">
        <Button variant="primary" size="md" className="w-full" disabled={!canShare} onClick={onShare}>
          {busy === 'share' || uploading ? <Loader2 className="animate-spin" aria-hidden="true" /> : null}
          {uploading ? tr('followUp.story.uploading', 'Uploading') : tr('followUp.story.shareAnon', 'Share anonymously')}
        </Button>
        <Button variant="quiet" size="sm" className="w-full text-white/60" disabled={busy === 'share'} onClick={onSkip}>
          {tr('followUp.story.noThanks', 'No thanks')}
        </Button>
      </div>
    </div>
  );
};

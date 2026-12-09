import React, { useEffect, useRef, useState } from 'react';
import { Check, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Sheet, SheetClose, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet';
import { useBackClose } from '@/utils/backStack';
import {
  PROMPT_CATEGORIES,
  promptCategoryLabel,
  promptQuestion,
  promptsInCategory,
  getPromptDef,
  type PromptCategoryId,
} from '@/constants/prompts';

interface PromptPickerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Prompts already on the profile (shown ticked and not pickable). */
  usedIds: readonly string[];
  /** The prompt being swapped, if any: it opens on its own category and stays pickable as "this one". */
  changingId?: string | null;
  onPick: (id: string) => void;
}

/**
 * Bottom sheet with the whole prompt library, one category at a time. Used by the Profile editor and the
 * sign-up flow, so both feel the same. Picking a prompt closes the sheet; nothing else can be tapped by accident.
 */
const PromptPicker = ({ open, onOpenChange, usedIds, changingId = null, onPick }: PromptPickerProps) => {
  const { t } = useTranslation();
  const tr = (key: string, fallback: string) => t(key, fallback);
  // null = the default: the changing prompt's own category, else the first one (reset every time the sheet closes)
  const [chosen, setChosen] = useState<PromptCategoryId | null>(null);
  const category: PromptCategoryId = chosen ?? (changingId ? getPromptDef(changingId)?.category : undefined) ?? 'me';
  const setCategory = (c: PromptCategoryId) => setChosen(c);
  const listRef = useRef<HTMLDivElement>(null);

  useBackClose(open, () => onOpenChange(false), { escape: false });

  useEffect(() => {
    listRef.current?.scrollTo({ top: 0 });
  }, [category]);

  const prompts = promptsInCategory(category);

  return (
    <Sheet
      open={open}
      onOpenChange={(o) => {
        if (!o) setChosen(null);
        onOpenChange(o);
      }}
    >
      <SheetContent
        side="bottom"
        className="flex max-h-[88dvh] flex-col gap-0 border-white/10 p-0 text-white sm:mx-auto sm:max-w-lg [&>button:last-child]:hidden"
        style={{ background: '#14141a' }}
        // the editor puts the cursor in the new answer box itself; the sheet must not hand focus back to a button
        onCloseAutoFocus={(e) => e.preventDefault()}
      >
        <div className="flex items-center justify-between gap-3 px-5 pb-2 pt-4">
          <div className="min-w-0">
            <SheetTitle className="text-lg font-semibold leading-tight text-white">
              {t('prompts.pickerTitle', 'Choose a prompt')}
            </SheetTitle>
            <SheetDescription className="mt-0.5 text-[13px] leading-snug text-white/60">
              {t('prompts.pickerHint', 'Tap one, then answer it in your own words.')}
            </SheetDescription>
          </div>
          <SheetClose asChild>
            <button
              type="button"
              aria-label={t('common.close', 'Close')}
              className="dl-focus -mr-2 flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-white/70 active:bg-white/10"
            >
              <X className="h-5 w-5" aria-hidden="true" />
            </button>
          </SheetClose>
        </div>

        <div
          role="tablist"
          aria-label={t('prompts.categoriesLabel', 'Prompt categories')}
          className="scrollbar-hide flex shrink-0 gap-2 overflow-x-auto px-5 pb-3 pt-1"
        >
          {PROMPT_CATEGORIES.map((c) => {
            const on = c.id === category;
            return (
              <button
                key={c.id}
                type="button"
                role="tab"
                aria-selected={on}
                onClick={() => setCategory(c.id)}
                className={`dl-focus inline-flex h-10 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-3.5 text-sm font-medium transition-colors active:scale-[0.97] ${
                  on ? 'border-transparent bg-brand-gradient text-white' : 'border-white/15 bg-white/[0.04] text-white/80'
                }`}
              >
                <span aria-hidden="true">{c.emoji}</span>
                {promptCategoryLabel(c.id, tr)}
              </button>
            );
          })}
        </div>

        <div
          ref={listRef}
          role="tabpanel"
          className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pb-[max(1rem,env(safe-area-inset-bottom))]"
        >
          <ul className="space-y-1.5 pb-2">
            {prompts.map((p) => {
              const used = usedIds.includes(p.id) && p.id !== changingId;
              const current = p.id === changingId;
              return (
                <li key={p.id}>
                  <button
                    type="button"
                    disabled={used}
                    aria-current={current ? 'true' : undefined}
                    onClick={() => {
                      onPick(p.id);
                      onOpenChange(false);
                    }}
                    className={`dl-focus flex min-h-[52px] w-full items-center justify-between gap-3 rounded-2xl border px-4 py-3 text-left text-[15px] leading-snug transition-colors active:scale-[0.99] ${
                      used
                        ? 'border-white/5 bg-white/[0.02] text-white/35'
                        : current
                          ? 'border-pink-400/50 bg-pink-500/10 text-white'
                          : 'border-white/10 bg-white/[0.04] text-white active:bg-white/10'
                    }`}
                  >
                    <span dir="auto" className="min-w-0 flex-1 break-words">
                      {promptQuestion(p.id, tr)}
                    </span>
                    {(used || current) && (
                      <span className="flex shrink-0 items-center gap-1 text-xs font-medium text-white/55">
                        <Check className="h-4 w-4" aria-hidden="true" />
                        {used ? t('prompts.alreadyAdded', 'Added') : null}
                      </span>
                    )}
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      </SheetContent>
    </Sheet>
  );
};

export default PromptPicker;

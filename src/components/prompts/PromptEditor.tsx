import React, { useEffect, useRef, useState } from 'react';
import { Plus, RefreshCw, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import {
  MAX_PROMPTS,
  MAX_PROMPT_ANSWER,
  MIN_PROMPT_ANSWER,
  promptQuestion,
  replacePromptId,
  sanitizePromptAnswer,
  type PromptAnswer,
} from '@/constants/prompts';
import PromptPicker from './PromptPicker';

interface PromptEditorProps {
  /** The drafts, in order (an answer may still be empty while the person types). */
  answers: PromptAnswer[];
  onChange: (next: PromptAnswer[]) => void;
  /** Profile view mode: just the questions and answers. */
  readOnly?: boolean;
  max?: number;
}

const cardClass = 'rounded-2xl border border-white/10 bg-white/[0.04] p-3.5';
const iconBtn =
  'dl-focus flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-white/60 transition-colors active:bg-white/10 active:text-white';

/**
 * The prompts a person has picked, each as a card: the question on top, a short answer to write below.
 * "Add a prompt" opens the picker; a card can be swapped for another prompt or removed. The same editor is used
 * by the Profile tab and the sign-up flow, so there is one way to do it.
 */
const PromptEditor = ({ answers, onChange, readOnly = false, max = MAX_PROMPTS }: PromptEditorProps) => {
  const { t } = useTranslation();
  const tr = (key: string, fallback: string) => t(key, fallback);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [changingId, setChangingId] = useState<string | null>(null);
  const areaRefs = useRef(new Map<string, HTMLTextAreaElement>());
  // The prompt that was just added: once the sheet has closed, bring its answer box on screen and put the cursor in it.
  const pendingFocus = useRef<string | null>(null);
  const focusTimer = useRef<number | null>(null);

  useEffect(() => {
    const id = pendingFocus.current;
    if (!id) return;
    pendingFocus.current = null;
    focusTimer.current = window.setTimeout(() => {
      const el = areaRefs.current.get(id);
      if (!el) return;
      el.focus({ preventScroll: true });
      el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }, 340);
  }, [answers]);
  useEffect(() => () => { if (focusTimer.current !== null) window.clearTimeout(focusTimer.current); }, []);

  if (readOnly) {
    if (answers.length === 0) {
      return <p className="text-sm text-white/60">{t('prompts.empty', 'No prompts yet. Add one so people have something to reply to.')}</p>;
    }
    return (
      <ul className="space-y-2.5">
        {answers.map((a) => (
          <li key={a.id} className={cardClass}>
            <p dir="auto" className="text-[11.5px] font-medium uppercase tracking-[0.1em] text-white/50">
              {promptQuestion(a.id, tr)}
            </p>
            <p dir="auto" className="mt-1 whitespace-pre-line break-words text-[15px] leading-snug text-white/90">
              {a.answer}
            </p>
          </li>
        ))}
      </ul>
    );
  }

  const used = answers.map((a) => a.id);
  const full = answers.length >= max;

  const openPicker = (id: string | null) => {
    setChangingId(id);
    setPickerOpen(true);
  };

  const onPick = (id: string) => {
    if (changingId) {
      onChange(replacePromptId(answers, changingId, id));
    } else if (!answers.some((a) => a.id === id) && answers.length < max) {
      pendingFocus.current = id;
      onChange([...answers, { id, answer: '' }]);
    }
  };

  const setAnswer = (id: string, raw: string) =>
    onChange(answers.map((a) => (a.id === id ? { id, answer: sanitizePromptAnswer(raw) } : a)));

  return (
    <div className="space-y-3">
      <div className="flex items-baseline justify-between gap-3">
        <p className="text-sm text-white/60">
          {t('prompts.hint', { max, defaultValue: 'Pick up to {{max}} and answer in your own words. They show on your profile and give people something to reply to.' })}
        </p>
      </div>

      {answers.length > 0 && (
        <ul className="space-y-2.5">
          {answers.map((a) => {
            const empty = a.answer.trim().length < MIN_PROMPT_ANSWER;
            const inputId = `prompt-answer-${a.id}`;
            return (
              <li key={a.id} className={cardClass}>
                <div className="flex items-start justify-between gap-2">
                  <label htmlFor={inputId} dir="auto" className="min-w-0 flex-1 pt-1.5 text-[15px] font-semibold leading-snug text-white">
                    {promptQuestion(a.id, tr)}
                  </label>
                  <div className="-mr-2 -mt-1.5 flex shrink-0">
                    <button
                      type="button"
                      className={iconBtn}
                      onClick={() => openPicker(a.id)}
                      aria-label={t('prompts.changeLabel', 'Change this prompt')}
                    >
                      <RefreshCw className="h-[18px] w-[18px]" aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      className={iconBtn}
                      onClick={() => onChange(answers.filter((x) => x.id !== a.id))}
                      aria-label={t('prompts.removeLabel', 'Remove this prompt')}
                    >
                      <Trash2 className="h-[18px] w-[18px]" aria-hidden="true" />
                    </button>
                  </div>
                </div>
                <textarea
                  id={inputId}
                  ref={(el) => {
                    if (el) areaRefs.current.set(a.id, el);
                    else areaRefs.current.delete(a.id);
                  }}
                  dir="auto"
                  rows={3}
                  value={a.answer}
                  maxLength={MAX_PROMPT_ANSWER}
                  enterKeyHint="done"
                  autoComplete="off"
                  autoCorrect="on"
                  spellCheck
                  placeholder={t('prompts.answerPlaceholder', 'Write your answer')}
                  aria-describedby={`${inputId}-count`}
                  onChange={(e) => setAnswer(a.id, e.target.value)}
                  onKeyDown={(e) => {
                    // One short paragraph: Enter finishes the answer instead of adding a line.
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      e.currentTarget.blur();
                    }
                  }}
                  className="mt-2 block min-h-[84px] w-full resize-none rounded-xl border border-white/15 bg-black/30 px-3 py-2.5 text-base leading-snug text-white placeholder:text-white/35 focus-visible:border-pink-400/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-pink-500/30"
                />
                <div id={`${inputId}-count`} className="mt-1.5 flex min-h-[1rem] items-center justify-between gap-3 text-xs">
                  <span className="text-amber-300/80" aria-live="polite">
                    {empty ? t('prompts.needsAnswer', "Add an answer or this prompt won't be saved.") : null}
                  </span>
                  <span className="shrink-0 tabular-nums text-white/45">
                    {a.answer.length} / {MAX_PROMPT_ANSWER}
                  </span>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {full ? (
        <p className="text-xs text-white/55">{t('prompts.limit', { max, defaultValue: "That's {{max}} prompts. Remove one to add another." })}</p>
      ) : (
        <button
          type="button"
          onClick={() => openPicker(null)}
          className="dl-focus flex min-h-[52px] w-full items-center justify-center gap-2 rounded-2xl border border-dashed border-pink-400/50 bg-pink-500/[0.06] px-4 text-[15px] font-semibold text-pink-100 transition-colors active:scale-[0.99] active:bg-pink-500/15"
        >
          <Plus className="h-5 w-5" aria-hidden="true" />
          {answers.length === 0 ? t('prompts.add', 'Add a prompt') : t('prompts.addAnother', 'Add another prompt')}
        </button>
      )}

      <p className="text-xs tabular-nums text-white/45" aria-live="polite">
        {t('prompts.chosen', { count: answers.length, max, defaultValue: '{{count}} of {{max}} chosen' })}
      </p>

      <PromptPicker
        open={pickerOpen}
        onOpenChange={(o) => {
          setPickerOpen(o);
          if (!o) setChangingId(null);
        }}
        usedIds={used}
        changingId={changingId}
        onPick={onPick}
      />
    </div>
  );
};

export default PromptEditor;

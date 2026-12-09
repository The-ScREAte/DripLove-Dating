import React, { useEffect, useReducer, useRef, useState } from 'react';
import { Check, Copy, PenLine, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useAllowScreenshots } from '@/hooks/useAllowScreenshots';
import { GameShell, EndActions, IntroCard } from '@/components/games/GameShell';
import { FreshNote } from '@/components/games/GameParts';
import { revealAnswer, revealResult } from '@/components/games/gameFeel';
import { loadSeen, saveSeen, seeded } from '@/games/random';
import {
  ROUND_SIZE, SETS, TIPS, buildRoundFromSeen, checkLine, formatPrompt, rateScore,
  type LineCheck, type RoundItem,
} from '@/games/twoTruths';

const GAME = 'two-truths';

type State =
  | { phase: 'intro' }
  | { phase: 'play'; round: RoundItem[]; index: number; guess: number | null; correct: number; tipOffset: number; fresh: boolean }
  | { phase: 'result'; correct: number; total: number }
  | { phase: 'write'; correct: number; total: number; seed: number };

type Action =
  | { type: 'start'; round: RoundItem[]; tipOffset: number; fresh: boolean }
  | { type: 'guess'; choice: number }
  | { type: 'next' }
  | { type: 'write'; seed: number }
  | { type: 'results' };

/** A new round of profiles the player has not seen yet; what was shown is saved so it does not come back too soon. */
const newRound = () => {
  const draw = buildRoundFromSeen(loadSeen(GAME, SETS.map((x) => x.id)));
  saveSeen(GAME, draw.seen);
  return { round: draw.round, tipOffset: Math.floor(Math.random() * TIPS.length), fresh: draw.fresh };
};

const reducer = (state: State, action: Action): State => {
  switch (action.type) {
    case 'start':
      return { phase: 'play', round: action.round, index: 0, guess: null, correct: 0, tipOffset: action.tipOffset, fresh: action.fresh };
    case 'guess': {
      if (state.phase !== 'play' || state.guess !== null) return state;
      const item = state.round[state.index];
      if (!item) return state;
      return { ...state, guess: action.choice, correct: state.correct + (action.choice === item.lieIndex ? 1 : 0) };
    }
    case 'next':
      if (state.phase !== 'play' || state.guess === null) return state;
      if (state.index + 1 >= state.round.length) return { phase: 'result', correct: state.correct, total: state.round.length };
      return { ...state, index: state.index + 1, guess: null };
    case 'write':
      if (state.phase !== 'result') return state;
      return { phase: 'write', correct: state.correct, total: state.total, seed: action.seed };
    case 'results':
      if (state.phase !== 'write') return state;
      return { phase: 'result', correct: state.correct, total: state.total };
    default:
      return state;
  }
};

const LETTERS = ['A', 'B', 'C'];

const CheckChip = ({ check }: { check: LineCheck }) => {
  const tone = check.score === 3 ? 'bg-emerald-500/15 text-emerald-300' : check.score === 2 ? 'bg-amber-400/15 text-amber-200' : 'bg-white/10 text-gray-300';
  return <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold ${tone}`}>{check.label}</span>;
};

const Writer = ({ seed, onBack, onPlayAgain }: { seed: number; onBack: () => void; onPlayAgain: () => void }) => {
  const [lines, setLines] = useState(['', '', '']);
  const [copied, setCopied] = useState(false);
  const checks = lines.map(checkLine);
  const ready = checks.every((c) => c.score >= 2);
  const preview = formatPrompt([lines[0], lines[1]], lines[2], seeded(seed));
  const canCopy = typeof navigator !== 'undefined' && !!navigator.clipboard?.writeText;
  const labels = ['Truth #1', 'Truth #2', 'Your lie'];
  const placeholders = ['e.g. I once got lost in Accra and ended up at a wedding', 'e.g. I\'ve read 30 books this year', 'e.g. I can juggle five oranges'];

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(preview);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  return (
    <div className="dl-rise">
      <h2 className="text-xl font-bold text-white">Write your own</h2>
      <p className="mt-1 mb-4 text-sm text-gray-400">A great prompt is specific, short and makes people want to ask "wait, how?". Nothing here is saved or posted.</p>
      <div className="space-y-4">
        {lines.map((value, i) => (
          <div key={labels[i]} className="rounded-card border border-white/10 bg-surface p-3.5">
            <div className="flex items-center justify-between gap-2 mb-2">
              <label htmlFor={`tt-line-${i}`} className={`text-sm font-semibold ${i === 2 ? 'text-pink-300' : 'text-white'}`}>{labels[i]}</label>
              {value.trim() ? <CheckChip check={checks[i]} /> : null}
            </div>
            <textarea
              id={`tt-line-${i}`}
              rows={2}
              maxLength={140}
              value={value}
              placeholder={placeholders[i]}
              onChange={(e) => { const v = e.target.value; setCopied(false); setLines((prev) => prev.map((p, j) => (j === i ? v : p))); }}
              className="block w-full resize-none rounded-xl border border-white/10 bg-black/50 px-3 py-2.5 text-base text-white placeholder:text-gray-500 focus:border-pink-500/70 focus:outline-none"
            />
            <p className="mt-1.5 min-h-[18px] text-xs text-gray-400">{value.trim() ? checks[i].tips[0] ?? 'Nice. That one invites a question.' : ''}</p>
          </div>
        ))}
      </div>

      <div className="mt-5 rounded-card border border-pink-500/30 bg-pink-500/[0.06] p-4">
        <p className="text-xs font-semibold uppercase tracking-wider text-pink-300 mb-2">Preview</p>
        <p className="whitespace-pre-line text-[15px] leading-relaxed text-white">{preview}</p>
        <p className="mt-2 text-xs text-gray-400">{ready ? 'Looks great. Add it to your profile as a prompt.' : 'Fill in all three, then tweak until each says Good start or Great.'}</p>
        {canCopy && (
          <Button variant="soft" size="md" className="mt-3 w-full" onClick={copy} disabled={!lines.every((l) => l.trim())}>
            {copied ? <><Check /> Copied</> : <><Copy /> Copy text</>}
          </Button>
        )}
      </div>

      <div className="mt-5 flex flex-col min-[360px]:flex-row gap-3">
        <Button variant="primary" size="lg" className="flex-1 px-4" onClick={onPlayAgain}>Play again</Button>
        <Button variant="line" size="lg" className="flex-1 px-4 text-white" onClick={onBack}>Back to score</Button>
      </div>
    </div>
  );
};

/** The answer panel; brings itself (and its Next button) into view on small screens. */
const RevealPanel = ({ children }: { children: React.ReactNode }) => {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const reduce = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    ref.current?.scrollIntoView({ block: 'nearest', behavior: reduce ? 'auto' : 'smooth' });
  }, []);
  return <div ref={ref} className="dl-rise mt-4 scroll-mb-4 rounded-card border border-white/10 bg-surface p-4 text-sm text-white">{children}</div>;
};

const TwoTruths = () => {
  useAllowScreenshots();
  const [state, dispatch] = useReducer(reducer, { phase: 'intro' });
  useEffect(() => {
    if (state.phase === 'result') revealResult(state.total > 0 && state.correct / state.total >= 2 / 3);
  }, [state.phase]); // eslint-disable-line react-hooks/exhaustive-deps
  const start = () => dispatch({ type: 'start', ...newRound() });

  if (state.phase === 'intro') {
    return (
      <GameShell title="Two Truths & a Lie" screenKey="intro">
        <IntroCard
          emoji="🕵️"
          title="Spot the lie"
          lines={[
            `${ROUND_SIZE} profiles, each with two truths and one lie.`,
            'The clue is always in the bio. Read it like you would before messaging someone.',
            'Then write your own two truths and a lie for your profile.',
          ]}
        >
          <Button variant="primary" size="lg" className="w-full" onClick={start}>Start</Button>
        </IntroCard>
      </GameShell>
    );
  }

  if (state.phase === 'write') {
    return (
      <GameShell title="Two Truths & a Lie" status="Your prompt" screenKey="write">
        <Writer seed={state.seed} onBack={() => dispatch({ type: 'results' })} onPlayAgain={start} />
      </GameShell>
    );
  }

  if (state.phase === 'result') {
    const rating = rateScore(state.correct, state.total);
    return (
      <GameShell title="Two Truths & a Lie" status="Results" progress={1} progressClass="from-indigo-400 to-violet-600" screenKey="result">
        <section className="dl-rise rounded-card border border-white/10 bg-surface p-5 sm:p-6 text-center text-white shadow-dl-md">
          <div className="text-5xl mb-3" aria-hidden="true">{state.correct === state.total ? '🏆' : '🕵️'}</div>
          <h2 className="text-2xl font-bold">{rating.title}</h2>
          <p className="mt-2 text-gray-300 leading-relaxed">{rating.message}</p>
          <div className="my-5 rounded-xl border border-pink-500/20 bg-black/50 p-5">
            <div className="text-5xl font-extrabold tabular-nums">{state.correct}/{state.total}</div>
            <p className="mt-1 text-sm text-gray-400">lies spotted</p>
          </div>
          <Button variant="soft" size="lg" className="w-full mb-3" onClick={() => dispatch({ type: 'write', seed: Math.floor(Math.random() * 1e9) })}>
            <PenLine /> Write your own
          </Button>
          <EndActions onPlayAgain={start} />
        </section>
      </GameShell>
    );
  }

  const item = state.round[state.index];
  const answered = state.guess !== null;
  const right = state.guess === item.lieIndex;
  const tip = TIPS[(state.tipOffset + state.index) % TIPS.length];
  const isLast = state.index + 1 >= state.round.length;

  return (
    <GameShell
      title="Two Truths & a Lie"
      status={`${state.index + 1}/${state.round.length}`}
      progress={(state.index + (answered ? 1 : 0)) / state.round.length}
      progressClass="from-indigo-400 to-violet-600"
      screenKey={`play-${state.index}`}
    >
      {state.index === 0 && state.fresh && <FreshNote what="profile" />}
      <div key={item.set.id} className="dl-rise">
        <div className="rounded-card border border-white/10 bg-surface p-4 text-white">
          <div className="flex items-center gap-3">
            <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-indigo-400 to-violet-600 text-lg font-bold" aria-hidden="true">
              {item.set.name.charAt(0)}
            </div>
            <div className="min-w-0">
              <p className="font-semibold text-lg leading-tight">{item.set.name}, {item.set.age}</p>
              <p className="text-xs text-gray-400">Read the bio first</p>
            </div>
          </div>
          <p className="mt-3 rounded-xl bg-white/[0.05] px-3 py-2.5 text-[15px] leading-relaxed text-gray-100">{item.set.bio}</p>
        </div>

        <h2 className="mt-5 mb-3 text-center text-lg font-bold text-white">{answered ? (right ? 'You got it!' : 'Not quite') : 'Which one is the lie?'}</h2>

        <div className="space-y-2.5">
          {item.statements.map((text, i) => {
            const isLie = i === item.lieIndex;
            const chosen = state.guess === i;
            let tone = 'border-white/10 bg-white/[0.04] [@media(hover:hover)]:hover:border-violet-400/60 [@media(hover:hover)]:hover:bg-violet-500/10';
            if (answered) tone = isLie ? 'border-red-500/60 bg-red-500/10' : chosen ? 'border-white/20 bg-white/[0.04]' : 'border-emerald-500/40 bg-emerald-500/[0.07]';
            return (
              <button
                key={text}
                type="button"
                disabled={answered}
                onClick={() => { revealAnswer(i === item.lieIndex); dispatch({ type: 'guess', choice: i }); }}
                className={`flex w-full min-h-[60px] items-start gap-3 rounded-2xl border-2 px-3.5 py-3 text-left text-[15px] leading-relaxed text-white transition-[transform,border-color,background-color] [transition-duration:var(--dl-dur-fast)] [transition-timing-function:var(--dl-ease-out)] active:scale-[0.98] motion-reduce:transition-none disabled:active:scale-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400 ${tone}`}
              >
                <span className={`mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-bold ${answered ? (isLie ? 'bg-red-500 text-white' : 'bg-emerald-500/80 text-white') : 'bg-white/10 text-gray-200'}`}>
                  {answered ? (isLie ? <X className="h-3.5 w-3.5" /> : <Check className="h-3.5 w-3.5" />) : LETTERS[i]}
                </span>
                <span className="flex-1">
                  {text}
                  {answered && isLie && <span className="block text-xs font-semibold text-red-300 mt-0.5">The lie</span>}
                  {answered && chosen && !isLie && <span className="block text-xs font-semibold text-gray-400 mt-0.5">Your guess: actually true</span>}
                </span>
              </button>
            );
          })}
        </div>

        {answered && (
          <RevealPanel>
            <p className="text-gray-200 leading-relaxed"><span className="font-semibold text-violet-300">The clue: </span>{item.set.clue}</p>
            <p className="mt-3 font-semibold text-violet-300">A great follow-up to send</p>
            <p className="mt-1 rounded-xl bg-white/[0.06] border border-white/10 px-3 py-2.5 leading-relaxed">{item.set.followUp}</p>
            <p className="mt-3 text-xs text-gray-400 leading-relaxed">Tip: {tip}</p>
            <Button variant="primary" size="lg" className="mt-4 w-full" onClick={() => dispatch({ type: 'next' })}>
              {isLast ? 'See results' : 'Next profile'}
            </Button>
          </RevealPanel>
        )}
      </div>
    </GameShell>
  );
};

export default TwoTruths;

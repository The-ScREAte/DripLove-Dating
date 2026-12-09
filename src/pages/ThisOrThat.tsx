import React, { useEffect, useReducer } from 'react';
import { Undo2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useAllowScreenshots } from '@/hooks/useAllowScreenshots';
import { GameShell, EndActions, IntroCard } from '@/components/games/GameShell';
import { FreshNote } from '@/components/games/GameParts';
import { revealResult, tapSelect } from '@/components/games/gameFeel';
import { loadSeen, saveSeen } from '@/games/random';
import {
  AXES, AXIS_LABELS, PAIRS, ROUND_SIZE, buildRoundFromSeen, datingStyle,
  type Answer, type Choice, type RoundItem,
} from '@/games/thisOrThat';

const GAME = 'this-or-that';

type State =
  | { phase: 'intro' }
  | { phase: 'play'; round: RoundItem[]; index: number; answers: Answer[]; fresh: boolean }
  | { phase: 'result'; round: RoundItem[]; answers: Answer[] };

type Action = { type: 'start'; round: RoundItem[]; fresh: boolean } | { type: 'choose'; side: 1 | -1 } | { type: 'back' } | { type: 'intro' };

/** A new round of pairs the player has not seen yet; what was shown is saved so it does not come back too soon. */
const newRound = (): { round: RoundItem[]; fresh: boolean } => {
  const draw = buildRoundFromSeen(loadSeen(GAME, PAIRS.map((p) => p.id)));
  saveSeen(GAME, draw.seen);
  return { round: draw.round, fresh: draw.fresh };
};

const reducer = (state: State, action: Action): State => {
  switch (action.type) {
    case 'start':
      return { phase: 'play', round: action.round, index: 0, answers: [], fresh: action.fresh };
    case 'intro':
      return { phase: 'intro' };
    case 'choose': {
      if (state.phase !== 'play') return state;
      const item = state.round[state.index];
      if (!item) return state;
      const answers = [...state.answers.slice(0, state.index), { pairId: item.pair.id, side: action.side }];
      if (state.index + 1 >= state.round.length) return { phase: 'result', round: state.round, answers };
      return { ...state, index: state.index + 1, answers };
    }
    case 'back':
      if (state.phase !== 'play' || state.index === 0) return state;
      return { ...state, index: state.index - 1 };
    default:
      return state;
  }
};

const ChoiceTile = ({ choice, onPick, selected }: { choice: Choice; onPick: () => void; selected: boolean }) => (
  <button
    type="button"
    onClick={onPick}
    aria-pressed={selected}
    className={`group flex min-h-[132px] sm:min-h-[160px] flex-col items-center justify-center gap-2 rounded-2xl border-2 px-3 py-4 text-center transition-[transform,border-color,background-color] [transition-duration:var(--dl-dur-fast)] [transition-timing-function:var(--dl-ease-out)] active:scale-[0.97] motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-pink-500 ${
      selected ? 'border-pink-500 bg-pink-500/15' : 'border-white/10 bg-white/[0.04] [@media(hover:hover)]:hover:border-pink-500/60 [@media(hover:hover)]:hover:bg-pink-500/10'
    }`}
  >
    <span className="text-4xl sm:text-5xl leading-none" aria-hidden="true">{choice.emoji}</span>
    <span className="text-[15px] sm:text-base font-semibold text-white leading-snug">{choice.label}</span>
  </button>
);

const ThisOrThat = () => {
  useAllowScreenshots();
  const [state, dispatch] = useReducer(reducer, { phase: 'intro' });
  useEffect(() => {
    if (state.phase === 'result') revealResult(true);
  }, [state.phase]);

  if (state.phase === 'intro') {
    return (
      <GameShell title="This or That" screenKey="intro">
        <IntroCard
          emoji="💘"
          title="What's your dating style?"
          lines={[
            `${ROUND_SIZE} quick picks. Go with your gut.`,
            'Get your dating style, your ideal first date and an opener that fits you.',
            'Screenshot your card and share it, or use it to plan your next date.',
          ]}
        >
          <Button variant="primary" size="lg" className="w-full" onClick={() => dispatch({ type: 'start', ...newRound() })}>
            Start
          </Button>
        </IntroCard>
      </GameShell>
    );
  }

  if (state.phase === 'play') {
    const item = state.round[state.index];
    const [left, right] = item.plusFirst ? [item.pair.plus, item.pair.minus] : [item.pair.minus, item.pair.plus];
    const leftSide: 1 | -1 = item.plusFirst ? 1 : -1;
    const previous = state.answers[state.index];
    const picked = previous && previous.pairId === item.pair.id ? previous.side : null;
    return (
      <GameShell
        title="This or That"
        status={`${state.index + 1}/${state.round.length}`}
        progress={state.index / state.round.length}
        screenKey="play"
      >
        {state.index === 0 && state.fresh && <FreshNote what="pair" />}
        <div key={item.pair.id} className="dl-rise">
          <p className="text-center text-xs font-semibold uppercase tracking-wider text-pink-300 mb-1">{item.pair.prompt}</p>
          <h2 className="text-center text-xl font-bold text-white mb-5">This or that?</h2>
          <div className="relative grid grid-cols-2 gap-3">
            <ChoiceTile choice={left} selected={picked === leftSide} onPick={() => { tapSelect(); dispatch({ type: 'choose', side: leftSide }); }} />
            <ChoiceTile choice={right} selected={picked === -leftSide} onPick={() => { tapSelect(); dispatch({ type: 'choose', side: leftSide === 1 ? -1 : 1 }); }} />
            <span className="pointer-events-none absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-black border border-white/15 px-2 py-1 text-[11px] font-bold text-gray-300" aria-hidden="true">OR</span>
          </div>
        </div>
        <div className="mt-6 flex justify-center">
          <Button
            variant="quiet"
            size="md"
            className={`text-gray-300 transition-opacity ${state.index === 0 ? 'invisible' : ''}`}
            onClick={() => dispatch({ type: 'back' })}
            disabled={state.index === 0}
          >
            <Undo2 /> Change last answer
          </Button>
        </div>
      </GameShell>
    );
  }

  const result = datingStyle(state.answers, state.round.map((r) => r.pair));
  const picks = state.answers
    .map((a) => {
      const pair = state.round.find((r) => r.pair.id === a.pairId)?.pair;
      return pair ? (a.side === 1 ? pair.plus : pair.minus) : null;
    })
    .filter((c): c is Choice => !!c)
    .slice(0, 6);

  return (
    <GameShell title="This or That" status="Your result" progress={1} screenKey="result">
      <section className="dl-rise rounded-card p-[1.5px] bg-gradient-to-br from-pink-500 via-fuchsia-500 to-purple-600 shadow-dl-brand">
        <div className="rounded-card bg-neutral-950 p-5 sm:p-6 text-white">
          <p className="text-xs font-semibold uppercase tracking-wider text-pink-300">My dating style</p>
          <div className="mt-2 flex items-center gap-3">
            <span className="text-5xl leading-none" aria-hidden="true">{result.style.emoji}</span>
            <h2 className="text-2xl sm:text-3xl font-extrabold leading-tight">{result.style.name}</h2>
          </div>
          <p className="mt-3 text-[15px] text-gray-200 leading-relaxed">{result.style.summary}</p>

          <div className="mt-5 space-y-3.5">
            {AXES.map((axis) => {
              const a = result.axes[axis];
              const pct = Math.round(a.plusShare * 100);
              return (
                <div key={axis}>
                  <div className="flex justify-between text-xs font-medium text-gray-300 mb-1">
                    <span className={a.lean === 'minus' ? 'text-white font-semibold' : ''}>{AXIS_LABELS[axis].minus}</span>
                    <span className={a.lean === 'plus' ? 'text-white font-semibold' : ''}>{AXIS_LABELS[axis].plus}</span>
                  </div>
                  <div className="relative h-2 rounded-full bg-white/10" role="img" aria-label={`${pct}% ${AXIS_LABELS[axis].plus}`}>
                    <div className="absolute inset-y-0 left-1/2 w-px bg-white/20" />
                    <div
                      className="absolute top-1/2 h-4 w-4 -translate-x-1/2 -translate-y-1/2 rounded-full bg-gradient-to-br from-pink-400 to-purple-500 ring-2 ring-black"
                      style={{ left: `${Math.min(94, Math.max(6, pct))}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>

          <dl className="mt-6 space-y-4 text-sm">
            <div>
              <dt className="font-semibold text-pink-300">Your ideal first date</dt>
              <dd className="mt-0.5 text-gray-200 leading-relaxed">{result.style.firstDate}</dd>
            </div>
            <div>
              <dt className="font-semibold text-pink-300">Look for</dt>
              <dd className="mt-0.5 text-gray-200 leading-relaxed">{result.style.lookFor}</dd>
            </div>
            <div>
              <dt className="font-semibold text-pink-300">Planning style: {result.pace.title}</dt>
              <dd className="mt-0.5 text-gray-200 leading-relaxed">{result.pace.tip}</dd>
            </div>
            <div>
              <dt className="font-semibold text-pink-300">Try this opener</dt>
              <dd className="mt-1 rounded-xl bg-white/[0.06] border border-white/10 px-3 py-2.5 text-white leading-relaxed">{result.style.opener}</dd>
            </div>
          </dl>

          {picks.length > 0 && (
            <div className="mt-5 flex flex-wrap gap-1.5">
              {picks.map((c) => (
                <span key={c.label} className="inline-flex items-center gap-1 rounded-full bg-white/[0.07] px-2.5 py-1 text-xs text-gray-200">
                  <span aria-hidden="true">{c.emoji}</span>{c.label}
                </span>
              ))}
            </div>
          )}
          <p className="mt-4 text-[11px] text-gray-500">DripLove · This or That</p>
        </div>
      </section>

      <p className="mt-4 mb-4 text-center text-xs text-gray-400">Screenshot your card to share it with friends.</p>
      <EndActions onPlayAgain={() => dispatch({ type: 'start', ...newRound() })} />
    </GameShell>
  );
};

export default ThisOrThat;

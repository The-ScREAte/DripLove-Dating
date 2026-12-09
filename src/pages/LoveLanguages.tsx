import React, { useEffect, useReducer } from 'react';
import { Undo2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useAllowScreenshots } from '@/hooks/useAllowScreenshots';
import { GameShell, EndActions, IntroCard } from '@/components/games/GameShell';
import { FreshNote } from '@/components/games/GameParts';
import { revealResult, tapSelect } from '@/components/games/gameFeel';
import { loadSeen, saveSeen } from '@/games/random';
import {
  ASK_A_MATCH, INFO, STATEMENTS, buildLoveRound, scoreLanguages,
  type LoveLanguage, type Question, type Statement,
} from '@/games/loveLanguages';

const GAME = 'love-languages';

type State =
  | { phase: 'intro' }
  | { phase: 'play'; questions: Question[]; index: number; picks: LoveLanguage[]; ask: string; fresh: boolean }
  | { phase: 'result'; picks: LoveLanguage[]; ask: string };

type Action =
  | { type: 'start'; questions: Question[]; ask: string; fresh: boolean }
  | { type: 'pick'; lang: LoveLanguage }
  | { type: 'back' };

/** A new round of statements the player has not seen yet; what was shown is saved so it does not come back too soon. */
const newRound = () => {
  const ids = [...STATEMENTS.map((x) => x.id), ...ASK_A_MATCH.map((_, i) => `ask${i + 1}`)];
  const draw = buildLoveRound(loadSeen(GAME, ids));
  saveSeen(GAME, draw.seen);
  return { questions: draw.questions, ask: draw.ask, fresh: draw.fresh };
};

const reducer = (state: State, action: Action): State => {
  switch (action.type) {
    case 'start':
      return { phase: 'play', questions: action.questions, index: 0, picks: [], ask: action.ask, fresh: action.fresh };
    case 'pick': {
      if (state.phase !== 'play' || !state.questions[state.index]) return state;
      const picks = [...state.picks.slice(0, state.index), action.lang];
      if (state.index + 1 >= state.questions.length) return { phase: 'result', picks, ask: state.ask };
      return { ...state, index: state.index + 1, picks };
    }
    case 'back':
      if (state.phase !== 'play' || state.index === 0) return state;
      return { ...state, index: state.index - 1 };
    default:
      return state;
  }
};

const Option = ({ statement, onPick, selected }: { statement: Statement; onPick: () => void; selected: boolean }) => (
  <button
    type="button"
    onClick={onPick}
    aria-pressed={selected}
    className={`w-full min-h-[84px] rounded-2xl border-2 px-4 py-4 text-left text-[15px] sm:text-base leading-relaxed text-white transition-[transform,border-color,background-color] [transition-duration:var(--dl-dur-fast)] [transition-timing-function:var(--dl-ease-out)] active:scale-[0.98] motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-pink-500 ${
      selected ? 'border-pink-500 bg-pink-500/15' : 'border-white/10 bg-white/[0.04] [@media(hover:hover)]:hover:border-pink-500/60 [@media(hover:hover)]:hover:bg-pink-500/10'
    }`}
  >
    {statement.text}
  </button>
);

const LoveLanguages = () => {
  useAllowScreenshots();
  const [state, dispatch] = useReducer(reducer, { phase: 'intro' });
  useEffect(() => {
    if (state.phase === 'result') revealResult(true);
  }, [state.phase]);
  const start = () => dispatch({ type: 'start', ...newRound() });

  if (state.phase === 'intro') {
    return (
      <GameShell title="Love Languages" screenKey="intro">
        <IntroCard
          emoji="💞"
          title="How do you feel loved?"
          lines={[
            '10 quick choices: pick the one that would mean more to you.',
            'Find your love language and how it shows up on dates.',
            'Get a question that reveals a match\'s love language in a normal chat.',
          ]}
        >
          <Button variant="primary" size="lg" className="w-full" onClick={start}>Start</Button>
        </IntroCard>
      </GameShell>
    );
  }

  if (state.phase === 'play') {
    const q = state.questions[state.index];
    const picked = state.picks[state.index] ?? null;
    return (
      <GameShell
        title="Love Languages"
        status={`${state.index + 1}/${state.questions.length}`}
        progress={state.index / state.questions.length}
        progressClass="from-rose-400 to-pink-600"
        screenKey="play"
      >
        {state.index === 0 && state.fresh && <FreshNote what="statement" />}
        <div key={q.id} className="dl-rise">
          <h2 className="text-center text-xl font-bold text-white mb-1">Which would mean more?</h2>
          <p className="text-center text-sm text-gray-400 mb-5">Imagine someone you're dating does this.</p>
          <div className="space-y-3">
            <Option statement={q.a} selected={picked === q.a.lang} onPick={() => { tapSelect(); dispatch({ type: 'pick', lang: q.a.lang }); }} />
            <div className="flex items-center gap-3 text-[11px] font-bold text-gray-500" aria-hidden="true">
              <span className="h-px flex-1 bg-white/10" />OR<span className="h-px flex-1 bg-white/10" />
            </div>
            <Option statement={q.b} selected={picked === q.b.lang} onPick={() => { tapSelect(); dispatch({ type: 'pick', lang: q.b.lang }); }} />
          </div>
        </div>
        <div className="mt-6 flex justify-center">
          <Button
            variant="quiet"
            size="md"
            className={`text-gray-300 ${state.index === 0 ? 'invisible' : ''}`}
            onClick={() => dispatch({ type: 'back' })}
            disabled={state.index === 0}
          >
            <Undo2 /> Change last answer
          </Button>
        </div>
      </GameShell>
    );
  }

  const result = scoreLanguages(state.picks);
  const main = result.primary[0] ?? 'time';
  const info = INFO[main];
  const blend = result.primary.length > 1;
  const top = result.ranked[0]?.count || 1;

  return (
    <GameShell title="Love Languages" status="Your result" progress={1} progressClass="from-rose-400 to-pink-600" screenKey="result">
      <section className="dl-rise rounded-card border border-white/10 bg-surface p-5 sm:p-6 text-white shadow-dl-md">
        <p className="text-xs font-semibold uppercase tracking-wider text-pink-300">{blend ? 'Your love languages' : 'Your love language'}</p>
        <div className="mt-2 flex items-center gap-3">
          <span className="text-5xl leading-none" aria-hidden="true">{info.emoji}</span>
          <h2 className="text-2xl sm:text-3xl font-extrabold leading-tight">
            {blend ? result.primary.map((l) => INFO[l].name).join(' + ') : info.name}
          </h2>
        </div>
        {blend && <p className="mt-2 text-sm text-gray-300">A tie at the top. You're a blend, and that's common.</p>}
        <p className="mt-3 text-[15px] text-gray-200 leading-relaxed">{info.meaning}</p>

        <div className="mt-5 space-y-2.5">
          {result.ranked.map((r) => (
            <div key={r.lang}>
              <div className="flex justify-between text-xs text-gray-300 mb-1">
                <span className={r.count === top ? 'text-white font-semibold' : ''}>{INFO[r.lang].emoji} {INFO[r.lang].name}</span>
                <span className="tabular-nums">{Math.round(r.share * 100)}%</span>
              </div>
              <div className="h-2 rounded-full bg-white/10 overflow-hidden">
                <div
                  className={`h-full w-full origin-left rounded-full bg-gradient-to-r ${INFO[r.lang].bar}`}
                  style={{ transform: `scaleX(${r.count / top})`, opacity: r.count ? 1 : 0 }}
                />
              </div>
            </div>
          ))}
        </div>
      </section>

      <section className="dl-rise mt-4 rounded-card border border-white/10 bg-surface p-5 sm:p-6 text-sm text-white">
        <dl className="space-y-4">
          <div>
            <dt className="font-semibold text-pink-300">On a date</dt>
            <dd className="mt-0.5 text-gray-200 leading-relaxed">{info.onADate}</dd>
          </div>
          <div>
            <dt className="font-semibold text-pink-300">Spot a good fit</dt>
            <dd className="mt-0.5 text-gray-200 leading-relaxed">{info.spotIt}</dd>
          </div>
          <div>
            <dt className="font-semibold text-pink-300">A line for your profile</dt>
            <dd className="mt-1 rounded-xl bg-white/[0.06] border border-white/10 px-3 py-2.5 leading-relaxed">{info.tellThem}</dd>
          </div>
          <div>
            <dt className="font-semibold text-pink-300">Ask a match</dt>
            <dd className="mt-1 rounded-xl bg-white/[0.06] border border-white/10 px-3 py-2.5 leading-relaxed">{state.ask}</dd>
            <dd className="mt-1 text-xs text-gray-400">Their answer usually shows how they like to feel cared for.</dd>
          </div>
        </dl>
      </section>

      <div className="mt-5">
        <EndActions onPlayAgain={start} />
      </div>
    </GameShell>
  );
};

export default LoveLanguages;

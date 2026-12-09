import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Check, ChevronDown, Flame, Trash2, Trophy, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { IconButton } from '@/components/ui/icon-button';
import {
  addResult, clearLevelBests, clearResults, getBestResults, getLevelBests, updateBestForLevel, type GameType,
} from '@/utils/gameStorage';
import { clearGameResultsFromDb, saveFinalGameResultToDb } from '@/utils/gameResultsDb';
import { useToast } from '@/hooks/use-toast';
import { useAllowScreenshots } from '@/hooks/useAllowScreenshots';
import { loadScenarioBank } from '@/data/games/scenarioLoader';
import type { Scenario } from '@/data/games/types';
import { GameShell } from '@/components/games/GameShell';
import { ConfirmClear, FreshNote, LevelCard, LoadError, SavedNote, TopScores } from '@/components/games/GameParts';
import { revealAnswer, revealResult, tapLight, tapSelect } from '@/components/games/gameFeel';
import { loadSeen, saveSeen } from '@/games/random';
import {
  LEVEL_NUMBERS, buildToastRound, isGoodToast, levelConfig, rateToast, scenarioKey, streakBonus, toastPercentage,
} from '@/games/toast';

const GAME = 'test-your-toast';
const GAME_TYPE: GameType = 'test-your-toast';
const LETTERS = ['A', 'B', 'C', 'D'];
/** Levels without instant feedback move on by themselves after this long. */
const ADVANCE_MS = 300;

interface Answer { scenario: Scenario; picked: number; correct: boolean }

interface Run {
  level: number;
  scenarios: Scenario[];
  index: number;
  picked: number | null;
  answers: Answer[];
  streak: number;
  bestStreak: number;
  bonus: number;
  justBonus: boolean;
  endedEarly: boolean;
  fresh: boolean;
  startedAtMs: number;
}

interface Outcome {
  level: number;
  correct: number;
  total: number;
  percentage: number;
  bestStreak: number;
  endedEarly: boolean;
  newBest: boolean;
  answers: Answer[];
}

type Phase = 'levels' | 'loading' | 'error' | 'play' | 'result';

const optionClass = (state: 'idle' | 'picked' | 'right' | 'wrong' | 'dim') => {
  const base = 'flex w-full min-h-[56px] items-start gap-3 rounded-2xl border-2 px-3.5 py-3 text-left text-[15px] leading-relaxed transition-[transform,border-color,background-color] [transition-duration:var(--dl-dur-fast)] [transition-timing-function:var(--dl-ease-out)] active:scale-[0.98] motion-reduce:transition-none disabled:active:scale-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-400';
  const tone = {
    idle: 'border-white/10 bg-white/[0.04] text-gray-100 [@media(hover:hover)]:hover:border-orange-400/60 [@media(hover:hover)]:hover:bg-orange-500/10',
    picked: 'border-pink-500/70 bg-pink-500/15 text-white',
    right: 'border-green-500/60 bg-green-500/10 text-green-100',
    wrong: 'border-red-500/60 bg-red-500/10 text-red-100',
    dim: 'border-white/10 bg-white/[0.03] text-gray-400',
  }[state];
  return `${base} ${tone}`;
};

const TestYourToast = () => {
  useAllowScreenshots();
  const navigate = useNavigate();
  const { t } = useTranslation();
  const { toast } = useToast();

  const [phase, setPhase] = useState<Phase>('levels');
  const [run, setRun] = useState<Run | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [levelTried, setLevelTried] = useState(1);
  const [best3, setBest3] = useState(() => getBestResults(GAME_TYPE));
  const [bestByLevel, setBestByLevel] = useState(() => getLevelBests(GAME_TYPE));
  const [confirmClear, setConfirmClear] = useState(false);
  const [reviewOpen, setReviewOpen] = useState(false);

  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const loadToken = useRef(0);
  const feedbackRef = useRef<HTMLDivElement>(null);

  const stopTimer = () => {
    if (timer.current) { clearTimeout(timer.current); timer.current = null; }
  };
  useEffect(() => () => { stopTimer(); loadToken.current += 1; }, []);

  const startLevel = useCallback(async (level: number) => {
    stopTimer();
    const token = ++loadToken.current;
    setLevelTried(level);
    setPhase('loading');
    setReviewOpen(false);
    try {
      const bank = await loadScenarioBank();
      if (token !== loadToken.current) return;
      const seen = loadSeen(GAME, bank.map(scenarioKey));
      const round = buildToastRound(bank, level, seen);
      if (round.scenarios.length === 0) throw new Error('no scenarios');
      saveSeen(GAME, round.seen);
      setRun({
        level, scenarios: round.scenarios, index: 0, picked: null, answers: [], streak: 0, bestStreak: 0, bonus: 0,
        justBonus: false, endedEarly: false, fresh: round.fresh, startedAtMs: Date.now(),
      });
      setPhase('play');
    } catch (error) {
      if (token !== loadToken.current) return;
      console.error('Failed to load scenarios:', error);
      setPhase('error');
    }
  }, []);

  const finish = useCallback((state: Run) => {
    const correct = state.answers.filter((a) => a.correct).length;
    const total = state.scenarios.length;
    const percentage = toastPercentage(correct, total);
    let newBest = false;
    if (!state.endedEarly) {
      // A finished round is saved exactly as before: best three, best per level, and one row for the account.
      const playedAt = new Date().toISOString();
      const timeTakenSeconds = Math.max(1, Math.floor((Date.now() - state.startedAtMs) / 1000));
      const previous = getLevelBests(GAME_TYPE)[state.level]?.percentage;
      newBest = previous === undefined || percentage > previous;
      const result = { gameType: GAME_TYPE, level: state.level, percentage, score: correct + state.bonus, total, timeTakenSeconds, playedAt };
      setBest3(addResult(result));
      setBestByLevel(updateBestForLevel(result));
      void saveFinalGameResultToDb({ gameType: GAME_TYPE, level: state.level, percentage, playedAt });
    }
    setOutcome({ level: state.level, correct, total, percentage, bestStreak: state.bestStreak, endedEarly: state.endedEarly, newBest, answers: state.answers });
    setPhase('result');
  }, []);

  const advance = useCallback((state: Run) => {
    stopTimer();
    if (state.endedEarly || state.index + 1 >= state.scenarios.length) { finish(state); return; }
    setRun({ ...state, index: state.index + 1, picked: null, justBonus: false });
  }, [finish]);

  const choose = (optionIndex: number) => {
    if (!run || run.picked !== null) return;
    const scenario = run.scenarios[run.index];
    const cfg = levelConfig(run.level);
    const correct = optionIndex === scenario.correctIndex;
    const streak = correct ? run.streak + 1 : 0;
    const bonus = correct ? streakBonus(streak) : 0;
    const next: Run = {
      ...run,
      picked: optionIndex,
      answers: [...run.answers, { scenario, picked: optionIndex, correct }],
      streak,
      bestStreak: Math.max(run.bestStreak, streak),
      bonus: run.bonus + bonus,
      justBonus: bonus > 0 && cfg.instantFeedback,
      endedEarly: !correct && cfg.suddenDeath,
    };
    setRun(next);
    if (cfg.instantFeedback) revealAnswer(correct);
    else {
      tapSelect();
      timer.current = setTimeout(() => advance(next), ADVANCE_MS);
    }
  };

  useEffect(() => {
    if (phase === 'result' && outcome) revealResult(isGoodToast(outcome.correct, outcome.total, outcome.endedEarly));
  }, [phase, outcome]);

  useEffect(() => {
    if (run && run.picked !== null) {
      const reduce = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      feedbackRef.current?.scrollIntoView({ block: 'nearest', behavior: reduce ? 'auto' : 'smooth' });
    }
  }, [run]);

  const handleClear = async () => {
    setConfirmClear(false);
    clearResults(GAME_TYPE);
    clearLevelBests(GAME_TYPE);
    setBest3([]);
    setBestByLevel({});
    await clearGameResultsFromDb(GAME_TYPE);
    toast({ title: 'Scores cleared', description: 'You can start fresh.', duration: 2000 });
  };

  // ---------------------------------------------------------------------------------------------------- level list
  if (phase === 'levels') {
    return (
      <GameShell
        title="Test Your Toast"
        screenKey="levels"
        action={
          <IconButton aria-label="Clear my scores" title="Clear my scores" className="text-white" onClick={() => { tapLight(); setConfirmClear((v) => !v); }}>
            <Trash2 />
          </IconButton>
        }
      >
        {confirmClear && <ConfirmClear onConfirm={handleClear} onCancel={() => setConfirmClear(false)} />}
        <div className="dl-rise">
          <h2 className="text-xl font-bold text-white">Pick a level</h2>
          <p className="mt-1 mb-4 text-sm text-gray-400">Real chat moments. The higher the level, the trickier they get.</p>
          <div className="space-y-3">
            {LEVEL_NUMBERS.map((level) => {
              const cfg = levelConfig(level);
              return (
                <LevelCard
                  key={level}
                  level={level}
                  name={cfg.name}
                  detail={`${cfg.difficulty} · ${cfg.questionCount} questions`}
                  starClass="fill-yellow-400 text-yellow-400"
                  badge={cfg.suddenDeath ? 'Sudden death' : undefined}
                  best={bestByLevel[level]?.percentage}
                  onClick={() => { tapLight(); void startLevel(level); }}
                />
              );
            })}
          </div>
          <div className="mt-4"><TopScores results={best3} /></div>
        </div>
      </GameShell>
    );
  }

  if (phase === 'loading') {
    return (
      <GameShell title="Test Your Toast" screenKey="loading">
        <div className="dl-delayed flex flex-col items-center gap-3 py-16 text-gray-300" role="status">
          <div className="h-8 w-8 animate-spin rounded-full border-2 border-orange-400 border-t-transparent motion-reduce:animate-none" aria-hidden="true" />
          <p>Loading...</p>
        </div>
      </GameShell>
    );
  }

  if (phase === 'error') {
    return (
      <GameShell title="Test Your Toast" screenKey="error">
        <LoadError onRetry={() => void startLevel(levelTried)} />
        <div className="mt-3 flex justify-center">
          <Button variant="quiet" size="md" className="text-gray-300" onClick={() => setPhase('levels')}>Choose another level</Button>
        </div>
      </GameShell>
    );
  }

  // ------------------------------------------------------------------------------------------------------ result
  if (phase === 'result' && outcome) {
    const rating = rateToast(outcome.correct, outcome.total, outcome.endedEarly);
    const bestPct = bestByLevel[outcome.level]?.percentage;
    return (
      <GameShell title="Test Your Toast" status="Your result" progress={1} progressClass="from-yellow-400 to-orange-500" screenKey="result">
        <section className="dl-rise rounded-card border border-white/10 bg-surface p-5 text-center text-white shadow-dl-md sm:p-6">
          <Trophy className="mx-auto mb-3 h-14 w-14 text-yellow-400" aria-hidden="true" />
          <h2 className="text-2xl font-bold">{rating.title}</h2>
          <p className="mt-1 text-gray-300">{rating.message}</p>
          <div className="my-5 rounded-xl border border-pink-500/20 bg-black/50 p-5">
            <div className="text-5xl font-extrabold tabular-nums">{outcome.percentage.toFixed(0)}%</div>
            <p className="mt-1 text-sm text-gray-300">Level {outcome.level} · {outcome.correct} / {outcome.total} correct</p>
            <div className="mt-2 flex flex-wrap items-center justify-center gap-x-4 gap-y-1 text-xs text-gray-400">
              {outcome.bestStreak >= 2 && (
                <span className="inline-flex items-center gap-1 text-orange-300"><Flame className="h-3.5 w-3.5" aria-hidden="true" />{t('games.bestStreak', 'Best streak: {{n}}', { n: outcome.bestStreak })}</span>
              )}
              <span>Best for this level: {bestPct !== undefined ? `${bestPct.toFixed(0)}%` : '-'}</span>
            </div>
            {!outcome.endedEarly && <SavedNote newBest={outcome.newBest} />}
          </div>

          {outcome.answers.length > 0 && (
            <div className="mb-5 text-left">
              <button
                type="button"
                aria-expanded={reviewOpen}
                onClick={() => setReviewOpen((v) => !v)}
                className="flex min-h-[44px] w-full items-center justify-between rounded-xl border border-white/10 bg-white/[0.04] px-4 text-sm font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-400"
              >
                {t('games.review.title', 'Review your answers')} ({outcome.answers.length})
                <ChevronDown className={`h-4 w-4 transition-transform [transition-duration:var(--dl-dur-fast)] ${reviewOpen ? 'rotate-180' : ''}`} aria-hidden="true" />
              </button>
              {reviewOpen && (
                <ul className="dl-rise mt-3 space-y-3">
                  {outcome.answers.map((a, i) => (
                    <li key={`${a.scenario.id}-${i}`} className="rounded-xl border border-white/10 bg-black/40 p-3 text-sm">
                      <p className="font-semibold text-gray-100">{a.scenario.situation}</p>
                      <p className={`mt-2 flex items-start gap-2 ${a.correct ? 'text-green-300' : 'text-red-300'}`}>
                        {a.correct ? <Check className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" /> : <X className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />}
                        <span><span className="font-semibold">{t('games.review.you', 'You')}:</span> {a.scenario.options[a.picked]}</span>
                      </p>
                      {!a.correct && (
                        <p className="mt-1.5 flex items-start gap-2 text-green-300">
                          <Check className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                          <span><span className="font-semibold">{t('games.review.best', 'Best reply')}:</span> {a.scenario.options[a.scenario.correctIndex]}</span>
                        </p>
                      )}
                      <p className="mt-2 text-xs leading-relaxed text-gray-400">{a.correct ? a.scenario.feedback.correct : a.scenario.feedback.incorrect}</p>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          <Button variant="primary" size="lg" className="w-full" onClick={() => void startLevel(outcome.level)}>Play level {outcome.level} again</Button>
          <div className="mt-3 grid grid-cols-2 gap-3">
            <Button variant="line" size="lg" className="px-3 text-white" onClick={() => setPhase('levels')}>Choose level</Button>
            <Button variant="line" size="lg" className="px-3 text-white" onClick={() => navigate('/games')}>Back to games</Button>
          </div>
        </section>
      </GameShell>
    );
  }

  // -------------------------------------------------------------------------------------------------------- play
  if (!run) return null;
  const scenario = run.scenarios[run.index];
  const cfg = levelConfig(run.level);
  const answered = run.picked !== null;
  const isCorrect = run.picked === scenario.correctIndex;
  const isLast = run.index + 1 >= run.scenarios.length;

  return (
    <GameShell
      title="Test Your Toast"
      status={`${run.index + 1}/${run.scenarios.length}`}
      progress={(run.index + (answered && cfg.instantFeedback ? 1 : 0)) / run.scenarios.length}
      progressClass="from-yellow-400 to-orange-500"
      screenKey={`play-${run.index}`}
    >
      {run.index === 0 && run.fresh && <FreshNote what="situation in this mix" />}
      <div key={`${scenario.id}-${run.index}`} className="dl-rise">
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <span className="inline-block rounded-full bg-orange-500/20 px-3 py-1 text-sm font-semibold text-orange-300">{scenario.personality}</span>
          {run.streak > 1 && (
            <span className="inline-flex items-center gap-1 rounded-full bg-white/10 px-2.5 py-1 text-xs font-semibold text-orange-300">
              <Flame className="h-3.5 w-3.5" aria-hidden="true" />{run.streak}
            </span>
          )}
          {cfg.suddenDeath && <span className="rounded-full bg-white/10 px-2.5 py-1 text-xs font-semibold text-gray-300">Sudden death</span>}
        </div>
        <h2 className="mb-4 text-lg font-semibold leading-relaxed text-white">{scenario.situation}</h2>
        <div className="space-y-2.5">
          {scenario.options.map((option, index) => {
            const isRight = index === scenario.correctIndex;
            const isPicked = run.picked === index;
            let state: Parameters<typeof optionClass>[0] = 'idle';
            if (answered && cfg.instantFeedback) state = isRight ? 'right' : isPicked ? 'wrong' : 'dim';
            else if (isPicked) state = 'picked';
            return (
              <button key={index} type="button" disabled={answered} onClick={() => choose(index)} className={optionClass(state)}>
                <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-white/10 text-xs font-bold" aria-hidden="true">
                  {answered && cfg.instantFeedback && isRight ? <Check className="h-3.5 w-3.5" /> : answered && cfg.instantFeedback && isPicked ? <X className="h-3.5 w-3.5" /> : LETTERS[index]}
                </span>
                <span className="flex-1">{option}</span>
              </button>
            );
          })}
        </div>
      </div>

      {answered && cfg.instantFeedback && (
        <div ref={feedbackRef} className={`dl-rise mt-4 scroll-mb-4 rounded-card border-2 bg-neutral-900 p-4 ${isCorrect ? 'border-green-500/60' : 'border-orange-500/60'}`}>
          {run.justBonus && <p className="mb-1 text-xs font-bold uppercase tracking-wide text-yellow-300">{t('games.streakBonus', 'Streak bonus +1')}</p>}
          <p className="text-base leading-relaxed text-gray-100">{isCorrect ? scenario.feedback.correct : scenario.feedback.incorrect}</p>
          <Button variant={isCorrect ? 'success' : 'primary'} size="lg" className="mt-4 w-full" onClick={() => advance(run)}>
            {isLast ? 'See results' : 'Next question'}
          </Button>
        </div>
      )}
    </GameShell>
  );
};

export default TestYourToast;

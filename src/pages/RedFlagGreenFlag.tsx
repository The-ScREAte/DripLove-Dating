import React, { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ThumbsDown, ThumbsUp, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { IconButton } from '@/components/ui/icon-button';
import {
  addResult, clearLevelBests, clearResults, getBestResults, getLevelBests, updateBestForLevel, type GameType,
} from '@/utils/gameStorage';
import { clearGameResultsFromDb, saveFinalGameResultToDb } from '@/utils/gameResultsDb';
import { useToast } from '@/hooks/use-toast';
import { useAllowScreenshots } from '@/hooks/useAllowScreenshots';
import { GameShell } from '@/components/games/GameShell';
import { ConfirmClear, FreshNote, LevelCard, SavedNote, TopScores } from '@/components/games/GameParts';
import { revealAnswer, revealResult, tapLight } from '@/components/games/gameFeel';
import { loadSeen, saveSeen } from '@/games/random';
import {
  FLAG_LEVELS, FLAG_LEVEL_NUMBERS, SCENARIOS, buildFlagRound, flagPercentage, isGoodFlags, rateFlags,
  type FlagScenario,
} from '@/games/redFlagGreenFlag';

/** The clock, read from an event handler (never while rendering). */
const nowMs = () => Date.now();

const GAME = 'red-flag-green-flag';
const GAME_TYPE: GameType = 'red-flag-green-flag';

interface Run {
  level: number;
  scenarios: FlagScenario[];
  index: number;
  picked: boolean | null;
  correct: number;
  wrong: number;
  fresh: boolean;
  startedAtMs: number;
}

interface Summary { level: number; correct: number; wrong: number; percentage: number; newBest: boolean }

const TYPE_LABEL: Record<FlagScenario['type'], string> = { text: '💬 Message', behavior: '👤 Behavior', profile: '📋 Profile' };

const RedFlagGreenFlag = () => {
  useAllowScreenshots();
  const navigate = useNavigate();
  const { toast } = useToast();

  const [run, setRun] = useState<Run | null>(null);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [best3, setBest3] = useState(() => getBestResults(GAME_TYPE));
  const [bestByLevel, setBestByLevel] = useState(() => getLevelBests(GAME_TYPE));
  const [confirmClear, setConfirmClear] = useState(false);
  const explanationRef = useRef<HTMLDivElement>(null);

  const startLevel = (level: number) => {
    const seen = loadSeen(GAME, SCENARIOS.map((s) => String(s.id)));
    const round = buildFlagRound(level, seen);
    saveSeen(GAME, round.seen);
    setSummary(null);
    setRun({ level, scenarios: round.scenarios, index: 0, picked: null, correct: 0, wrong: 0, fresh: round.fresh, startedAtMs: nowMs() });
  };

  const answer = (saidRed: boolean) => {
    if (!run || run.picked !== null) return;
    const right = saidRed === run.scenarios[run.index].isRedFlag;
    revealAnswer(right);
    setRun({ ...run, picked: saidRed, correct: run.correct + (right ? 1 : 0), wrong: run.wrong + (right ? 0 : 1) });
  };

  useEffect(() => {
    if (run && run.picked !== null) {
      const reduce = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      explanationRef.current?.scrollIntoView({ block: 'nearest', behavior: reduce ? 'auto' : 'smooth' });
    }
  }, [run]);

  const next = () => {
    if (!run) return;
    if (run.index + 1 < run.scenarios.length) {
      setRun({ ...run, index: run.index + 1, picked: null, fresh: false });
      return;
    }
    const total = run.scenarios.length || 1;
    const percentage = flagPercentage(run.correct, total);
    const playedAt = new Date().toISOString();
    const previous = getLevelBests(GAME_TYPE)[run.level]?.percentage;
    const result = {
      gameType: GAME_TYPE, level: run.level, percentage, score: run.correct, total,
      timeTakenSeconds: Math.max(1, Math.floor((nowMs() - run.startedAtMs) / 1000)), playedAt,
    };
    setBest3(addResult(result));
    setBestByLevel(updateBestForLevel(result));
    void saveFinalGameResultToDb({ gameType: GAME_TYPE, level: run.level, percentage, playedAt });
    setSummary({ level: run.level, correct: run.correct, wrong: run.wrong, percentage, newBest: previous === undefined || percentage > previous });
    setRun(null);
  };

  useEffect(() => {
    if (summary) revealResult(isGoodFlags(summary.correct, summary.correct + summary.wrong));
  }, [summary]);

  const handleClear = async () => {
    setConfirmClear(false);
    clearResults(GAME_TYPE);
    clearLevelBests(GAME_TYPE);
    setBest3([]);
    setBestByLevel({});
    await clearGameResultsFromDb(GAME_TYPE);
    toast({ title: 'Scores cleared', description: 'You can start fresh.', duration: 2000 });
  };

  // ------------------------------------------------------------------------------------------------ level list
  if (!run && !summary) {
    return (
      <GameShell
        title="Red Flag or Green Flag"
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
          <p className="mt-1 mb-4 text-sm text-gray-400">Judge real dating moments. Every round is half red flags, half green.</p>
          <div className="space-y-3">
            {FLAG_LEVEL_NUMBERS.map((level) => {
              const cfg = FLAG_LEVELS[level];
              return (
                <LevelCard
                  key={level}
                  level={level}
                  name={cfg.name}
                  detail={`${cfg.difficulty} · ${cfg.scenarios} scenarios`}
                  starClass="fill-green-400 text-green-400"
                  best={bestByLevel[level]?.percentage}
                  onClick={() => { tapLight(); startLevel(level); }}
                />
              );
            })}
          </div>
          <div className="mt-4"><TopScores results={best3} /></div>
        </div>
      </GameShell>
    );
  }

  // ----------------------------------------------------------------------------------------------------- result
  if (summary) {
    const total = summary.correct + summary.wrong;
    const rating = rateFlags(summary.correct, total);
    return (
      <GameShell title="Red Flag or Green Flag" status="Your result" progress={1} progressClass="from-red-500 to-green-500" screenKey="summary">
        <section className="dl-rise rounded-card border border-white/10 bg-surface p-5 text-center text-white shadow-dl-md sm:p-6">
          <div className="text-6xl" aria-hidden="true">🎯</div>
          <h2 className="mt-3 text-2xl font-bold">{rating.title}</h2>
          <p className="mt-1 text-gray-300">{rating.message}</p>
          <div className="mt-5 grid grid-cols-2 gap-3">
            <div className="rounded-lg border-2 border-green-500/40 bg-green-950/40 p-4"><div className="text-3xl font-bold tabular-nums text-green-400">{summary.correct}</div><p className="text-sm text-gray-300">Correct</p></div>
            <div className="rounded-lg border-2 border-red-500/40 bg-red-950/40 p-4"><div className="text-3xl font-bold tabular-nums text-red-400">{summary.wrong}</div><p className="text-sm text-gray-300">Wrong</p></div>
          </div>
          <p className="mt-3 text-xs text-gray-400">Level {summary.level} · {summary.percentage.toFixed(0)}%</p>
          <SavedNote newBest={summary.newBest} />
          <Button variant="primary" size="lg" className="mt-5 w-full" onClick={() => startLevel(summary.level)}>Play level {summary.level} again</Button>
          <div className="mt-3 grid grid-cols-2 gap-3">
            <Button variant="line" size="lg" className="px-3 text-white" onClick={() => setSummary(null)}>Choose level</Button>
            <Button variant="line" size="lg" className="px-3 text-white" onClick={() => navigate('/games')}>Back to games</Button>
          </div>
        </section>
        <div className="mt-4"><TopScores results={best3} /></div>
      </GameShell>
    );
  }

  // -------------------------------------------------------------------------------------------------------- play
  if (!run) return null;
  const scenario = run.scenarios[run.index];
  const answered = run.picked !== null;
  const isCorrect = answered && run.picked === scenario.isRedFlag;

  return (
    <GameShell
      title="Red Flag or Green Flag"
      status={`${run.index + 1}/${run.scenarios.length}`}
      progress={(run.index + (answered ? 1 : 0)) / run.scenarios.length}
      progressClass="from-red-500 to-green-500"
      screenKey={`flag-${run.index}`}
    >
      {run.index === 0 && run.fresh && <FreshNote what="scenario in this mix" />}
      <div key={`${scenario.id}-${run.index}`} className="dl-rise">
        <section className="rounded-card border border-white/10 bg-surface p-4 text-center text-white sm:p-6">
          <span className="inline-block rounded-full bg-white/10 px-4 py-1.5 text-sm font-semibold text-gray-200">{TYPE_LABEL[scenario.type]}</span>
          <div className="mt-4 flex min-h-[112px] items-center justify-center rounded-xl border border-pink-500/20 bg-black/60 p-5">
            <p className="break-words text-lg leading-relaxed text-gray-100">{scenario.content}</p>
          </div>
          {!answered && (
            <>
              <h2 className="mt-5 mb-4 text-2xl font-bold">Would you date this?</h2>
              <div className="grid grid-cols-2 gap-3">
                <Button variant="danger" size="lg" className="h-28 flex-col px-2" onClick={() => answer(true)}>
                  <ThumbsDown className="!size-8" aria-hidden="true" />
                  <span>Red Flag 🚩</span>
                </Button>
                <Button variant="success" size="lg" className="h-28 flex-col px-2" onClick={() => answer(false)}>
                  <ThumbsUp className="!size-8" aria-hidden="true" />
                  <span>Green Flag 💚</span>
                </Button>
              </div>
            </>
          )}
        </section>
      </div>

      {answered && (
        <section ref={explanationRef} className={`dl-rise mt-4 scroll-mb-4 rounded-card border-2 bg-neutral-900 p-5 text-center text-white ${isCorrect ? 'border-green-500/60' : 'border-red-500/60'}`}>
          <div className="text-5xl" aria-hidden="true">{isCorrect ? '✅' : '❌'}</div>
          <h2 className="mt-2 text-2xl font-bold">{isCorrect ? 'Correct!' : 'Not quite'}</h2>
          <span className={`mt-3 inline-block rounded-full px-4 py-1.5 text-base font-bold ${scenario.isRedFlag ? 'bg-red-500/20 text-red-300' : 'bg-green-500/20 text-green-300'}`}>
            {scenario.isRedFlag ? '🚩 Red Flag' : '💚 Green Flag'}
          </span>
          <p className="mt-4 rounded-xl border border-pink-500/20 bg-black/60 p-4 text-left text-base leading-relaxed text-gray-100">{scenario.explanation}</p>
          <Button variant={isCorrect ? 'success' : 'danger'} size="lg" className="mt-4 w-full" onClick={next}>
            {run.index + 1 < run.scenarios.length ? 'Next one' : 'See results'}
          </Button>
        </section>
      )}
    </GameShell>
  );
};

export default RedFlagGreenFlag;

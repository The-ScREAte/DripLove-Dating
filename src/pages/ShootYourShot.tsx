import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Target, Trash2, Trophy, Zap } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { IconButton } from '@/components/ui/icon-button';
import { Textarea } from '@/components/ui/textarea';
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
  CHALLENGES, MOOD_HINTS, SHOT_LEVELS, SHOT_LEVEL_NUMBERS, SHOT_RESULTS, buildShotRound, scoreShot, shotLevel,
  shotPercentage, shotTipText, summariseShots, type Challenge, type ShotResult, type ShotScore,
} from '@/games/shootYourShot';

/** The clock, read from an event handler (never while rendering). */
const nowMs = () => Date.now();

const GAME = 'shoot-your-shot';
const GAME_TYPE: GameType = 'shoot-your-shot';
const TICK_MS = 250;
const MAX_LENGTH = 200;

interface Run {
  level: number;
  challenges: Challenge[];
  index: number;
  fresh: boolean;
  startedAtMs: number;
  outcomes: ShotResult[];
}

interface Summary {
  level: number;
  percentage: number;
  total: number;
  swish: number;
  brick: number;
  airball: number;
  seconds: number;
  newBest: boolean;
}

type Step = 'ready' | 'writing' | 'scored';

const resultTone = {
  swish: { card: 'border-green-500/60', button: 'success' as const },
  brick: { card: 'border-orange-500/60', button: 'primary' as const },
  airball: { card: 'border-red-500/60', button: 'danger' as const },
};

const ShootYourShot = () => {
  useAllowScreenshots();
  const navigate = useNavigate();
  const { t } = useTranslation();
  const { toast } = useToast();

  const [run, setRun] = useState<Run | null>(null);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [step, setStep] = useState<Step>('ready');
  const [message, setMessage] = useState('');
  const [msLeft, setMsLeft] = useState(0);
  const [score, setScore] = useState<ShotScore | null>(null);
  const [sentText, setSentText] = useState('');
  const [best3, setBest3] = useState(() => getBestResults(GAME_TYPE));
  const [bestByLevel, setBestByLevel] = useState(() => getLevelBests(GAME_TYPE));
  const [confirmClear, setConfirmClear] = useState(false);

  const messageRef = useRef('');
  const endsAt = useRef(0);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const resultRef = useRef<HTMLDivElement>(null);

  const startLevel = (level: number) => {
    const seen = loadSeen(GAME, CHALLENGES.map((c) => String(c.id)));
    const round = buildShotRound(level, seen);
    saveSeen(GAME, round.seen);
    setRun({ level, challenges: round.challenges, index: 0, fresh: round.fresh, startedAtMs: nowMs(), outcomes: [] });
    setSummary(null);
    setStep('ready');
    setMessage('');
    messageRef.current = '';
    setScore(null);
  };

  const challenge = run?.challenges[run.index];

  const submit = useCallback(() => {
    if (!run || !challenge) return;
    const scored = scoreShot(messageRef.current, challenge);
    setSentText(messageRef.current.trim());
    setScore(scored);
    setStep('scored');
    setRun((r) => (r ? { ...r, outcomes: [...r.outcomes, scored.result] } : r));
    revealAnswer(scored.result === 'swish');
  }, [run, challenge]);

  // Countdown from a fixed deadline, so a throttled background tab or a slow frame cannot stretch the time.
  useEffect(() => {
    if (step !== 'writing') return undefined;
    const id = setInterval(() => {
      const left = endsAt.current - nowMs();
      if (left <= 0) { clearInterval(id); setMsLeft(0); submit(); } else setMsLeft(left);
    }, TICK_MS);
    return () => clearInterval(id);
  }, [step, submit]);

  const begin = () => {
    if (!run) return;
    tapLight();
    endsAt.current = nowMs() + shotLevel(run.level).timeLimit * 1000;
    setMsLeft(shotLevel(run.level).timeLimit * 1000);
    setStep('writing');
    setTimeout(() => inputRef.current?.focus(), 50);
  };

  useEffect(() => {
    if (step === 'scored') {
      const reduce = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      resultRef.current?.scrollIntoView({ block: 'nearest', behavior: reduce ? 'auto' : 'smooth' });
    }
  }, [step]);

  const finish = (state: Run) => {
    const swish = state.outcomes.filter((o) => o === 'swish').length;
    const brick = state.outcomes.filter((o) => o === 'brick').length;
    const airball = state.outcomes.filter((o) => o === 'airball').length;
    const total = state.challenges.length || 1;
    const percentage = shotPercentage(swish, brick, total);
    const playedAt = new Date().toISOString();
    const seconds = Math.max(1, Math.floor((nowMs() - state.startedAtMs) / 1000));
    const previous = getLevelBests(GAME_TYPE)[state.level]?.percentage;
    const result = {
      gameType: GAME_TYPE, level: state.level, percentage, score: Math.round((swish + brick * 0.5) * 100) / 100,
      total, timeTakenSeconds: seconds, playedAt,
    };
    setBest3(addResult(result));
    setBestByLevel(updateBestForLevel(result));
    void saveFinalGameResultToDb({ gameType: GAME_TYPE, level: state.level, percentage, playedAt });
    setSummary({ level: state.level, percentage, total, swish, brick, airball, seconds, newBest: previous === undefined || percentage > previous });
    setRun(null);
  };

  const next = () => {
    if (!run) return;
    if (run.index + 1 >= run.challenges.length) { finish(run); return; }
    setRun({ ...run, index: run.index + 1, fresh: false });
    setStep('ready');
    setMessage('');
    messageRef.current = '';
    setScore(null);
  };

  useEffect(() => {
    if (summary) revealResult(summary.percentage >= 60);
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

  // ---------------------------------------------------------------------------------------------- level list
  if (!run && !summary) {
    return (
      <GameShell
        title="Shoot Your Shot"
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
          <p className="mt-1 mb-4 text-sm text-gray-400">One message, a ticking clock. Busier and more guarded people come with the higher levels.</p>
          <div className="space-y-3">
            {SHOT_LEVEL_NUMBERS.map((level) => {
              const cfg = SHOT_LEVELS[level];
              return (
                <LevelCard
                  key={level}
                  level={level}
                  name={cfg.name}
                  detail={`${cfg.difficulty} · ${cfg.challenges} shots · ${cfg.timeLimit}s timer`}
                  starClass="fill-purple-400 text-purple-400"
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

  // ----------------------------------------------------------------------------------------------- level done
  if (summary) {
    const copy = summariseShots(summary.percentage);
    return (
      <GameShell title="Shoot Your Shot" status="Your result" progress={1} progressClass="from-blue-400 to-purple-500" screenKey="summary">
        <section className="dl-rise rounded-card border border-white/10 bg-surface p-5 text-center text-white shadow-dl-md sm:p-6">
          <Trophy className="mx-auto h-12 w-12 text-purple-400" aria-hidden="true" />
          <div className="mt-2 text-5xl font-extrabold tabular-nums">{summary.percentage.toFixed(0)}%</div>
          <h2 className="mt-1 text-lg font-bold">{copy.title}</h2>
          <p className="mx-auto mt-1 max-w-md text-sm text-gray-300">{copy.message}</p>
          <div className="mt-5 grid grid-cols-3 gap-2 text-center">
            <div className="rounded-lg border border-green-500/40 bg-green-950/40 p-3"><div className="text-xs text-green-300">Swish</div><div className="text-xl font-bold text-green-400">{summary.swish}</div></div>
            <div className="rounded-lg border border-orange-500/40 bg-orange-950/40 p-3"><div className="text-xs text-orange-300">Brick</div><div className="text-xl font-bold text-orange-400">{summary.brick}</div></div>
            <div className="rounded-lg border border-red-500/40 bg-red-950/40 p-3"><div className="text-xs text-red-300">Airball</div><div className="text-xl font-bold text-red-400">{summary.airball}</div></div>
          </div>
          <p className="mt-3 text-xs text-gray-400">Level {summary.level} · {summary.seconds}s</p>
          <SavedNote newBest={summary.newBest} />
          <Button variant="primary" size="lg" className="mt-5 w-full" onClick={() => startLevel(summary.level)}>Replay level {summary.level}</Button>
          <div className="mt-3 grid grid-cols-2 gap-3">
            <Button variant="line" size="lg" className="px-3 text-white" onClick={() => setSummary(null)}>Choose level</Button>
            <Button variant="line" size="lg" className="px-3 text-white" onClick={() => navigate('/games')}>Back to games</Button>
          </div>
        </section>
        <div className="mt-4"><TopScores results={best3} /></div>
      </GameShell>
    );
  }

  // ---------------------------------------------------------------------------------------------------- play
  if (!run || !challenge) return null;
  const cfg = shotLevel(run.level);
  const mood = MOOD_HINTS[challenge.mood];
  const secondsLeft = Math.ceil(msLeft / 1000);
  const urgent = secondsLeft <= 10;
  const info = score ? SHOT_RESULTS[score.result] : null;

  return (
    <GameShell
      title="Shoot Your Shot"
      status={`${run.index + 1}/${run.challenges.length}`}
      progress={(run.index + (step === 'scored' ? 1 : 0)) / run.challenges.length}
      progressClass="from-blue-400 to-purple-500"
      screenKey={`shot-${run.index}`}
    >
      {run.index === 0 && run.fresh && <FreshNote what="profile in this mix" />}
      <div key={challenge.id} className="dl-rise">
        <section className="rounded-card border border-white/10 bg-surface p-4 text-white">
          <div className="flex items-start gap-4">
            <div className="text-5xl leading-none" aria-hidden="true">{challenge.image}</div>
            <div className="min-w-0 flex-1">
              <h2 className="text-2xl font-bold leading-tight">{challenge.name}</h2>
              <p className="mt-1 text-sm leading-relaxed text-gray-300">{challenge.bio}</p>
            </div>
          </div>
          <blockquote className="mt-3 rounded-lg border border-blue-500/30 bg-blue-950/40 p-3 text-sm text-gray-100">&ldquo;{challenge.prompt}&rdquo;</blockquote>
          <p className="mt-3 text-xs text-gray-400">
            <span className="mr-1.5 rounded-full bg-white/10 px-2 py-0.5 font-semibold text-gray-200">{t(`${mood.key}.label`, mood.label)}</span>
            {t(`${mood.key}.hint`, mood.hint)}
          </p>
        </section>

        {step === 'ready' && (
          <section className="mt-4 rounded-card border border-orange-500/30 bg-orange-950/30 p-4 text-center text-white">
            <Target className="mx-auto mb-2 h-10 w-10 text-orange-400" aria-hidden="true" />
            <h3 className="text-lg font-bold">Ready to shoot your shot?</h3>
            <p className="mt-1 mb-4 text-sm text-gray-300">
              You have {cfg.timeLimit} seconds to write ONE message that makes {challenge.name} want to reply. No edits, no second chances.
            </p>
            <Button variant="primary" size="lg" className="w-full" onClick={begin}>Start timer</Button>
          </section>
        )}

        {step === 'writing' && (
          <section className="mt-4">
            <div className="mb-2 flex items-center justify-between text-white">
              <span className="flex items-center gap-2 text-sm font-medium text-gray-200"><Zap className="h-4 w-4 text-orange-400" aria-hidden="true" />Time left</span>
              <span role="timer" aria-live="off" className={`text-2xl font-bold tabular-nums ${urgent ? 'text-red-400' : ''}`}>{secondsLeft}s</span>
            </div>
            <div className="mb-3 h-2 overflow-hidden rounded-full bg-white/10">
              <div
                className={`h-full w-full origin-left rounded-full ${urgent ? 'bg-red-500' : 'bg-blue-500'}`}
                style={{ transform: `scaleX(${Math.max(0, Math.min(1, msLeft / (cfg.timeLimit * 1000)))})`, transition: `transform ${TICK_MS}ms linear` }}
              />
            </div>
            <label htmlFor="shot-message" className="mb-2 block text-sm font-semibold text-gray-200">Your ONE shot</label>
            <Textarea
              id="shot-message"
              ref={inputRef}
              value={message}
              onChange={(e) => { setMessage(e.target.value); messageRef.current = e.target.value; }}
              placeholder={`Message ${challenge.name}...`}
              className="min-h-32 resize-none border-pink-500/30 bg-black/60 text-base text-white placeholder:text-gray-500"
              maxLength={MAX_LENGTH}
            />
            <div className="mt-1 text-right text-xs text-gray-400">{message.length}/{MAX_LENGTH}</div>
            <Button variant="primary" size="lg" className="mt-2 w-full" onClick={submit} disabled={!message.trim()}>Send message</Button>
          </section>
        )}

        {step === 'scored' && info && score && (
          <section ref={resultRef} className={`dl-rise mt-4 scroll-mb-4 rounded-card border-2 bg-neutral-900 p-4 text-center text-white ${resultTone[score.result].card}`}>
            <div className="text-5xl" aria-hidden="true">{info.emoji}</div>
            <h3 className="mt-2 text-2xl font-bold">{info.title}</h3>
            <p className="mt-1 text-sm leading-relaxed text-gray-300">{info.message}</p>
            {sentText && (
              <div className="mt-4 rounded-lg border border-white/10 bg-black/60 p-3 text-left">
                <p className="mb-1 text-xs font-semibold text-gray-400">Your message</p>
                <p className="break-words text-sm text-gray-100">&ldquo;{sentText}&rdquo;</p>
              </div>
            )}
            {score.tips.length > 0 && (
              <div className="mt-3 rounded-lg border border-white/10 bg-white/[0.04] p-3 text-left">
                <p className="mb-1 text-xs font-semibold text-pink-300">{t('games.shot.helpTitle', 'What would have helped')}</p>
                <ul className="space-y-1 text-sm text-gray-200">
                  {score.tips.map((tip) => <li key={tip}>{shotTipText(tip, challenge)}</li>)}
                </ul>
              </div>
            )}
            <Button variant={resultTone[score.result].button} size="lg" className="mt-4 w-full" onClick={next}>
              {run.index + 1 < run.challenges.length ? 'Next challenge' : 'See results'}
            </Button>
          </section>
        )}
      </div>
    </GameShell>
  );
};

export default ShootYourShot;

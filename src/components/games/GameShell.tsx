import React, { useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowLeft, Home } from 'lucide-react';
import { IconButton } from '@/components/ui/icon-button';
import { Button } from '@/components/ui/button';

/**
 * Shared frame for the solo mini-games: the same black header with Home / Back to games as the original three
 * games, an always-present progress track (so screens never shift when it shows or hides) and a scrolling body
 * that jumps back to the top whenever `screenKey` changes.
 */
interface GameShellProps {
  title: string;
  /** Short status next to the title, e.g. "4/12". */
  status?: string;
  /** 0..1; omit to hide the bar (its space stays reserved). */
  progress?: number;
  /** Tailwind gradient classes for the progress fill. */
  progressClass?: string;
  /** Changing this scrolls the body back to the top (new screen / next question). */
  screenKey?: string | number;
  /** Optional control on the right of the header (for example a clear-scores button). */
  action?: React.ReactNode;
  children: React.ReactNode;
}

export const GameShell = ({ title, status, progress, progressClass = 'from-pink-500 to-purple-600', screenKey, action, children }: GameShellProps) => {
  const navigate = useNavigate();
  const bodyRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    bodyRef.current?.scrollTo({ top: 0 });
  }, [screenKey]);

  const showProgress = typeof progress === 'number';
  const fill = Math.max(0, Math.min(1, progress ?? 0));

  return (
    <div className="h-screen w-full bg-black flex flex-col">
      <header className="bg-black border-b border-pink-500/30 shadow-sm z-10" style={{ paddingTop: 'clamp(8px, env(safe-area-inset-top, 8px), 72px)' }}>
        <div className="max-w-2xl mx-auto px-3 sm:px-4 py-2.5">
          <div className="flex items-center gap-1.5 sm:gap-2">
            <IconButton aria-label="Home" title="Home" className="text-white" onClick={() => navigate('/')}>
              <Home />
            </IconButton>
            <IconButton aria-label="Back to games" title="Back to games" className="text-white" onClick={() => navigate('/games')}>
              <ArrowLeft />
            </IconButton>
            <div className="min-w-0 flex-1 pl-1">
              <p className="text-sm font-bold bg-gradient-to-r from-pink-500 to-purple-600 bg-clip-text text-transparent leading-tight">DripLove</p>
              <h1 className="text-sm text-gray-200 font-medium truncate leading-tight">{title}</h1>
            </div>
            {status ? <div className="shrink-0 text-xs font-semibold text-gray-300 tabular-nums">{status}</div> : null}
            {action ? <div className="shrink-0">{action}</div> : null}
          </div>
        </div>
        <div className="max-w-2xl mx-auto px-4 pb-2" aria-hidden={!showProgress}>
          <div className={`h-1.5 rounded-full overflow-hidden transition-opacity [transition-duration:var(--dl-dur)] ${showProgress ? 'bg-white/10 opacity-100' : 'opacity-0'}`}>
            <div
              className={`h-full w-full origin-left rounded-full bg-gradient-to-r ${progressClass} transition-transform [transition-duration:var(--dl-dur-slow)] [transition-timing-function:var(--dl-ease-out)] motion-reduce:transition-none`}
              style={{ transform: `scaleX(${fill})` }}
            />
          </div>
        </div>
      </header>

      <main ref={bodyRef} className="flex-1 overflow-y-auto overflow-x-hidden overscroll-contain">
        <div className="max-w-2xl mx-auto px-4 pt-4" style={{ paddingBottom: 'calc(env(safe-area-inset-bottom, 0px) + 32px)' }}>
          {children}
        </div>
      </main>
    </div>
  );
};

/** "Play again" + "Back to games", the same pair every game ends with. */
export const EndActions = ({ onPlayAgain, playAgainLabel = 'Play again', children }: { onPlayAgain: () => void; playAgainLabel?: string; children?: React.ReactNode }) => {
  const navigate = useNavigate();
  return (
    <div className="flex flex-col min-[360px]:flex-row gap-3">
      <Button variant="primary" size="lg" className="flex-1 px-4" onClick={onPlayAgain}>
        {playAgainLabel}
      </Button>
      {children}
      <Button variant="line" size="lg" className="flex-1 px-4 text-white" onClick={() => navigate('/games')}>
        Back to games
      </Button>
    </div>
  );
};

/** Intro card used by every game's start screen. */
export const IntroCard = ({ emoji, title, lines, children }: { emoji: string; title: string; lines: string[]; children?: React.ReactNode }) => (
  <section className="dl-rise rounded-card border border-white/10 bg-surface p-5 sm:p-6 text-white shadow-dl-md">
    <div className="text-5xl mb-3" aria-hidden="true">{emoji}</div>
    <h2 className="text-2xl font-bold mb-2">{title}</h2>
    <ul className="space-y-1.5 mb-5">
      {lines.map((line) => (
        <li key={line} className="flex gap-2 text-sm text-gray-300 leading-relaxed">
          <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-pink-500" aria-hidden="true" />
          <span>{line}</span>
        </li>
      ))}
    </ul>
    {children}
  </section>
);

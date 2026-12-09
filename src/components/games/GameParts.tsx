import React from 'react';
import { useTranslation } from 'react-i18next';
import { Check, RotateCw, Shuffle, Star, WifiOff } from 'lucide-react';
import { Button } from '@/components/ui/button';
import type { LocalGameResult } from '@/utils/gameStorage';

/** Small pieces shared by the level-based games (Test Your Toast, Shoot Your Shot, Red Flag or Green Flag). */

/** Shown on the first screen of a round when the player has been through everything and the pool was reshuffled. */
export const FreshNote = ({ what }: { what: string }) => {
  const { t } = useTranslation();
  return (
    <p role="status" className="dl-rise mb-3 flex items-start gap-2 rounded-xl border border-pink-500/30 bg-pink-500/[0.08] px-3 py-2 text-[13px] leading-snug text-pink-100">
      <Shuffle className="mt-0.5 h-4 w-4 shrink-0 text-pink-300" aria-hidden="true" />
      <span>{t('games.freshShuffle', "You've been through every {{what}}. Here's a fresh shuffle.", { what })}</span>
    </p>
  );
};

interface LevelCardProps {
  level: number;
  name: string;
  /** For example "Easy - 5 questions". */
  detail: string;
  /** Tailwind classes for the filled stars, for example "fill-yellow-400 text-yellow-400". */
  starClass: string;
  best?: number;
  /** Optional small tag such as "Sudden death". */
  badge?: string;
  onClick: () => void;
}

export const LevelCard = ({ level, name, detail, starClass, best, badge, onClick }: LevelCardProps) => (
  <button
    type="button"
    onClick={onClick}
    className="dl-press flex min-h-[72px] w-full items-center gap-3 rounded-2xl border border-white/10 bg-white/[0.04] px-4 py-3 text-left text-white transition-colors [transition-duration:var(--dl-dur-fast)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-pink-500 [@media(hover:hover)]:hover:border-pink-500/60"
  >
    <div className="min-w-0 flex-1">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
        <span className="text-base font-bold">Level {level}</span>
        <span className="text-sm text-gray-300">{name}</span>
        <span className="flex gap-0.5" aria-hidden="true">
          {Array.from({ length: level }).map((_, i) => <Star key={i} className={`h-3 w-3 ${starClass}`} />)}
        </span>
      </div>
      <p className="mt-0.5 text-[13px] text-gray-300">
        {detail}
        {badge ? <span className="ml-2 inline-block rounded-full bg-white/10 px-2 py-0.5 text-[11px] font-semibold text-orange-200">{badge}</span> : null}
      </p>
    </div>
    <div className="min-w-[44px] shrink-0 text-right">
      <div className="text-sm font-semibold tabular-nums">{typeof best === 'number' ? `${best.toFixed(0)}%` : '-'}</div>
      <div className="text-[11px] text-gray-400">Best</div>
    </div>
  </button>
);

export const TopScores = ({ results }: { results: LocalGameResult[] }) => {
  if (results.length === 0) return null;
  return (
    <section className="rounded-card border border-white/10 bg-surface p-4 text-white">
      <h2 className="mb-2 text-sm font-semibold">Your top 3 on this device</h2>
      <div className="space-y-1.5">
        {results.map((r, idx) => (
          <div key={`${r.playedAt}-${idx}`} className="flex items-center justify-between text-sm">
            <span className="text-gray-200">Level {r.level} · {r.percentage.toFixed(0)}%</span>
            <span className="text-gray-400">{new Date(r.playedAt).toLocaleDateString()}</span>
          </div>
        ))}
      </div>
    </section>
  );
};

/** Asks before wiping the saved scores, so one stray tap on the bin cannot do it. */
export const ConfirmClear = ({ onConfirm, onCancel }: { onConfirm: () => void; onCancel: () => void }) => {
  const { t } = useTranslation();
  return (
    <section role="alertdialog" aria-label={t('games.clearTitle', 'Clear your scores?')} className="dl-rise mb-4 rounded-card border border-red-500/40 bg-red-500/[0.08] p-4 text-white">
      <p className="text-sm leading-relaxed">{t('games.clearBody', "Clear your scores for this game? This can't be undone.")}</p>
      <div className="mt-3 flex gap-3">
        <Button variant="danger" size="md" className="flex-1" onClick={onConfirm}>{t('games.clearYes', 'Clear scores')}</Button>
        <Button variant="line" size="md" className="flex-1 text-white" onClick={onCancel}>{t('games.clearKeep', 'Keep them')}</Button>
      </div>
    </section>
  );
};

/** When the questions could not be loaded (offline, a flaky connection): say so and offer a retry. */
export const LoadError = ({ onRetry }: { onRetry: () => void }) => {
  const { t } = useTranslation();
  return (
    <section role="alert" className="dl-rise rounded-card border border-white/10 bg-surface p-6 text-center text-white">
      <WifiOff className="mx-auto mb-3 h-10 w-10 text-orange-300" aria-hidden="true" />
      <h2 className="text-lg font-bold">{t('games.loadFailedTitle', "Couldn't load the game")}</h2>
      <p className="mt-1 mb-4 text-sm text-gray-300">{t('games.loadFailedBody', 'Check your connection and try again.')}</p>
      <Button variant="primary" size="lg" className="w-full" onClick={onRetry}><RotateCw /> {t('games.tryAgain', 'Try again')}</Button>
    </section>
  );
};

/** A calm line on a result screen that says the score is stored (replaces a toast that repeated the result). */
export const SavedNote = ({ newBest }: { newBest: boolean }) => {
  const { t } = useTranslation();
  return (
    <p className="mt-3 flex items-center justify-center gap-1.5 text-xs text-gray-400">
      <Check className="h-3.5 w-3.5 text-emerald-300" aria-hidden="true" />
      {newBest ? <span className="font-semibold text-emerald-300">{t('games.newBest', 'New best!')}</span> : null}
      <span>{t('games.saved', 'Saved to your scores on this device.')}</span>
    </p>
  );
};

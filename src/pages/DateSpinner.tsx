import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Check, Copy, Heart, RotateCw, ShieldCheck, SlidersHorizontal } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useAllowScreenshots } from '@/hooks/useAllowScreenshots';
import { GameShell, EndActions, IntroCard } from '@/components/games/GameShell';
import { FreshNote } from '@/components/games/GameParts';
import { revealResult, tapLight, tapSelect } from '@/components/games/gameFeel';
import { loadSeen, saveSeen } from '@/games/random';
import {
  BUDGETS, IDEAS, MAX_SAVED, SAFETY_TIP, VIBES, budgetLabel, filterIdeas, inviteLine, spinIdea, toggleSaved,
  type Budget, type DateIdea, type Filters, type Vibe,
} from '@/games/dateSpinner';

const GAME = 'date-spinner';
const SPIN_MS = 1500;

const prefersReducedMotion = () =>
  typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

// ---- the wheel: 8 slices, purely decorative (the idea is picked before it spins) ----
const SLICE_COLORS = ['#ec4899', '#a855f7', '#f472b6', '#7c3aed', '#db2777', '#c084fc', '#be185d', '#9333ea'];
const SLICE_EMOJI = ['🌿', '⚡', '🎨', '🍜', '☕', '🎳', '📸', '🍦'];
const R = 100;
const slicePath = (i: number) => {
  const a0 = ((i * 45 - 90) * Math.PI) / 180;
  const a1 = (((i + 1) * 45 - 90) * Math.PI) / 180;
  return `M0 0 L${(R * Math.cos(a0)).toFixed(2)} ${(R * Math.sin(a0)).toFixed(2)} A${R} ${R} 0 0 1 ${(R * Math.cos(a1)).toFixed(2)} ${(R * Math.sin(a1)).toFixed(2)} Z`;
};
const emojiPos = (i: number) => {
  const a = (((i + 0.5) * 45 - 90) * Math.PI) / 180;
  return { x: 64 * Math.cos(a), y: 64 * Math.sin(a) };
};

const Wheel = ({ rotation, spinning, onSpin, onSettled }: { rotation: number; spinning: boolean; onSpin: () => void; onSettled: () => void }) => (
  <div className="relative mx-auto h-44 w-44 min-[400px]:h-52 min-[400px]:w-52">
    <div className="absolute left-1/2 -top-1 z-10 h-0 w-0 -translate-x-1/2 border-x-[10px] border-t-[16px] border-x-transparent border-t-white drop-shadow" aria-hidden="true" />
    <button
      type="button"
      onClick={onSpin}
      disabled={spinning}
      aria-label="Spin the wheel"
      className="h-full w-full rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-pink-400 focus-visible:ring-offset-2 focus-visible:ring-offset-black"
    >
      <svg
        viewBox="-104 -104 208 208"
        className="h-full w-full motion-reduce:!transition-none"
        style={{
          transform: `rotate(${rotation}deg)`,
          transition: `transform ${SPIN_MS}ms cubic-bezier(0.15, 0.7, 0.2, 1)`,
          willChange: spinning ? 'transform' : undefined,
        }}
        onTransitionEnd={onSettled}
        aria-hidden="true"
      >
        <circle r="103" fill="#111" stroke="rgba(255,255,255,0.15)" strokeWidth="2" />
        {SLICE_COLORS.map((color, i) => <path key={color} d={slicePath(i)} fill={color} />)}
        {SLICE_EMOJI.map((e, i) => {
          const p = emojiPos(i);
          return <text key={e} x={p.x} y={p.y} fontSize="22" textAnchor="middle" dominantBaseline="central">{e}</text>;
        })}
      </svg>
    </button>
    {/* The hub stays upright while the wheel turns. */}
    <div className="pointer-events-none absolute inset-0 flex items-center justify-center" aria-hidden="true">
      <div className="flex h-[22%] w-[22%] items-center justify-center rounded-full border-2 border-white/30 bg-neutral-950 text-[11px] font-bold tracking-wide text-white">
        SPIN
      </div>
    </div>
  </div>
);

const Chip = ({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) => (
  <button
    type="button"
    role="radio"
    aria-checked={active}
    onClick={() => { tapSelect(); onClick(); }}
    className={`min-h-[44px] rounded-full border px-4 text-sm font-medium transition-[transform,border-color,background-color] [transition-duration:var(--dl-dur-fast)] [transition-timing-function:var(--dl-ease-out)] active:scale-[0.97] motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-pink-500 ${
      active ? 'border-pink-500 bg-pink-500/20 text-white' : 'border-white/15 bg-white/[0.04] text-gray-200 [@media(hover:hover)]:hover:border-pink-500/50'
    }`}
  >
    {children}
  </button>
);

const IdeaCard = ({ idea }: { idea: DateIdea }) => {
  const vibe = VIBES.find((v) => v.id === idea.vibe);
  return (
    <article className="rounded-card border border-white/10 bg-surface p-4 sm:p-5 text-white">
      <div className="flex items-start gap-3">
        <span className="text-4xl leading-none" aria-hidden="true">{idea.emoji}</span>
        <div className="min-w-0">
          <h2 className="text-xl font-bold leading-tight">{idea.title}</h2>
          <div className="mt-1.5 flex flex-wrap gap-1.5 text-[11px] font-medium">
            <span className="rounded-full bg-white/10 px-2 py-0.5 text-gray-200">{vibe?.emoji} {vibe?.label}</span>
            <span className="rounded-full bg-white/10 px-2 py-0.5 text-gray-200">{budgetLabel(idea.budget)}</span>
          </div>
        </div>
      </div>
      <p className="mt-3 text-[15px] text-gray-200 leading-relaxed">{idea.why}</p>
      <dl className="mt-3 space-y-3 text-sm">
        <div>
          <dt className="font-semibold text-pink-300">Make it great</dt>
          <dd className="mt-0.5 text-gray-200 leading-relaxed">{idea.tip}</dd>
        </div>
        <div>
          <dt className="font-semibold text-pink-300">Conversation starter</dt>
          <dd className="mt-1 rounded-xl bg-white/[0.06] border border-white/10 px-3 py-2.5 leading-relaxed">{idea.starter}</dd>
        </div>
      </dl>
    </article>
  );
};

const CopyInvite = ({ text }: { text: string }) => {
  const [copied, setCopied] = useState(false);
  if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) return null;
  return (
    <Button
      variant="soft"
      size="md"
      className="mt-2 w-full"
      onClick={async () => {
        try { await navigator.clipboard.writeText(text); setCopied(true); } catch { setCopied(false); }
      }}
    >
      {copied ? <><Check /> Copied</> : <><Copy /> Copy invite</>}
    </Button>
  );
};

type Phase = 'setup' | 'spin' | 'plan';

const DateSpinner = () => {
  useAllowScreenshots();
  const [phase, setPhase] = useState<Phase>('setup');
  const [filters, setFilters] = useState<Filters>({ vibe: 'any', budget: 'any' });
  const [current, setCurrent] = useState<DateIdea | null>(null);
  const [saved, setSaved] = useState<string[]>([]);
  const [spinning, setSpinning] = useState(false);
  const [rotation, setRotation] = useState(0);
  const seenRef = useRef<string[]>([]);
  const [fresh, setFresh] = useState(false);
  const pendingRef = useRef<DateIdea | null>(null);
  const fallbackRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    seenRef.current = loadSeen(GAME, IDEAS.map((i) => i.id));
    return () => {
      if (fallbackRef.current) clearTimeout(fallbackRef.current);
    };
  }, []);

  const settle = useCallback(() => {
    if (fallbackRef.current) { clearTimeout(fallbackRef.current); fallbackRef.current = null; }
    const idea = pendingRef.current;
    pendingRef.current = null;
    if (idea) { setCurrent(idea); tapSelect(); }
    setSpinning(false);
  }, []);

  const spin = useCallback((f: Filters = filters) => {
    if (pendingRef.current) return; // a spin is already in flight
    const spun = spinIdea(f, seenRef.current);
    if (!spun) return;
    seenRef.current = spun.seen;
    saveSeen(GAME, spun.seen);
    setFresh(spun.fresh);
    tapLight();
    pendingRef.current = spun.idea;
    if (prefersReducedMotion()) { settle(); return; }
    setSpinning(true);
    setRotation((r) => r + 1080 + 45 * Math.floor(Math.random() * 8) + 22);
    // transitionend can be skipped (tab hidden, element re-rendered) - never leave the spin hanging.
    fallbackRef.current = setTimeout(settle, SPIN_MS + 300);
  }, [filters, settle]);

  // Entering the spin screen spins once by itself. Two frames later, so the wheel has painted at rest first and the
  // rotation actually animates (a change in the same frame as the mount would just jump).
  const autoSpinRef = useRef(false);
  useEffect(() => {
    if (phase !== 'spin' || !autoSpinRef.current) return undefined;
    let second = 0;
    const first = requestAnimationFrame(() => {
      second = requestAnimationFrame(() => { autoSpinRef.current = false; spin(); });
    });
    return () => { cancelAnimationFrame(first); cancelAnimationFrame(second); };
  }, [phase, spin]);

  const startSpinning = () => {
    autoSpinRef.current = true;
    setCurrent(null);
    setPhase('spin');
  };

  const reset = () => {
    if (fallbackRef.current) { clearTimeout(fallbackRef.current); fallbackRef.current = null; }
    pendingRef.current = null;
    setSpinning(false);
    setSaved([]);
    setCurrent(null);
    setPhase('setup');
  };

  useEffect(() => {
    if (phase === 'plan') revealResult(true);
  }, [phase]);

  const poolSize = filterIdeas(filters).length;
  const savedIdeas = saved.map((id) => IDEAS.find((i) => i.id === id)).filter((i): i is DateIdea => !!i);

  if (phase === 'setup') {
    return (
      <GameShell title="First Date Spinner" screenKey="setup">
        <IntroCard
          emoji="🎡"
          title="Plan a great first date"
          lines={[
            'Pick a vibe and a budget, then spin for a date idea.',
            'Every idea comes with a tip and a conversation starter.',
            `Save up to ${MAX_SAVED} favourites and get a ready-to-send invite.`,
          ]}
        >
          <fieldset className="mb-4">
            <legend className="mb-2 text-sm font-semibold text-white">Vibe</legend>
            <div role="radiogroup" aria-label="Vibe" className="flex flex-wrap gap-2">
              <Chip active={filters.vibe === 'any'} onClick={() => setFilters((f) => ({ ...f, vibe: 'any' }))}>Any</Chip>
              {VIBES.map((v) => (
                <Chip key={v.id} active={filters.vibe === v.id} onClick={() => setFilters((f) => ({ ...f, vibe: v.id as Vibe }))}>
                  {v.emoji} {v.label}
                </Chip>
              ))}
            </div>
          </fieldset>
          <fieldset className="mb-5">
            <legend className="mb-2 text-sm font-semibold text-white">Budget</legend>
            <div role="radiogroup" aria-label="Budget" className="flex flex-wrap gap-2">
              <Chip active={filters.budget === 'any'} onClick={() => setFilters((f) => ({ ...f, budget: 'any' }))}>Any</Chip>
              {BUDGETS.map((b) => (
                <Chip key={b.id} active={filters.budget === b.id} onClick={() => setFilters((f) => ({ ...f, budget: b.id as Budget }))}>
                  {b.label}
                </Chip>
              ))}
            </div>
            <p className="mt-2 text-xs text-gray-400">{poolSize} ideas match.</p>
          </fieldset>
          <Button variant="primary" size="lg" className="w-full" onClick={startSpinning}>
            <RotateCw /> Spin
          </Button>
        </IntroCard>
      </GameShell>
    );
  }

  if (phase === 'plan') {
    return (
      <GameShell title="First Date Spinner" status="Your plan" progress={1} progressClass="from-pink-500 to-orange-400" screenKey="plan">
        <div className="dl-rise">
          <h2 className="text-2xl font-bold text-white">Your date plan</h2>
          <p className="mt-1 mb-4 text-sm text-gray-400">Suggest one with a real day. Specific plans get more yeses than "we should hang out sometime".</p>
          <div className="space-y-3">
            {savedIdeas.map((idea, i) => (
              <article key={idea.id} className="rounded-card border border-white/10 bg-surface p-4 text-white">
                <div className="flex items-center gap-3">
                  <span className="text-3xl leading-none" aria-hidden="true">{idea.emoji}</span>
                  <div className="min-w-0">
                    <p className="text-xs font-semibold text-pink-300">Option {i + 1} · {budgetLabel(idea.budget)}</p>
                    <h3 className="font-bold leading-tight">{idea.title}</h3>
                  </div>
                </div>
                <p className="mt-3 rounded-xl bg-white/[0.06] border border-white/10 px-3 py-2.5 text-[15px] leading-relaxed">{inviteLine(idea)}</p>
                <p className="mt-2 text-xs text-gray-400">On the day, try: {idea.starter}</p>
                <CopyInvite text={inviteLine(idea)} />
              </article>
            ))}
          </div>
          <div className="mt-4 flex gap-3 rounded-card border border-emerald-500/30 bg-emerald-500/[0.07] p-4 text-sm text-emerald-100">
            <ShieldCheck className="h-5 w-5 shrink-0 text-emerald-300" aria-hidden="true" />
            <p className="leading-relaxed">{SAFETY_TIP}</p>
          </div>
          <div className="mt-5">
            <EndActions onPlayAgain={reset} playAgainLabel="Plan another" />
          </div>
        </div>
      </GameShell>
    );
  }

  const isSaved = !!current && saved.includes(current.id);
  const full = saved.length >= MAX_SAVED;

  return (
    <GameShell
      title="First Date Spinner"
      status={`Saved ${saved.length}/${MAX_SAVED}`}
      progress={saved.length / MAX_SAVED}
      progressClass="from-pink-500 to-orange-400"
      screenKey="spin"
    >
      <Wheel rotation={rotation} spinning={spinning} onSpin={() => spin()} onSettled={settle} />

      <div className="mt-5 grid grid-cols-2 gap-3">
        <Button variant="line" size="lg" className="px-3 text-white" onClick={() => spin()} disabled={spinning}>
          <RotateCw /> Spin again
        </Button>
        <Button
          variant={isSaved ? 'soft' : 'primary'}
          size="lg"
          className="px-3"
          disabled={spinning || !current || (!isSaved && full)}
          onClick={() => current && setSaved((s) => toggleSaved(s, current.id))}
          aria-pressed={isSaved}
        >
          <Heart className={isSaved ? 'fill-current' : ''} /> {isSaved ? 'Saved' : full ? 'Plan full' : 'Save'}
        </Button>
      </div>

      <div className="mt-4 min-h-[280px]">
        {fresh && !spinning && current && <FreshNote what="idea in this mix" />}
        {current ? (
          <div key={current.id} className={`dl-rise transition-opacity [transition-duration:var(--dl-dur)] ${spinning ? 'opacity-40' : 'opacity-100'}`}>
            <IdeaCard idea={current} />
          </div>
        ) : (
          <div className="flex min-h-[280px] items-center justify-center rounded-card border border-dashed border-white/15 text-sm text-gray-400">
            {spinning ? 'Finding a great idea...' : 'Tap the wheel to spin'}
          </div>
        )}
      </div>

      <div className="mt-4 flex flex-col min-[440px]:flex-row gap-3">
        <Button variant="primary" size="lg" className="flex-1 px-4" disabled={saved.length === 0 || spinning} onClick={() => setPhase('plan')}>
          {saved.length === 0 ? 'Save an idea to finish' : `See my plan (${saved.length})`}
        </Button>
        <Button variant="quiet" size="lg" className="flex-1 px-4 text-gray-300" onClick={() => setPhase('setup')} disabled={spinning}>
          <SlidersHorizontal /> Change filters
        </Button>
      </div>
    </GameShell>
  );
};

export default DateSpinner;

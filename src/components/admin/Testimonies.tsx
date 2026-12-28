import React, { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, Loader2, Quote, RefreshCw, Save, Settings2, ShieldAlert, Trash2 } from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { toast } from '@/hooks/use-toast';
import { supabase } from '@/integrations/supabase/client';
import { removeStoryMedia, signStoryMedia } from '@/services/followUps';
import {
  CONFIG_FIELDS,
  MILESTONE_LABEL,
  formatRate,
  parseStats,
  parseStories,
  sideLabel,
  validateConfig,
  type FollowUpStats,
  type StoryPartView,
  type StoryView,
  ROLLOUT_MODES,
  readMode,
  type RolloutMode,
} from './testimoniesModel';

// The generated Database types do not know these RPCs yet.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const rpc = (name: string, args?: Record<string, unknown>) => (supabase.rpc as any)(name, args) as Promise<{ data: unknown; error: { message: string } | null }>;

const fmtDate = (iso: string | null) => {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString(undefined, { month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' });
};

const Tile = ({ label, value, className }: { label: string; value: string | number; className: string }) => (
  <div className={`flex flex-col items-center justify-center rounded p-1.5 text-center ${className}`}>
    <span className="text-sm font-bold">{value}</span>
    <span className="text-[10px] leading-tight text-gray-600">{label}</span>
  </div>
);

const StatsStrip = ({ stats }: { stats: FollowUpStats }) => (
  <div className="grid grid-cols-3 gap-1.5 sm:grid-cols-6">
    {(['phone', 'handle', 'date', 'call'] as const).map((m) => (
      <Tile key={m} label={MILESTONE_LABEL[m]} value={(stats.milestones[m] ?? 0).toLocaleString()} className="bg-pink-50 text-pink-700" />
    ))}
    <Tile label="Follow-ups sent" value={stats.follow_ups_sent.toLocaleString()} className="bg-indigo-50 text-indigo-700" />
    <Tile label="Answered" value={stats.follow_ups_answered.toLocaleString()} className="bg-indigo-50 text-indigo-700" />
    <Tile label="Response rate" value={formatRate(stats.response_rate)} className="bg-teal-50 text-teal-700" />
    <Tile label="Stories received" value={stats.stories_received.toLocaleString()} className="bg-amber-50 text-amber-700" />
    <Tile label="Waiting to follow up" value={stats.waiting.toLocaleString()} className="bg-gray-50 text-gray-700" />
    <Tile label="Detection off" value={stats.opted_out.toLocaleString()} className="bg-gray-50 text-gray-700" />
  </div>
);

/** One member's part: name as it would be shown, feeling, note, photos/videos (signed links). */
const PartView = ({ part, urls }: { part: StoryPartView; urls: Record<string, string> }) => {
  const [open, setOpen] = useState<string | null>(null);
  return (
    <div className="space-y-2 rounded-lg border border-gray-200 bg-gray-50/60 p-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div className="text-sm font-semibold text-gray-900">
          {part.shown_as}
          {part.display_name !== 'first_name' && part.first_name && (
            <span className="ml-1.5 text-[11px] font-normal text-gray-500">(admin only: {part.first_name})</span>
          )}
        </div>
        <span className="text-[11px] text-gray-500">{fmtDate(part.submitted_at)}</span>
      </div>
      {part.feeling && (
        <div>
          <div className="text-[10px] font-semibold uppercase tracking-wide text-gray-500">How did you feel?</div>
          <p className="whitespace-pre-wrap text-sm text-gray-800" dir="auto">{part.feeling}</p>
        </div>
      )}
      {part.note && (
        <div>
          <div className="text-[10px] font-semibold uppercase tracking-wide text-gray-500">Their story</div>
          <p className="whitespace-pre-wrap text-sm text-gray-800" dir="auto">{part.note}</p>
        </div>
      )}
      {part.media.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {part.media.map((m) => {
            const url = urls[m.path];
            if (!url) return <div key={m.path} className="flex h-20 w-20 items-center justify-center rounded bg-gray-200 text-[10px] text-gray-500">Unavailable</div>;
            return m.type === 'video' ? (
              <video key={m.path} src={url} controls preload="metadata" className="h-40 max-w-full rounded bg-black" />
            ) : (
              <button key={m.path} type="button" onClick={() => setOpen(url)} className="overflow-hidden rounded focus:outline-none focus:ring-2 focus:ring-pink-400">
                <img src={url} alt={`Photo from ${part.shown_as}`} loading="lazy" className="h-20 w-20 object-cover" />
              </button>
            );
          })}
        </div>
      )}
      {!part.feeling && !part.note && part.media.length === 0 && <p className="text-xs text-gray-500">No content.</p>}
      {open && (
        <div role="dialog" aria-label="Photo" className="fixed inset-0 z-[100] flex items-center justify-center bg-black/80 p-4" onClick={() => setOpen(null)}>
          <img src={open} alt="" className="max-h-full max-w-full rounded" />
        </div>
      )}
    </div>
  );
};

const StoryCard = ({ story, urls, busy, onDelete }: {
  story: StoryView;
  urls: Record<string, string>;
  busy: boolean;
  onDelete: (story: StoryView) => void;
}) => {
  const [confirming, setConfirming] = useState(false);
  const side = sideLabel(story);
  return (
    <Card className="w-full">
      <CardContent className="space-y-3 p-3 sm:p-4">
        <div className="flex flex-wrap items-center gap-2">
          <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${side === 'Both sides' ? 'bg-pink-100 text-pink-700' : 'bg-gray-100 text-gray-700'}`}>{side}</span>
          <span className="ml-auto text-[11px] text-gray-500">{fmtDate(story.updated_at)}</span>
        </div>

        {story.parts.some((p) => p.safety_flag) && (
          <div className="flex gap-2 rounded-md border border-red-200 bg-red-50 p-2 text-xs text-red-900">
            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span>A block or report now exists between these members. Do not use this story.</span>
          </div>
        )}
        <div className={`grid gap-2 ${story.parts.length > 1 ? 'md:grid-cols-2' : ''}`}>
          {story.parts.map((p) => <PartView key={p.id} part={p} urls={urls} />)}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {confirming ? (
            <>
              <span className="text-xs text-gray-600">Delete this story and its photos for good?</span>
              <Button size="sm" variant="outline" className="h-8 text-xs" disabled={busy} onClick={() => setConfirming(false)}>Cancel</Button>
              <Button size="sm" variant="danger" className="h-8 text-xs" disabled={busy} onClick={() => onDelete(story)}>
                {busy && <Loader2 className="h-3 w-3 animate-spin" />}
                Delete
              </Button>
            </>
          ) : (
            <Button size="sm" variant="dangerSoft" className="h-8 text-xs" disabled={busy} onClick={() => setConfirming(true)}>
              <Trash2 className="h-3 w-3" />
              Delete
            </Button>
          )}
        </div>
      </CardContent>
    </Card>
  );
};

const ConfigCard = () => {
  const [values, setValues] = useState<Record<string, string>>({});
  const [mode, setMode] = useState<RolloutMode>('live');
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const apply = useCallback(({ data, error }: { data: unknown; error: { message: string } | null }) => {
    if (error || !data || typeof data !== 'object') {
      setState('error');
      return;
    }
    const cfg = data as Record<string, unknown>;
    setMode(readMode(cfg));
    const next: Record<string, string> = {};
    for (const f of CONFIG_FIELDS) next[f.key] = String(cfg[f.key] ?? '');
    setValues(next);
    setState('ready');
  }, []);

  const load = useCallback(() => rpc('admin_get_follow_up_config').then(apply), [apply]);

  useEffect(() => {
    let alive = true;
    void rpc('admin_get_follow_up_config').then((res) => {
      if (alive) apply(res);
    });
    return () => {
      alive = false;
    };
  }, [apply]);

  const save = async () => {
    const bad = validateConfig(values);
    setProblem(bad);
    if (bad) return;
    setSaving(true);
    const payload: Record<string, unknown> = { mode };
    for (const f of CONFIG_FIELDS) payload[f.key] = Number(values[f.key]);
    const { error } = await rpc('admin_set_follow_up_config', { p_config: payload });
    setSaving(false);
    if (error) {
      setProblem(error.message);
      return;
    }
    toast({ title: 'Saved', description: 'Follow-up timings updated.' });
    void load();
  };

  return (
    <Card className="w-full">
      <CardHeader className="pb-2">
        <CardTitle className="flex items-center text-base"><Settings2 className="mr-2 h-5 w-5" />Follow-up timings</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 pt-0">
        {state === 'loading' && <div className="flex items-center gap-2 text-xs text-gray-500"><Loader2 className="h-3 w-3 animate-spin" />Loading…</div>}
        {state === 'error' && (
          <div className="flex items-center gap-2 text-xs text-red-600">
            Could not load the settings.
            <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => { setState('loading'); void load(); }}>Retry</Button>
          </div>
        )}
        {state === 'ready' && (
          <>
            <div className="space-y-1.5 rounded-md border border-gray-200 p-2">
              <span className="block text-sm font-medium text-gray-900">Milestone detection & follow-ups</span>
              <div className="grid grid-cols-3 gap-1 rounded-md bg-gray-100 p-1" role="radiogroup" aria-label="Who follow-ups are on for">
                {ROLLOUT_MODES.map((m) => (
                  <button
                    key={m.value}
                    type="button"
                    role="radio"
                    aria-checked={mode === m.value}
                    onClick={() => setMode(m.value)}
                    className={`rounded px-2 py-1.5 text-xs font-medium transition-colors ${mode === m.value ? 'bg-white text-gray-900 shadow-sm' : 'text-gray-500 hover:text-gray-800'}`}
                  >
                    {m.label}
                  </button>
                ))}
              </div>
              <span className="block text-[11px] text-gray-500">{ROLLOUT_MODES.find((m) => m.value === mode)?.hint}</span>
            </div>
            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {CONFIG_FIELDS.map((f) => (
                <label key={f.key} className="block space-y-1">
                  <span className="block text-xs font-medium text-gray-800">{f.label}</span>
                  <Input
                    type="number"
                    inputMode="numeric"
                    min={f.min}
                    max={f.max}
                    value={values[f.key] ?? ''}
                    onChange={(e) => setValues((v) => ({ ...v, [f.key]: e.target.value }))}
                    className="h-8 bg-white text-sm"
                  />
                  <span className="block text-[10px] leading-snug text-gray-500">{f.hint} ({f.min}–{f.max})</span>
                </label>
              ))}
            </div>
            {problem && <p className="text-xs text-red-600" role="alert">{problem}</p>}
            <Button size="sm" disabled={saving} onClick={() => void save()} className="h-8 text-xs">
              {saving ? <Loader2 className="h-3 w-3 animate-spin" /> : <Save className="h-3 w-3" />}
              Save timings
            </Button>
          </>
        )}
      </CardContent>
    </Card>
  );
};

/** Admin "Testimonies": members' success stories, merged per match, collected here. */
const Testimonies: React.FC = () => {
  const [stories, setStories] = useState<StoryView[]>([]);
  const [stats, setStats] = useState<FollowUpStats | null>(null);
  const [urls, setUrls] = useState<Record<string, string>>({});
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  type Loaded = { list: Awaited<ReturnType<typeof rpc>>; st: Awaited<ReturnType<typeof rpc>> };
  const fetchAll = useCallback(
    async (): Promise<Loaded> => {
      const [list, st] = await Promise.all([
        rpc('admin_list_success_stories', { p_status: null }),
        rpc('admin_follow_up_stats'),
      ]);
      return { list, st };
    },
    []
  );

  const apply = useCallback(async ({ list, st }: Loaded, isAlive: () => boolean = () => true) => {
    if (list.error) {
      setError(list.error.message);
      setState('error');
      return;
    }
    setError(null);
    const parsed = parseStories(list.data).filter((st) => st.parts.length > 0); // withdrawn stories have nothing left to show
    setStories(parsed);
    if (!st.error) setStats(parseStats(st.data));
    setState('ready');
    const paths = parsed.flatMap((s) => s.parts.flatMap((p) => p.media.map((m) => m.path)));
    let signed: Record<string, string> = {};
    if (paths.length > 0) {
      try {
        signed = await signStoryMedia(paths);
      } catch {
        signed = {};
      }
    }
    if (isAlive()) setUrls(signed);
  }, []);

  const load = useCallback(() => fetchAll().then((res) => apply(res)), [fetchAll, apply]);

  useEffect(() => {
    let alive = true;
    void fetchAll().then((res) => {
      if (alive) void apply(res, () => alive);
    });
    return () => {
      alive = false;
    };
  }, [fetchAll, apply]);

  const reload = () => {
    setState('loading');
    void load();
  };

  const onDelete = async (story: StoryView) => {
    setBusyId(story.id);
    const paths = story.parts.flatMap((p) => p.media.map((m) => m.path));
    const { error: err } = await rpc('admin_delete_success_story', { p_story: story.id });
    if (err) {
      setBusyId(null);
      toast({ title: 'Could not delete the story', description: err.message, variant: 'destructive' });
      return;
    }
    await removeStoryMedia(paths); // retried on the next launch of this browser if it fails
    setBusyId(null);
    toast({ title: 'Story deleted' });
    reload();
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-base font-semibold text-white"><Quote className="h-5 w-5" />Testimonies</h2>
        <Button size="sm" variant="outline" className="h-8 bg-white text-xs" disabled={state === 'loading'} onClick={reload}>
          <RefreshCw className={`h-3 w-3 ${state === 'loading' ? 'animate-spin' : ''}`} />Refresh
        </Button>
      </div>

      <Card className="w-full">
        <CardHeader className="pb-2"><CardTitle className="text-base">Follow-ups & stories</CardTitle></CardHeader>
        <CardContent className="pt-0">
          {stats ? <StatsStrip stats={stats} /> : <div className="text-xs text-gray-500">{state === 'loading' ? 'Loading…' : 'Stats unavailable.'}</div>}
          <p className="mt-2 text-[10px] text-gray-500">Counts only: admins never see chat messages. Answers to follow-ups are private to each member.</p>
        </CardContent>
      </Card>

      {state === 'loading' && (
        <Card><CardContent className="flex items-center justify-center gap-2 p-6 text-sm text-gray-500"><Loader2 className="h-4 w-4 animate-spin" />Loading testimonies…</CardContent></Card>
      )}
      {state === 'error' && (
        <Card>
          <CardContent className="flex flex-col items-center gap-2 p-6 text-center">
            <AlertTriangle className="h-5 w-5 text-red-500" />
            <p className="text-sm text-gray-700">Could not load testimonies.</p>
            {error && <p className="text-xs text-gray-500">{error}</p>}
            <Button size="sm" variant="outline" className="h-8 text-xs" onClick={reload}>Retry</Button>
          </CardContent>
        </Card>
      )}
      {state === 'ready' && stories.length === 0 && (
        <Card>
          <CardContent className="p-6 text-center">
            <Quote className="mx-auto mb-2 h-6 w-6 text-gray-300" />
            <p className="text-sm font-medium text-gray-700">No testimonies yet</p>
            <p className="text-xs text-gray-500">Stories appear here when members share how their date went.</p>
          </CardContent>
        </Card>
      )}
      {state === 'ready' && stories.map((s) => (
        <StoryCard key={s.id} story={s} urls={urls} busy={busyId === s.id} onDelete={(st) => void onDelete(st)} />
      ))}

      <ConfigCard />
    </div>
  );
};

export default Testimonies;

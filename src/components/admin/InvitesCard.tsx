import React, { useCallback, useEffect, useState } from 'react';
import { ArrowRight, Gift, Loader2, RefreshCw } from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { toast } from '@/hooks/use-toast';
import { supabase } from '@/integrations/supabase/client';
import {
  INVITE_MODES,
  isMissingFunction,
  missingLabel,
  parseOverview,
  percent,
  statusClass,
  statusLabel,
  type InviteMode,
  type InviteOverview,
} from './invitesModel';

// The generated Database types do not know these RPCs yet.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const rpc = (name: string, args?: Record<string, unknown>) => (supabase.rpc as any)(name, args) as Promise<{ data: unknown; error: { message: string; code?: string } | null }>;

const fmtDate = (iso: string | null) => {
  if (!iso) return '-';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '-' : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
};

const Tile = ({ label, value, className }: { label: string; value: string | number; className: string }) => (
  <div className={`flex min-w-0 flex-col items-center justify-center rounded p-2 ${className}`}>
    <span className="text-base font-bold tabular-nums">{value}</span>
    <span className="break-words text-center text-[10px] leading-tight text-gray-600">{label}</span>
  </div>
);

type State = 'loading' | 'ready' | 'error' | 'unavailable';

/**
 * Admin > Dashboard > Invites: who is inviting, who joined, who got their Boost. Counts and names only (admins never see
 * chats). The rollout control decides who can invite: Off, Test accounts, Everyone.
 */
const InvitesCard: React.FC = () => {
  const [state, setState] = useState<State>('loading');
  const [data, setData] = useState<InviteOverview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [savingMode, setSavingMode] = useState<InviteMode | null>(null);

  const apply = useCallback(({ data: raw, error: err }: { data: unknown; error: { message: string; code?: string } | null }) => {
    if (err) {
      if (isMissingFunction(err)) {
        setState('unavailable');
        return;
      }
      setError(err.message);
      setState('error');
      return;
    }
    const parsed = parseOverview(raw);
    if (!parsed) {
      setError('The server sent something unexpected.');
      setState('error');
      return;
    }
    setData(parsed);
    setState('ready');
  }, []);

  const load = useCallback(() => rpc('admin_invite_overview', { p_days: 90 }).then(apply), [apply]);

  useEffect(() => {
    let alive = true;
    void rpc('admin_invite_overview', { p_days: 90 }).then((res) => {
      if (alive) apply(res);
    });
    return () => {
      alive = false;
    };
  }, [apply]);

  const reload = () => {
    setState('loading');
    void load();
  };

  const setMode = async (mode: InviteMode) => {
    if (!data || data.mode === mode) return;
    setSavingMode(mode);
    const { error: err } = await rpc('admin_set_invite_mode', { p_mode: mode });
    setSavingMode(null);
    if (err) {
      toast({ title: 'Could not change who can invite', description: err.message, variant: 'destructive' });
      return;
    }
    toast({ title: 'Saved', description: `Invites: ${INVITE_MODES.find((m) => m.value === mode)?.label}.` });
    void load();
  };

  return (
    <Card className="w-full">
      <CardHeader className="pb-2">
        <div className="flex items-center justify-between gap-2">
          <CardTitle className="flex min-w-0 items-center text-base"><Gift className="mr-2 h-5 w-5 shrink-0" />Invites</CardTitle>
          <Button size="sm" variant="outline" className="h-8 text-xs" disabled={state === 'loading'} onClick={reload}>
            <RefreshCw className={`h-3 w-3 ${state === 'loading' ? 'animate-spin' : ''}`} />Refresh
          </Button>
        </div>
      </CardHeader>
      <CardContent className="space-y-3 pt-0">
        {state === 'loading' && <div className="flex items-center gap-2 text-xs text-gray-500"><Loader2 className="h-3 w-3 animate-spin" />Loading…</div>}
        {state === 'unavailable' && (
          <p className="text-xs text-gray-500">Not available yet: the invite update has not been applied to the database.</p>
        )}
        {state === 'error' && (
          <div className="flex flex-wrap items-center gap-2 text-xs text-red-600">
            Could not load invites{error ? `: ${error}` : '.'}
            <Button size="sm" variant="outline" className="h-7 text-xs" onClick={reload}>Retry</Button>
          </div>
        )}
        {state === 'ready' && data && (
          <>
            <div className="space-y-1.5 rounded-md border border-gray-200 p-2">
              <span className="block text-sm font-medium text-gray-900">Who can invite</span>
              <div className="grid grid-cols-3 gap-1 rounded-md bg-gray-100 p-1" role="radiogroup" aria-label="Who can invite friends">
                {INVITE_MODES.map((m) => (
                  <button
                    key={m.value}
                    type="button"
                    role="radio"
                    aria-checked={data.mode === m.value}
                    disabled={savingMode !== null}
                    onClick={() => void setMode(m.value)}
                    className={`flex min-h-[32px] min-w-0 items-center justify-center gap-1 rounded px-1.5 py-1.5 text-center text-xs font-medium leading-tight transition-colors ${data.mode === m.value ? 'bg-white text-gray-900 shadow-sm' : 'text-gray-500 hover:text-gray-800'}`}
                  >
                    {savingMode === m.value && <Loader2 className="h-3 w-3 animate-spin" />}
                    {m.label}
                  </button>
                ))}
              </div>
              <span className="block text-[11px] text-gray-500">
                {INVITE_MODES.find((m) => m.value === data.mode)?.hint ?? 'Following the notifications rollout.'}
              </span>
            </div>

            <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4 lg:grid-cols-8">
              <Tile label="Links shared" value={data.linksShared} className="bg-pink-50 text-pink-700" />
              <Tile label="Friends joined" value={data.installs} className="bg-indigo-50 text-indigo-700" />
              <Tile label="Verified friends" value={data.verified} className="bg-teal-50 text-teal-700" />
              <Tile label="Boosts given" value={data.rewards} className="bg-emerald-50 text-emerald-700" />
              <Tile label="Waiting" value={data.waiting} className="bg-amber-50 text-amber-700" />
              <Tile label="Blocked (same phone)" value={data.blocked} className="bg-red-50 text-red-700" />
              <Tile label="Taken back" value={data.revoked} className="bg-gray-50 text-gray-700" />
              <Tile label="Friends still active at 30 days" value={percent(data.retention)} className="bg-purple-50 text-purple-700" />
            </div>
            <p className="text-[10px] text-gray-500">Last 90 days. Both get a free Boost when the friend has a complete profile and a verified face; 5 rewards a month per inviter.</p>

            <div>
              <h4 className="mb-1.5 text-xs font-semibold text-gray-800">Latest invites</h4>
              {data.recent.length === 0 ? (
                <p className="rounded-md border border-dashed border-gray-200 p-3 text-center text-xs text-gray-500">No invites yet.</p>
              ) : (
                <ul className="divide-y divide-gray-100 rounded-md border border-gray-200">
                  {data.recent.map((r) => (
                    <li key={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 p-2 text-xs">
                      {/* phone width: inviter and friend on their own lines, nothing cut off; wider: one line */}
                      <span className="flex w-full min-w-0 flex-col gap-0.5 sm:w-auto sm:flex-1 sm:flex-row sm:items-center sm:gap-1.5">
                        <span className="min-w-0 break-words"><span className="font-medium text-gray-900">{r.inviter}</span>{r.inviterEmail && <span className="text-gray-500"> ({r.inviterEmail})</span>}</span>
                        <span className="flex min-w-0 items-center gap-1.5">
                          <ArrowRight className="h-3 w-3 shrink-0 text-gray-400" aria-label="invited" />
                          <span className="min-w-0 break-words"><span className="font-medium text-gray-900">{r.friend}</span>{r.friendEmail && <span className="text-gray-500"> ({r.friendEmail})</span>}</span>
                        </span>
                      </span>
                      <span className={`max-w-full rounded-full px-2 py-0.5 text-[10px] font-semibold leading-tight ${statusClass(r.status)}`}>{statusLabel(r.status)}</span>
                      <span className="text-[10px] text-gray-500">Joined {fmtDate(r.redeemedAt)}{r.rewardedAt ? ` · Rewarded ${fmtDate(r.rewardedAt)}` : ''}</span>
                      {r.status === 'redeemed' && missingLabel(r.missing) && (
                        <span className="w-full text-[10px] text-amber-700">{missingLabel(r.missing)}</span>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </div>

            {data.top.length > 0 && (
              <div>
                <h4 className="mb-1.5 text-xs font-semibold text-gray-800">Top inviters</h4>
                <ul className="space-y-1">
                  {data.top.map((t, i) => (
                    <li key={`${t.email ?? t.name}-${i}`} className="flex flex-col gap-0.5 text-xs sm:flex-row sm:items-center sm:justify-between sm:gap-2">
                      <span className="min-w-0 break-words"><span className="font-medium text-gray-900">{t.name}</span>{t.email && <span className="text-gray-500"> ({t.email})</span>}</span>
                      <span className="tabular-nums text-gray-600 sm:shrink-0">{t.joined} joined · {t.rewarded} rewarded</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
};

export default InvitesCard;

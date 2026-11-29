import React, { useCallback, useEffect, useState } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { supabase } from '@/integrations/supabase/client';
import { isMissingRpcError } from '@/utils/profileColumns';
import { friendlyAdminError } from '@/utils/adminErrors';
import { failureRate, formatShare, pushAlert, share, type HealthLevel, type HealthSnapshot } from '@/utils/adminHealth';
import { Activity, AlertTriangle, RotateCw } from 'lucide-react';

const n = (v: number | null | undefined) => (Number(v) || 0).toLocaleString();

const LEVEL_CLASS: Record<HealthLevel, string> = {
  ok: 'bg-gray-50 border-gray-200',
  idle: 'bg-gray-50 border-gray-200',
  warn: 'bg-amber-50 border-amber-300',
  bad: 'bg-red-50 border-red-300',
};
const LEVEL_TEXT: Record<HealthLevel, string> = {
  ok: 'text-gray-900',
  idle: 'text-gray-500',
  warn: 'text-amber-800',
  bad: 'text-red-700',
};

const Tile: React.FC<{ label: string; level?: HealthLevel; children: React.ReactNode; note?: React.ReactNode }> = ({ label, level = 'ok', children, note }) => (
  <div className={`rounded-md border px-2 py-1.5 min-w-0 ${LEVEL_CLASS[level]}`}>
    <div className="text-[10px] text-gray-600 leading-tight">{label}</div>
    <div className={`text-xs font-semibold leading-snug ${LEVEL_TEXT[level]}`}>{children}</div>
    {note && <div className="text-[10px] text-gray-500 leading-tight mt-0.5">{note}</div>}
  </div>
);

/**
 * Dashboard "Health" card: is the app delivering right now? One small read-only RPC
 * (admin_health_snapshot) - pushes, phones, smart suggestions, thumbnails, email hold, broadcast queue.
 */
const HealthCard: React.FC = () => {
  const [snapshot, setSnapshot] = useState<HealthSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      let { data, error: rpcError } = await supabase.rpc('admin_health_snapshot' as never);
      // 57014 = statement timeout. The first call on a cold database can take a few seconds (it checks
      // ~12,000 photos for a thumbnail); measured: 3.7 s cold, then ~110 ms. One retry is enough.
      if (rpcError && (rpcError as { code?: string }).code === '57014') {
        ({ data, error: rpcError } = await supabase.rpc('admin_health_snapshot' as never));
      }
      if (rpcError) throw rpcError;
      setSnapshot(data as unknown as HealthSnapshot);
      setError(null);
    } catch (err) {
      console.error('Error loading health snapshot:', err);
      setError(isMissingRpcError(err)
        ? 'The health check needs the latest database update.'
        : friendlyAdminError(err, 'Could not load the health check.'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const hour = failureRate(snapshot?.push_1h?.sent, snapshot?.push_1h?.failed);
  const day = failureRate(snapshot?.push_24h?.sent, snapshot?.push_24h?.failed);
  const alert = snapshot ? pushAlert(snapshot) : null;
  // A bad day that has already recovered (the last hour is fine) is shown calmer than a live failure.
  const dayLevel: HealthLevel = day.level === 'idle' ? 'idle' : (day.level !== 'ok' && hour.level === 'ok' ? 'warn' : day.level);
  const thumbs = share(snapshot?.thumbnails?.with_thumbnail, snapshot?.thumbnails?.photos);
  const opened = share(snapshot?.smart_suggestions_24h?.opened, snapshot?.smart_suggestions_24h?.sent);
  const updated = snapshot?.generated_at ? new Date(snapshot.generated_at) : null;

  return (
    <Card className="w-full">
      <CardHeader className="pb-2">
        <div className="flex items-center justify-between gap-2">
          <CardTitle className="flex items-center text-base">
            <Activity className="w-5 h-5 mr-2" />
            Health
          </CardTitle>
          <div className="flex items-center gap-2 min-w-0">
            {updated && (
              <span className="text-[10px] text-gray-500 truncate">
                Updated {updated.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
              </span>
            )}
            <Button
              variant="outline"
              size="sm"
              onClick={load}
              disabled={loading}
              className="h-7 min-h-0 px-2 text-[11px]"
              aria-label="Refresh health"
            >
              <RotateCw className={`w-3 h-3 mr-1 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </Button>
          </div>
        </div>
      </CardHeader>
      <CardContent className="pt-0 space-y-2">
        {error && !snapshot && <p className="text-xs text-gray-600">{error}</p>}
        {!snapshot && !error && <p className="text-xs text-gray-500">Loading...</p>}

        {snapshot && (
          <>
            {alert && (
              <div
                role="alert"
                className={`flex items-start gap-2 rounded-md border px-2 py-1.5 text-xs ${alert.level === 'bad' ? 'bg-red-50 border-red-300 text-red-800' : 'bg-amber-50 border-amber-300 text-amber-900'}`}
              >
                <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
                <span>{alert.text}</span>
              </div>
            )}
            {error && <p className="text-[11px] text-red-600">{error} Showing the last numbers.</p>}

            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-1.5">
              <Tile
                label="Pushes - last hour"
                level={hour.level}
                note={hour.rate === null ? 'nothing sent' : `${formatShare(hour.rate)} failed`}
              >
                {n(snapshot.push_1h.sent)} sent · {n(snapshot.push_1h.failed)} failed
              </Tile>
              <Tile
                label="Pushes - last 24 hours"
                level={dayLevel}
                note={
                  <>
                    {day.rate === null ? 'nothing sent' : `${formatShare(day.rate)} failed`}
                    {` · ${n(snapshot.push_24h.held_back)} held back`}
                    {dayLevel === 'warn' && hour.level === 'ok' ? ' · last hour OK' : ''}
                  </>
                }
              >
                {n(snapshot.push_24h.sent)} sent · {n(snapshot.push_24h.failed)} failed
              </Tile>
              <Tile label="Phones with pushes on" note={`${n(snapshot.devices.people)} people`}>
                iOS {n(snapshot.devices.ios)} · Android {n(snapshot.devices.android)}
              </Tile>
              <Tile
                label="Smart suggestions - 24 hours"
                note={opened === null ? 'none sent' : `${formatShare(opened)} opened`}
              >
                {n(snapshot.smart_suggestions_24h.sent)} sent · {n(snapshot.smart_suggestions_24h.opened)} opened
              </Tile>
              <Tile
                label="Photo thumbnails"
                level={thumbs !== null && thumbs < 0.95 ? 'warn' : 'ok'}
                note={`${n(snapshot.thumbnails.with_thumbnail)} of ${n(snapshot.thumbnails.photos)} photos`}
              >
                {formatShare(thumbs)} have one
              </Tile>
              <Tile label="Emails on hold" note="bounced or unsubscribed">
                {n(snapshot.emails_on_hold)}
              </Tile>
              <Tile label="Broadcast queue" note="messages still waiting">
                {n(snapshot.broadcast_waiting)}
              </Tile>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
};

export default HealthCard;

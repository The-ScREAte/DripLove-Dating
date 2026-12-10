import { useCallback, useEffect, useRef, useState } from 'react';
import { Camera, Loader2, Search, User } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { fetchUsersWithoutPhotos, type NoPhotoReason, type NoPhotoUser } from '@/utils/adminNoPhotoUsers';

const PAGE = 50;

const REASON_LABEL: Record<NoPhotoReason, { text: string; className: string }> = {
  never_uploaded: { text: 'Never uploaded', className: 'bg-amber-500/90' },
  removed: { text: 'Photos removed', className: 'bg-red-500/90' },
  pending: { text: 'Photo waiting for approval', className: 'bg-blue-500/90' },
  unknown: { text: 'No live photo', className: 'bg-gray-500/90' },
};

const day = (iso: string | null): string => {
  if (!iso) return 'unknown';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? 'unknown' : d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
};

interface NoPhotoUsersTabProps {
  onViewProfile?: (userId: string) => void;
  deletedUserIds?: ReadonlySet<string>;
  /** Called with the real total so the tab label can show it. */
  onTotal?: (total: number) => void;
}

/**
 * Admin > Content > No photos: every member who has no live profile photo (these are ranked lower on Discover and
 * Circle until they add one). It is a live view, not a copy: a member leaves the list as soon as a photo goes live.
 */
const NoPhotoUsersTab = ({ onViewProfile, deletedUserIds, onTotal }: NoPhotoUsersTabProps) => {
  const [users, setUsers] = useState<NoPhotoUser[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const latest = useRef(0);

  const load = useCallback(
    async (search: string, offset: number) => {
      const ticket = ++latest.current;
      if (offset === 0) setLoading(true);
      else setLoadingMore(true);
      const page = await fetchUsersWithoutPhotos({ limit: PAGE, offset, search });
      if (ticket !== latest.current) return; // a newer search replaced this one
      setError(page.error);
      setTotal(page.total);
      setUsers((prev) => (offset === 0 ? page.users : [...prev, ...page.users.filter((u) => !prev.some((p) => p.id === u.id))]));
      if (!search && offset === 0 && !page.error) onTotal?.(page.total);
      setLoading(false);
      setLoadingMore(false);
    },
    [onTotal],
  );

  useEffect(() => {
    const t = setTimeout(() => void load(query, 0), query ? 300 : 0);
    return () => clearTimeout(t);
  }, [query, load]);

  const visible = users.filter((u) => !deletedUserIds?.has(u.id));

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 text-sm">
          <Camera className="w-4 h-4" />
          Members without a profile photo ({total})
        </CardTitle>
        <p className="text-xs text-gray-500">
          Nobody here has a live photo. On Discover and Circle they are shown less often, after members with photos, until
          they add one. This list is always current; a member leaves it as soon as a photo goes live.
        </p>
        <div className="relative pt-2">
          <Search className="absolute left-2.5 top-1/2 mt-1 h-3.5 w-3.5 -translate-y-1/2 text-gray-400" aria-hidden="true" />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search by name or email"
            aria-label="Search members without a photo"
            className="pl-8 text-sm"
          />
        </div>
      </CardHeader>
      <CardContent>
        {loading ? (
          <div className="flex items-center justify-center gap-2 py-6 text-sm">
            <Loader2 className="w-4 h-4 animate-spin" /> Loading...
          </div>
        ) : error ? (
          <div className="py-6 text-center text-sm text-red-500">
            {error}
            <div className="mt-2">
              <Button size="sm" variant="outline" onClick={() => void load(query, 0)}>Try again</Button>
            </div>
          </div>
        ) : visible.length === 0 ? (
          <div className="py-6 text-center text-sm text-gray-500">
            {query ? 'No one matches that search' : 'Everyone has a profile photo'}
          </div>
        ) : (
          <div className="space-y-2">
            {visible.map((u) => {
              const reason = REASON_LABEL[u.reason];
              const name = `${u.firstName} ${u.lastName}`.trim() || 'Unnamed member';
              return (
                <div key={u.id} className="flex items-center gap-3 rounded-lg border border-white/10 p-2.5">
                  <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-neutral-800 text-gray-400">
                    <User className="h-4 w-4" aria-hidden="true" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium">{name}</p>
                    <p className="truncate text-xs text-gray-500">{u.email || 'No email'}</p>
                    <p className="text-[11px] text-gray-500">
                      Joined {day(u.joinedAt)} · Last seen {day(u.lastSeenAt)}
                      {u.country ? ` · ${u.country}` : ''}
                    </p>
                    <div className="mt-1 flex flex-wrap gap-1">
                      <Badge className={`${reason.className} h-4 text-[10px]`}>{reason.text}</Badge>
                      {u.removedCount > 0 && <Badge variant="outline" className="h-4 text-[10px]">{u.removedCount} removed</Badge>}
                      {u.archived && <Badge variant="outline" className="h-4 text-[10px]">Archived</Badge>}
                      {u.accountStatus !== 'active' && <Badge variant="outline" className="h-4 text-[10px]">{u.accountStatus}</Badge>}
                    </div>
                  </div>
                  {onViewProfile && (
                    <Button size="sm" variant="outline" className="shrink-0" onClick={() => onViewProfile(u.id)}>
                      View
                    </Button>
                  )}
                </div>
              );
            })}
            {users.length < total && (
              <Button variant="outline" className="w-full" disabled={loadingMore} onClick={() => void load(query, users.length)}>
                {loadingMore ? 'Loading...' : `Load more (${total - users.length} left)`}
              </Button>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
};

export default NoPhotoUsersTab;

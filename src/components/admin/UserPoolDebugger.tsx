import React, { useState } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { supabase } from '@/integrations/supabase/client';
import { useToast } from '@/hooks/use-toast';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Label } from '@/components/ui/label';
import { calculateAge } from '@/utils/dateUtils';
import { calculateDistance } from '@/constants/locationData';
import {
  RefreshCw,
  Users,
  MapPin,
  Heart,
  X,
  Clock,
  Database,
  Server,
  AlertCircle,
  CheckCircle,
  Bell,
  Mail,
  CreditCard,
  Archive,
  ImageOff,
  Eye,
  EyeOff,
  Ban,
  Pause,
  Trash2,
  Loader2,
} from 'lucide-react';
import { getGenderFilter } from '@/utils/genderPreference';
import { fetchAllRows } from '@/hooks/useBatchFetch';
import { friendlyAdminError } from '@/utils/adminErrors';

interface UserPoolStats {
  totalUsers: number;
  activeUsers: number;
  archivedUsers: number;
  usersInAgeRange: number;
  usersInDistance: number;
  usersWithPreferenceMatch: number;
  likedUsers: number;
  blockedUsers: number;
  recentPasses: number;
  finalEligibleUsers: number;
}

interface SystemStats {
  pushTokens: number;
  activeSubscriptions: number;
  scheduledBroadcasts: number;
  pendingPayouts: number;
  recentMatches: number;
  recentLikes: number;
}

interface ProfileHealthIssue {
  userId: string;
  firstName: string;
  lastName: string;
  email: string;
  issues: string[];
  lastLoginAt?: string | null;
  accountStatus?: string | null;
}

interface HealthGroup {
  total: number;
  rows: ProfileHealthIssue[];
}

interface HealthStats {
  usersWithNoImages: HealthGroup;
  usersNeverSeen: HealthGroup;
  usersWithIncompleteProfiles: HealthGroup;
}

interface SearchRow {
  id: string;
  first_name: string | null;
  last_name: string | null;
  email: string | null;
  last_login_at: string | null;
  account_status: string;
  photo_count: number | null;
  profile_completion: number | null;
  likes_received: number | null;
  passes_received: number | null;
  total_count: number;
}

const HEALTH_ROWS = 50;

interface Props {
  currentUserId: string;
  userPreferences?: {
    min_age?: number;
    max_age?: number;
    max_distance?: number;
    preference?: string;
    latitude?: number;
    longitude?: number;
  };
  onViewProfile?: (userId: string) => void;
  /** Hold / Block through the Users tab's confirmed, audited flow (admin_update_account_status). Resolves true when changed. */
  onSetAccountStatus?: (userId: string, name: string, status: 'on_hold' | 'blocked', currentStatus?: string | null) => Promise<boolean>;
}

const UserPoolDebugger: React.FC<Props> = ({ currentUserId, userPreferences, onViewProfile, onSetAccountStatus }) => {
  const [stats, setStats] = useState<UserPoolStats | null>(null);
  const [systemStats, setSystemStats] = useState<SystemStats | null>(null);
  const [healthStats, setHealthStats] = useState<HealthStats | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [activeTab, setActiveTab] = useState<'userPool' | 'system' | 'health'>('userPool');
  const [activityFilter, setActivityFilter] = useState<string>('all');
  const [actionLoading, setActionLoading] = useState<Record<string, boolean>>({});
  const { toast } = useToast();

  const formatLastLogin = (lastLoginAt: string | null | undefined): string => {
    if (!lastLoginAt) return 'Never';
    
    const loginDate = new Date(lastLoginAt);
    const now = new Date();
    const diffMs = now.getTime() - loginDate.getTime();
    const diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24));
    
    if (diffDays === 0) return 'Today';
    if (diffDays === 1) return '1d ago';
    if (diffDays < 7) return `${diffDays}d ago`;
    if (diffDays < 30) return `${Math.floor(diffDays / 7)}w ago`;
    return `${Math.floor(diffDays / 30)}mo ago`;
  };

  const analyzeUserPool = async () => {
    if (!currentUserId) return;
    
    setIsLoading(true);
    try {
      const [
        { count: totalUsersCount },
        { count: activeUsersCount },
        { count: archivedUsersCount },
        likedUsers,
        blockedUsers,
        recentPasses
      ] = await Promise.all([
        supabase
          .from('profiles')
          .select('id', { count: 'exact', head: true })
          .neq('id', currentUserId)
          .eq('is_admin', false),
        supabase
          .from('profiles')
          .select('id', { count: 'exact', head: true })
          .neq('id', currentUserId)
          .eq('account_status', 'active')
          .eq('is_admin', false)
          .eq('is_archived', false),
        supabase
          .from('profiles')
          .select('id', { count: 'exact', head: true })
          .neq('id', currentUserId)
          .eq('is_archived', true)
          .eq('is_admin', false),
        fetchAllRows<{ liked_id: string }>('likes', 'liked_id', [
          { column: 'liker_id', op: 'eq', value: currentUserId }
        ]),
        fetchAllRows<{ blocked_id: string; blocker_id: string }>('blocks', 'blocked_id, blocker_id', [
          { column: '', op: 'or', value: `blocker_id.eq.${currentUserId},blocked_id.eq.${currentUserId}` }
        ]),
        supabase
          .from('passes')
          .select('passed_id')
          .eq('passer_id', currentUserId)
          .gte('passed_at', new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString())
      ]);

      const preferences = userPreferences || {};
      const minAge = preferences.min_age || 18;
      const maxAge = preferences.max_age || 99;

      const likedUserIds = likedUsers?.map(like => like.liked_id) || [];
      const blockedUserIds = blockedUsers?.flatMap(block => [block.blocked_id, block.blocker_id]) || [];
      const recentPassIds = recentPasses.data?.map(pass => pass.passed_id) || [];

      const allProfiles = await fetchAllRows<{
        id: string;
        gender: string;
        date_of_birth: string;
        latitude: number;
        longitude: number;
        account_status: string;
        is_admin: boolean;
        is_archived: boolean;
      }>('profiles', 'id, gender, date_of_birth, latitude, longitude, account_status, is_admin, is_archived', [
        { column: 'id', op: 'neq', value: currentUserId },
        { column: 'is_admin', op: 'eq', value: false }
      ]);

      const allowedGenders = getGenderFilter(preferences.preference || 'everyone');
      const activeUsers = allProfiles.filter(user => 
        user.account_status === 'active' && !user.is_admin && !user.is_archived
      );
      const genderFilteredUsers = activeUsers.filter(user =>
        allowedGenders.includes(user.gender)
      );
      const ageFilteredUsers = genderFilteredUsers.filter(user => {
        if (!user.date_of_birth) return false;
        const age = calculateAge(user.date_of_birth);
        return age >= minAge && age <= maxAge;
      });

      let distanceFilteredUsers = ageFilteredUsers;
      const maxDistance = preferences.max_distance || 50;
      if (preferences.latitude && preferences.longitude) {
        distanceFilteredUsers = ageFilteredUsers.filter(user => {
          if (!user.latitude || !user.longitude) return true;
          const distance = calculateDistance(
            preferences.latitude!,
            preferences.longitude!,
            user.latitude,
            user.longitude
          );
          return distance <= maxDistance;
        });
      }

      const finalUsers = distanceFilteredUsers.filter(user =>
        !likedUserIds.includes(user.id) &&
        !blockedUserIds.includes(user.id) &&
        !recentPassIds.includes(user.id)
      );

      const stats: UserPoolStats = {
        totalUsers: totalUsersCount || allProfiles.length,
        activeUsers: activeUsersCount || activeUsers.length,
        archivedUsers: archivedUsersCount || 0,
        usersWithPreferenceMatch: genderFilteredUsers.length,
        usersInAgeRange: ageFilteredUsers.length,
        usersInDistance: distanceFilteredUsers.length,
        likedUsers: likedUserIds.length,
        blockedUsers: blockedUserIds.length,
        recentPasses: recentPassIds.length,
        finalEligibleUsers: finalUsers.length
      };

      setStats(stats);
      toast({
        title: "Analysis Complete",
        description: `Found ${stats.finalEligibleUsers} eligible users out of ${stats.totalUsers} total users.`,
      });

    } catch (error) {
      console.error('Error analyzing user pool:', error);
      toast({
        title: "Error",
        description: "Failed to analyze user pool",
        variant: "destructive"
      });
    } finally {
      setIsLoading(false);
    }
  };

  const analyzeSystem = async () => {
    setIsLoading(true);
    try {
      const [
        { count: pushTokenCount },
        { count: activeSubCount },
        { count: scheduledBroadcastCount },
        { count: pendingPayoutCount },
        { count: recentMatchCount },
        { count: recentLikeCount }
      ] = await Promise.all([
        supabase.from('push_tokens').select('*', { count: 'exact', head: true }),
        // RLS hides other users' subscriptions from a direct count; the admin stats RPC is authoritative.
        supabase.rpc('get_admin_stats').then(({ data }) => ({ count: Number((data as { premium_users?: number } | null)?.premium_users) || 0 })),
        supabase.from('scheduled_broadcasts').select('*', { count: 'exact', head: true }).eq('is_active', true),
        supabase.from('payout_requests').select('*', { count: 'exact', head: true }).eq('status', 'pending'),
        supabase.from('matches').select('*', { count: 'exact', head: true }).gte('created_at', new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString()),
        supabase.from('likes').select('*', { count: 'exact', head: true }).gte('created_at', new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString())
      ]);

      setSystemStats({
        pushTokens: pushTokenCount || 0,
        activeSubscriptions: activeSubCount || 0,
        scheduledBroadcasts: scheduledBroadcastCount || 0,
        pendingPayouts: pendingPayoutCount || 0,
        recentMatches: recentMatchCount || 0,
        recentLikes: recentLikeCount || 0
      });

      toast({
        title: "System Analysis Complete",
        description: "All system stats fetched successfully.",
      });

    } catch (error) {
      console.error('Error analyzing system:', error);
      toast({
        title: "Error",
        description: "Failed to analyze system",
        variant: "destructive"
      });
    } finally {
      setIsLoading(false);
    }
  };

  // Three small server-side searches (admin_search_users_page: totals + the first 50 of each) instead of
  // downloading every profile, photo, like and pass (~60 requests) to count them in the browser.
  const analyzeProfileHealth = async (activity: string = activityFilter) => {
    setIsLoading(true);
    try {
      const search = (extra: Record<string, string>) => supabase.rpc('admin_search_users_page', {
        p_search: null, p_status: 'active', p_gender: 'all', p_preference: 'all', p_country: 'all',
        p_relationship_intent: 'all', p_premium: 'all', p_activity: activity, p_archive: 'all',
        p_limit: HEALTH_ROWS, p_offset: 0, ...extra,
      } as never);
      const toGroup = (res: { data: unknown; error: unknown }, issue: (r: SearchRow) => string): HealthGroup => {
        if (res.error) throw res.error;
        const rows = (res.data || []) as SearchRow[];
        return {
          total: Number(rows[0]?.total_count) || 0,
          rows: rows.map(r => ({
            userId: r.id,
            firstName: r.first_name || '',
            lastName: r.last_name || '',
            email: r.email || '',
            issues: [issue(r)],
            lastLoginAt: r.last_login_at,
            accountStatus: r.account_status,
          })),
        };
      };
      const [noPhotos, neverSeen, incomplete] = await Promise.all([
        search({ p_photos: 'without', p_sort: 'last_active' }),
        search({ p_seen: 'never', p_sort: 'last_active' }),
        search({ p_completion: 'incomplete', p_sort: 'least_complete' }),
      ]);
      const next: HealthStats = {
        usersWithNoImages: toGroup(noPhotos, () => 'No profile photos'),
        usersNeverSeen: toGroup(neverSeen, () => 'Never liked or passed by anyone'),
        usersWithIncompleteProfiles: toGroup(incomplete, r => `Profile ${r.profile_completion ?? 0}% complete`),
      };
      setHealthStats(next);

      toast({
        title: "Health Check Complete",
        description: `${next.usersWithNoImages.total.toLocaleString()} without photos, ${next.usersNeverSeen.total.toLocaleString()} never seen, ${next.usersWithIncompleteProfiles.total.toLocaleString()} incomplete.`,
      });

    } catch (error) {
      console.error('Error analyzing profile health:', error);
      toast({
        title: "Error",
        description: friendlyAdminError(error, "Could not run the health check."),
        variant: "destructive"
      });
    } finally {
      setIsLoading(false);
    }
  };

  // Hold / Block go through AdminPage's confirmed, audited flow (admin_update_account_status + the
  // person's push). They used to update profiles directly here, which skipped the admin_actions log.
  const changeStatus = async (user: ProfileHealthIssue, status: 'on_hold' | 'blocked') => {
    if (!onSetAccountStatus) return;
    const key = `${status === 'blocked' ? 'block' : 'hold'}-${user.userId}`;
    setActionLoading(prev => ({ ...prev, [key]: true }));
    try {
      const changed = await onSetAccountStatus(user.userId, `${user.firstName} ${user.lastName}`, status, user.accountStatus);
      if (changed) analyzeProfileHealth();
    } finally {
      setActionLoading(prev => ({ ...prev, [key]: false }));
    }
  };

  const handleDeleteUser = async (userId: string, userName: string) => {
    if (!confirm(`DELETE ${userName}? This action is PERMANENT and cannot be undone!`)) return;
    if (!confirm(`Are you ABSOLUTELY sure you want to permanently delete ${userName}?`)) return;
    
    setActionLoading(prev => ({ ...prev, [`delete-${userId}`]: true }));
    try {
      const { error } = await supabase.rpc('delete_user_and_data', { user_id_to_delete: userId });

      if (error) throw error;
      
      toast({ title: 'User Deleted', description: `${userName} has been permanently deleted.` });
      setHealthStats((prev) => {
        if (!prev) return prev;
        const removeUser = (group: HealthGroup): HealthGroup => ({
          total: Math.max(0, group.total - (group.rows.some((row) => row.userId === userId) ? 1 : 0)),
          rows: group.rows.filter((row) => row.userId !== userId),
        });
        return {
          usersWithNoImages: removeUser(prev.usersWithNoImages),
          usersNeverSeen: removeUser(prev.usersNeverSeen),
          usersWithIncompleteProfiles: removeUser(prev.usersWithIncompleteProfiles),
        };
      });
    } catch (error) {
      console.error('Error deleting user:', error);
      toast({ title: 'Error', description: friendlyAdminError(error, 'Could not delete this user.'), variant: 'destructive' });
    } finally {
      setActionLoading(prev => ({ ...prev, [`delete-${userId}`]: false }));
    }
  };

  const renderUserRow = (user: ProfileHealthIssue, bgColor: string) => {
    const isBlocking = actionLoading[`block-${user.userId}`];
    const isHolding = actionLoading[`hold-${user.userId}`];
    const isDeleting = actionLoading[`delete-${user.userId}`];
    const userName = `${user.firstName} ${user.lastName}`;
    
    return (
      <div key={user.userId} className={`flex items-center justify-between text-xs p-1.5 ${bgColor} rounded gap-1`}>
        <div className="flex items-center gap-2 flex-1 min-w-0">
          <span className="truncate font-medium">{userName}</span>
          <Badge variant="outline" className="text-[9px] h-4 shrink-0 bg-white">
            {formatLastLogin(user.lastLoginAt)}
          </Badge>
        </div>
        <div className="flex items-center gap-0.5 shrink-0">
          {onViewProfile && (
            <Button size="sm" variant="ghost" className="min-h-0 h-7 w-7 p-0" onClick={() => onViewProfile(user.userId)} title="View Profile">
              <Eye className="w-3 h-3" />
            </Button>
          )}
          <Button 
            size="sm" 
            variant="ghost" 
            className="min-h-0 h-7 w-7 p-0 text-orange-600 hover:text-orange-700 hover:bg-orange-50" 
            onClick={() => changeStatus(user, 'on_hold')}
            disabled={isHolding}
            title="Put on Hold"
          >
            {isHolding ? <Loader2 className="w-3 h-3 animate-spin" /> : <Pause className="w-3 h-3" />}
          </Button>
          <Button 
            size="sm" 
            variant="ghost" 
            className="min-h-0 h-7 w-7 p-0 text-red-600 hover:text-red-700 hover:bg-red-50" 
            onClick={() => changeStatus(user, 'blocked')}
            disabled={isBlocking}
            title="Block User"
          >
            {isBlocking ? <Loader2 className="w-3 h-3 animate-spin" /> : <Ban className="w-3 h-3" />}
          </Button>
          <Button 
            size="sm" 
            variant="ghost" 
            className="min-h-0 h-7 w-7 p-0 text-red-700 hover:text-red-800 hover:bg-red-100" 
            onClick={() => handleDeleteUser(user.userId, userName)}
            disabled={isDeleting}
            title="Delete User"
          >
            {isDeleting ? <Loader2 className="w-3 h-3 animate-spin" /> : <Trash2 className="w-3 h-3" />}
          </Button>
        </div>
      </div>
    );
  };

  return (
    <Card className="w-full">
      <CardHeader className="pb-2">
        <CardTitle className="flex items-center gap-2 text-base">
          <Database className="w-4 h-4" />
          System Debugger
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        {/* Tab buttons */}
        <div className="flex gap-1.5">
          <Button 
            variant={activeTab === 'userPool' ? 'default' : 'outline'}
            size="sm"
            onClick={() => setActiveTab('userPool')}
            className="flex-1 min-w-0 px-2 text-xs"
          >
            <Users className="w-3 h-3 mr-1" />
            User Pool
          </Button>
          <Button 
            variant={activeTab === 'system' ? 'default' : 'outline'}
            size="sm"
            onClick={() => setActiveTab('system')}
            className="flex-1 min-w-0 px-2 text-xs"
          >
            <Server className="w-3 h-3 mr-1" />
            System
          </Button>
          <Button 
            variant={activeTab === 'health' ? 'default' : 'outline'}
            size="sm"
            onClick={() => setActiveTab('health')}
            className="flex-1 min-w-0 px-2 text-xs"
          >
            <AlertCircle className="w-3 h-3 mr-1" />
            Health
          </Button>
        </div>

        {activeTab === 'userPool' && (
          <>
            <Button 
              onClick={analyzeUserPool} 
              disabled={isLoading}
              className="w-full"
              size="sm"
            >
              {isLoading ? (
                <>
                  <RefreshCw className="w-3 h-3 mr-1 animate-spin" />
                  Analyzing...
                </>
              ) : (
                <>
                  <RefreshCw className="w-3 h-3 mr-1" />
                  Analyze User Pool
                </>
              )}
            </Button>

            {stats && (
              <div className="space-y-2">
                <div className="grid grid-cols-2 gap-2 text-xs">
                  <div className="flex justify-between p-2 bg-gray-50 rounded">
                    <span>Total Users:</span>
                    <Badge variant="secondary" className="text-xs">{stats.totalUsers}</Badge>
                  </div>
                  
                  <div className="flex justify-between p-2 bg-gray-50 rounded">
                    <span>Active:</span>
                    <Badge variant="secondary" className="text-xs">{stats.activeUsers}</Badge>
                  </div>
                  
                  <div className="flex justify-between p-2 bg-orange-50 rounded">
                    <span className="flex items-center gap-1">
                      <Archive className="w-3 h-3" />
                      Archived:
                    </span>
                    <Badge variant="outline" className="text-xs">{stats.archivedUsers}</Badge>
                  </div>
                  
                  <div className="flex justify-between p-2 bg-gray-50 rounded">
                    <span>Gender Match:</span>
                    <Badge variant="secondary" className="text-xs">{stats.usersWithPreferenceMatch}</Badge>
                  </div>
                  
                  <div className="flex justify-between p-2 bg-gray-50 rounded">
                    <span>Age Range:</span>
                    <Badge variant="secondary" className="text-xs">{stats.usersInAgeRange}</Badge>
                  </div>
                  
                  <div className="flex justify-between p-2 bg-gray-50 rounded">
                    <span className="flex items-center gap-1">
                      <MapPin className="w-3 h-3" />
                      Distance:
                    </span>
                    <Badge variant="secondary" className="text-xs">{stats.usersInDistance}</Badge>
                  </div>
                  
                  <div className="flex justify-between p-2 bg-red-50 rounded">
                    <span className="flex items-center gap-1 text-red-600">
                      <Heart className="w-3 h-3" />
                      Liked:
                    </span>
                    <Badge variant="destructive" className="text-xs">{stats.likedUsers}</Badge>
                  </div>
                  
                  <div className="flex justify-between p-2 bg-red-50 rounded">
                    <span className="flex items-center gap-1 text-red-600">
                      <X className="w-3 h-3" />
                      Blocked:
                    </span>
                    <Badge variant="destructive" className="text-xs">{stats.blockedUsers}</Badge>
                  </div>
                  
                  <div className="flex justify-between p-2 bg-yellow-50 rounded col-span-2">
                    <span className="flex items-center gap-1 text-yellow-600">
                      <Clock className="w-3 h-3" />
                      Recent Passes (24h):
                    </span>
                    <Badge variant="secondary" className="text-xs">{stats.recentPasses}</Badge>
                  </div>
                </div>
                
                <div className="border-t pt-2">
                  <div className="flex justify-between items-center p-2 bg-green-50 rounded">
                    <span className="font-semibold text-sm flex items-center gap-1">
                      <CheckCircle className="w-4 h-4 text-green-600" />
                      Eligible Users:
                    </span>
                    <Badge 
                      variant={stats.finalEligibleUsers > 10 ? "default" : "destructive"}
                      className="text-sm px-2"
                    >
                      {stats.finalEligibleUsers}
                    </Badge>
                  </div>
                </div>

                {stats.finalEligibleUsers < 10 && (
                  <div className="bg-yellow-50 border border-yellow-200 rounded p-2 text-xs">
                    <p className="font-medium text-yellow-800 flex items-center gap-1">
                      <AlertCircle className="w-3 h-3" />
                      Low User Pool
                    </p>
                    <p className="text-yellow-700 mt-1">
                      Consider adjusting preferences or the app needs more users.
                    </p>
                  </div>
                )}
              </div>
            )}
          </>
        )}

        {activeTab === 'system' && (
          <>
            <Button 
              onClick={analyzeSystem} 
              disabled={isLoading}
              className="w-full"
              size="sm"
            >
              {isLoading ? (
                <>
                  <RefreshCw className="w-3 h-3 mr-1 animate-spin" />
                  Analyzing...
                </>
              ) : (
                <>
                  <Server className="w-3 h-3 mr-1" />
                  Analyze System
                </>
              )}
            </Button>

            {systemStats && (
              <div className="space-y-2">
                <div className="grid grid-cols-2 gap-2 text-xs">
                  <div className="flex justify-between p-2 bg-blue-50 rounded">
                    <span className="flex items-center gap-1">
                      <Bell className="w-3 h-3" />
                      Push Tokens:
                    </span>
                    <Badge className="bg-blue-100 text-blue-700 text-xs">{systemStats.pushTokens}</Badge>
                  </div>
                  
                  <div className="flex justify-between p-2 bg-green-50 rounded">
                    <span className="flex items-center gap-1">
                      <CreditCard className="w-3 h-3" />
                      Active Subs:
                    </span>
                    <Badge className="bg-green-100 text-green-700 text-xs">{systemStats.activeSubscriptions}</Badge>
                  </div>
                  
                  <div className="flex justify-between p-2 bg-purple-50 rounded">
                    <span className="flex items-center gap-1">
                      <Mail className="w-3 h-3" />
                      Scheduled:
                    </span>
                    <Badge className="bg-purple-100 text-purple-700 text-xs">{systemStats.scheduledBroadcasts}</Badge>
                  </div>
                  
                  <div className="flex justify-between p-2 bg-orange-50 rounded">
                    <span className="flex items-center gap-1">
                      <AlertCircle className="w-3 h-3" />
                      Pending Payouts:
                    </span>
                    <Badge className="bg-orange-100 text-orange-700 text-xs">{systemStats.pendingPayouts}</Badge>
                  </div>
                  
                  <div className="flex justify-between p-2 bg-pink-50 rounded">
                    <span className="flex items-center gap-1">
                      <Heart className="w-3 h-3" />
                      Matches (7d):
                    </span>
                    <Badge className="bg-pink-100 text-pink-700 text-xs">{systemStats.recentMatches}</Badge>
                  </div>
                  
                  <div className="flex justify-between p-2 bg-red-50 rounded">
                    <span className="flex items-center gap-1">
                      <Heart className="w-3 h-3" />
                      Likes (24h):
                    </span>
                    <Badge className="bg-red-100 text-red-700 text-xs">{systemStats.recentLikes}</Badge>
                  </div>
                </div>

                {systemStats.pendingPayouts > 0 && (
                  <div className="bg-orange-50 border border-orange-200 rounded p-2 text-xs">
                    <p className="font-medium text-orange-800 flex items-center gap-1">
                      <AlertCircle className="w-3 h-3" />
                      {systemStats.pendingPayouts} Pending Payout(s)
                    </p>
                    <p className="text-orange-700 mt-1">
                      Review payouts in the Promoter Management section.
                    </p>
                  </div>
                )}
              </div>
            )}
          </>
        )}

        {activeTab === 'health' && (
          <>
            <div className="flex gap-2 items-end">
              <Button 
                onClick={() => analyzeProfileHealth()} 
                disabled={isLoading}
                className="flex-1"
                size="sm"
              >
                {isLoading ? (
                  <>
                    <RefreshCw className="w-3 h-3 mr-1 animate-spin" />
                    Checking...
                  </>
                ) : (
                  <>
                    <AlertCircle className="w-3 h-3 mr-1" />
                    Check Health
                  </>
                )}
              </Button>
            </div>

            {/* Activity filter - applied on the server */}
            <div className="space-y-1">
              <Label className="text-[10px]">Filter by last activity</Label>
              <Select
                value={activityFilter}
                onValueChange={(v) => {
                  setActivityFilter(v);
                  if (healthStats) analyzeProfileHealth(v);
                }}
              >
                <SelectTrigger className="h-7 text-xs">
                  <SelectValue placeholder="Any activity" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">Any activity</SelectItem>
                  <SelectItem value="1_week">Active in the last 7 days</SelectItem>
                  <SelectItem value="1_month">Active in the last 30 days</SelectItem>
                  <SelectItem value="inactive_month">Inactive 30+ days</SelectItem>
                </SelectContent>
              </Select>
              <p className="text-[10px] text-gray-500">Active accounts only. Lists show the first {HEALTH_ROWS}; counts are totals.</p>
            </div>

            {healthStats && (
              <div className="space-y-3">
                {([
                  { key: 'photos', group: healthStats.usersWithNoImages, title: 'No Photos', empty: 'Everyone has photos', icon: <ImageOff className="w-4 h-4 text-red-500" />, bg: 'bg-red-50' },
                  { key: 'seen', group: healthStats.usersNeverSeen, title: 'Never Seen', empty: 'Everyone has been seen', icon: <EyeOff className="w-4 h-4 text-orange-500" />, bg: 'bg-orange-50' },
                  { key: 'incomplete', group: healthStats.usersWithIncompleteProfiles, title: 'Incomplete Profile', empty: 'All profiles complete', icon: <AlertCircle className="w-4 h-4 text-yellow-500" />, bg: 'bg-yellow-50' },
                ] as const).map(section => (
                  <div key={section.key} className="border rounded p-2">
                    <div className="flex items-center gap-2 mb-2">
                      {section.icon}
                      <span className="font-medium text-sm">
                        {section.title} ({section.group.total.toLocaleString()})
                      </span>
                    </div>
                    {section.group.rows.length > 0 ? (
                      // Plain overflow box, not ScrollArea: its inner "display: table" wrapper lets rows grow wider
                      // than the card, so names stopped truncating and the action icons slid off at 360px.
                      <div className="max-h-40 overflow-y-auto overflow-x-hidden space-y-1 pr-1">
                        {section.group.rows.map(user => renderUserRow(user, section.bg))}
                      </div>
                    ) : (
                      <p className="text-xs text-gray-500">{section.empty}</p>
                    )}
                  </div>
                ))}
              </div>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
};

export default UserPoolDebugger;

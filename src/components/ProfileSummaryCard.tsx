
import React, { useState, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { Card, CardContent } from '@/components/ui/card';
import { supabase } from '@/integrations/supabase/client';

import { uniqueTopic } from '@/utils/realtime';
type SwipePersistedEventDetail = { type: 'like' | 'pass'; delta?: number };

interface ProfileSummaryCardProps {
  currentUser: any;
}

const ProfileSummaryCard = ({ currentUser }: ProfileSummaryCardProps) => {
  const { t } = useTranslation();
  const [stats, setStats] = useState({
    totalMatches: 0,
    activeChats: 0,
    totalLikes: 0
  });
  // Until the first answer arrives the numbers are unknown, not zero: show a quiet placeholder instead of "0 0 0".
  const [statsLoaded, setStatsLoaded] = useState(false);

  useEffect(() => {
    if (currentUser?.id) {
      fetchUserStats();
    }
    // currentUser is a new object reference on most parent re-renders; depending on
    // currentUser.id (as the other effects below do) avoids refetching stats on every render.
  }, [currentUser?.id]);

  // ⭐ Realtime subscription to update stats when likes are added
  useEffect(() => {
    if (!currentUser?.id) return;

    // Subscribe to likes table changes for this user
    const likesChannel = supabase
      .channel(uniqueTopic(`profile-stats-${currentUser.id}`))
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'likes',
          filter: `liker_id=eq.${currentUser.id}`,
        },
        () => {
          // Refresh stats when a new like is added
          fetchUserStats();
        }
      )
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'matches',
          filter: `user1_id=eq.${currentUser.id}`,
        },
        () => {
          // Refresh stats when a new match is added
          fetchUserStats();
        }
      )
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'matches',
          filter: `user2_id=eq.${currentUser.id}`,
        },
        () => {
          // Refresh stats when a new match is added
          fetchUserStats();
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(likesChannel);
    };
  }, [currentUser?.id]);

  // Local event-based updates so stats change immediately even if Realtime WS is down
  useEffect(() => {
    if (!currentUser?.id) return;

    const onSwipePersisted = (event: Event) => {
      const custom = event as CustomEvent<SwipePersistedEventDetail>;
      const detail = custom?.detail;
      if (!detail) return;

      // Keep profile stats source-of-truth from DB to avoid optimistic drift on refresh.
      // (e.g., duplicate/replayed local events should not inflate Likes Given.)
      fetchUserStats();
    };

    window.addEventListener('swipePersisted', onSwipePersisted);
    return () => window.removeEventListener('swipePersisted', onSwipePersisted);
  }, [currentUser?.id]);

  const fetchUserStats = async () => {
    if (!currentUser?.id) return;

    try {
      const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();

      // Drip Weekly: matches made in the last 7 days
      const { count: matchesCount } = await supabase
        .from('matches')
        .select('id', { count: 'exact', head: true })
        .or(`user1_id.eq.${currentUser.id},user2_id.eq.${currentUser.id}`)
        .gte('created_at', sevenDaysAgo);

      const { data: matchesData } = await supabase
        .from('matches')
        .select('id')
        .or(`user1_id.eq.${currentUser.id},user2_id.eq.${currentUser.id}`);

      // Count active chats by checking which matches have recent messages
      let activeChatsCount = 0;
      if (matchesData && matchesData.length > 0) {
        const { data: recentChats } = await supabase
          .from('chats')
          .select('match_id')
          .in('match_id', matchesData.map(m => m.id))
          .gte('created_at', sevenDaysAgo);

        if (recentChats) {
          // Count unique match IDs with recent messages
          activeChatsCount = new Set(recentChats.map(c => c.match_id)).size;
        }
      }

      // Drip Weekly: likes given in the last 7 days
      const { count: likesCount } = await supabase
        .from('likes')
        .select('id', { count: 'exact', head: true })
        .eq('liker_id', currentUser.id)
        .gte('created_at', sevenDaysAgo);

      const finalStats = {
        totalMatches: matchesCount || 0,
        activeChats: activeChatsCount,
        totalLikes: likesCount || 0
      };

      setStats(finalStats);
      setStatsLoaded(true);
    } catch (error) {
      // Set stats to 0 on error to avoid showing stale data
      setStats({
        totalMatches: 0,
        activeChats: 0,
        totalLikes: 0
      });
      setStatsLoaded(true);
    }
  };

  return (
    <div className="mx-auto w-full max-w-3xl px-4">
      <Card className="shadow-none border border-white/[0.05] rounded-2xl w-full bg-gradient-to-r from-pink-500/[0.08] via-purple-500/[0.06] to-sky-500/[0.06]">
        <CardContent className="px-4 py-3">
          <div className="grid grid-cols-3 gap-2 text-center">
            <div className="space-y-0.5">
              <div className="text-lg font-semibold text-pink-300">{statsLoaded ? stats.totalMatches : <span className="dl-skeleton inline-block h-5 w-6 rounded align-middle" aria-hidden="true" />}</div>
              <p className="text-[10.5px] leading-tight text-white/60 whitespace-nowrap">{t('profile.totalMatches')}</p>
            </div>

            <div className="space-y-0.5">
              <div className="text-lg font-semibold text-purple-300">{statsLoaded ? stats.activeChats : <span className="dl-skeleton inline-block h-5 w-6 rounded align-middle" aria-hidden="true" />}</div>
              <p className="text-[10.5px] leading-tight text-white/60 whitespace-nowrap">{t('profile.activeChats')}</p>
            </div>

            <div className="space-y-0.5">
              <div className="text-lg font-semibold text-sky-300">{statsLoaded ? stats.totalLikes : <span className="dl-skeleton inline-block h-5 w-6 rounded align-middle" aria-hidden="true" />}</div>
              <p className="text-[10.5px] leading-tight text-white/60 whitespace-nowrap">{t('profile.likesGiven')}</p>
            </div>
          </div>
        </CardContent>
      </Card>
    </div>
  );
};

export default ProfileSummaryCard;

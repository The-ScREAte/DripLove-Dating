import React, { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { ScrollArea } from '@/components/ui/scroll-area';
import { supabase } from '@/integrations/supabase/client';
import { useToast } from '@/components/ui/use-toast';
import { Lightbulb, Heart, Users, Sparkles, Check } from 'lucide-react';
import { calculateAge } from '@/utils/dateUtils';
import { adminGetProfiles } from '@/utils/adminProfiles';
import { isMissingRpcError } from '@/utils/profileColumns';
import { friendlyAdminError, serverMessageOr } from '@/utils/adminErrors';
import { fetchAllRows } from '@/hooks/useBatchFetch';

interface UserProfile {
  id: string;
  first_name: string;
  last_name: string;
  email: string;
  gender?: string | null;
  preference?: string | null;
  date_of_birth?: string;
  min_age?: number | null;
  max_age?: number | null;
  country?: string;
  city?: string;
}

interface MatchSuggestion {
  user1: UserProfile;
  user2: UserProfile;
  reason: string;
  score: number;
}

interface Props {
  onMatchCreated: () => void;
}

const PAIR_COLUMNS = 'id, first_name, last_name, email, gender, preference, date_of_birth, min_age, max_age, country, city, is_admin, account_status, is_archived';

const SmartMatchSuggestions: React.FC<Props> = ({ onMatchCreated }) => {
  const [suggestions, setSuggestions] = useState<MatchSuggestion[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [matchingIds, setMatchingIds] = useState<Set<string>>(new Set());
  const { toast } = useToast();

  const getGenderPreference = (pref: string | null | undefined): string[] => {
    if (!pref) return ['male', 'female', 'other'];
    if (pref === 'male') return ['male'];
    if (pref === 'female') return ['female'];
    return ['male', 'female', 'other'];
  };

  const checkCompatibility = (user1: UserProfile, user2: UserProfile): { compatible: boolean; reason: string; score: number } => {
    let score = 0;
    const reasons: string[] = [];

    // Gender preference check
    const user1WantsGenders = getGenderPreference(user1.preference);
    const user2WantsGenders = getGenderPreference(user2.preference);
    
    const user1Gender = user1.gender || 'other';
    const user2Gender = user2.gender || 'other';

    if (!user2WantsGenders.includes(user1Gender) || !user1WantsGenders.includes(user2Gender)) {
      return { compatible: false, reason: 'Gender preferences don\'t match', score: 0 };
    }
    score += 20;
    reasons.push('Gender compatible');

    // Age preference check
    if (user1.date_of_birth && user2.date_of_birth) {
      const user1Age = calculateAge(user1.date_of_birth);
      const user2Age = calculateAge(user2.date_of_birth);

      const user1MinAge = user1.min_age || 18;
      const user1MaxAge = user1.max_age || 99;
      const user2MinAge = user2.min_age || 18;
      const user2MaxAge = user2.max_age || 99;

      if (user2Age < user1MinAge || user2Age > user1MaxAge) {
        return { compatible: false, reason: 'Age not in preference range', score: 0 };
      }
      if (user1Age < user2MinAge || user1Age > user2MaxAge) {
        return { compatible: false, reason: 'Age not in preference range', score: 0 };
      }
      score += 20;
      reasons.push('Age compatible');
    }

    // Location bonus
    if (user1.country && user2.country && user1.country === user2.country) {
      score += 15;
      reasons.push('Same country');
      if (user1.city && user2.city && user1.city.toLowerCase() === user2.city.toLowerCase()) {
        score += 15;
        reasons.push('Same city');
      }
    }

    return { compatible: true, reason: reasons.join(', '), score };
  };

  // Candidate pairs: the newest one-way likes that are not matched, not mutual and not blocked, between
  // two active members (admin_match_suggestions). The old version read an arbitrary 1,000 of ~41,000
  // likes (no order) and only paired people who happened to be in the bulk-loaded user list.
  const loadLikePairs = async (): Promise<Array<{ liker: UserProfile; liked: UserProfile }>> => {
    const rpc = await supabase.rpc('admin_match_suggestions' as never, { p_limit: 200 } as never);
    if (!rpc.error) {
      return ((rpc.data as unknown as Array<{ liker: UserProfile; liked: UserProfile }>) || []);
    }
    if (!isMissingRpcError(rpc.error)) throw rpc.error;

    // Database without that function yet: the same rule from bounded, ordered reads.
    const [{ data: recentLikes, error: likesError }, matchRows] = await Promise.all([
      supabase
        .from('likes')
        .select('liker_id, liked_id, created_at')
        .order('created_at', { ascending: false })
        .limit(1000),
      fetchAllRows<{ user1_id: string; user2_id: string }>('matches' as never, 'user1_id, user2_id'),
    ]);
    if (likesError) throw likesError;
    const likes = recentLikes || [];
    const matched = new Set<string>();
    matchRows.forEach(m => matched.add([m.user1_id, m.user2_id].sort().join('_')));
    const liked = new Set(likes.map(l => `${l.liker_id}>${l.liked_id}`));
    const oneWay = likes.filter(l =>
      !liked.has(`${l.liked_id}>${l.liker_id}`) && !matched.has([l.liker_id, l.liked_id].sort().join('_'))
    );
    const ids = [...new Set(oneWay.flatMap(l => [l.liker_id, l.liked_id]))];
    const profiles = new Map<string, UserProfile & { is_admin?: boolean; account_status?: string; is_archived?: boolean | null }>();
    for (let i = 0; i < ids.length; i += 150) {
      const { data, error } = await adminGetProfiles<UserProfile & { is_admin?: boolean; account_status?: string; is_archived?: boolean | null }>({
        ids: ids.slice(i, i + 150),
        fallbackColumns: PAIR_COLUMNS,
      });
      if (error) throw error;
      (data || []).forEach(p => profiles.set(p.id, p));
    }
    const usable = (p?: { is_admin?: boolean; account_status?: string; is_archived?: boolean | null }) =>
      !!p && !p.is_admin && (p.account_status || 'active') === 'active' && !p.is_archived;
    return oneWay
      .map(l => ({ liker: profiles.get(l.liker_id)!, liked: profiles.get(l.liked_id)! }))
      .filter(pair => usable(pair.liker) && usable(pair.liked));
  };

  const generateSuggestions = async () => {
    setIsLoading(true);
    try {
      const [pairs, { data: recentMembers, error: membersError }] = await Promise.all([
        loadLikePairs(),
        // Newest active members, for "high compatibility, not met yet" pairs.
        adminGetProfiles<UserProfile>({
          filters: { is_admin: false, account_status: 'active', archive: 'not_archived' },
          newestFirst: true,
          limit: 100,
          fallbackColumns: PAIR_COLUMNS,
        }),
      ]);
      if (membersError) throw membersError;

      const suggestions: MatchSuggestion[] = [];
      const processedPairs = new Set<string>();

      // Priority 1: one-way likes with compatible filters (user1 liked user2, no match yet).
      // Mutual likes are left out on the server - the match trigger already pairs those.
      for (const { liker: user1, liked: user2 } of pairs) {
        const pairKey = [user1.id, user2.id].sort().join('_');
        if (processedPairs.has(pairKey)) continue;
        processedPairs.add(pairKey);
        const compatibility = checkCompatibility(user1, user2);
        if (compatibility.compatible) {
          suggestions.push({
            user1,
            user2,
            reason: `${user1.first_name} liked ${user2.first_name}. ${compatibility.reason}`,
            score: 80 + compatibility.score
          });
        }
      }

      // Priority 2: compatible newer members who haven't interacted (capped).
      const activeUsers = (recentMembers || []).filter(u => u.gender && u.preference);
      for (let i = 0; i < activeUsers.length && suggestions.length < 50; i++) {
        for (let j = i + 1; j < activeUsers.length && suggestions.length < 50; j++) {
          const user1 = activeUsers[i];
          const user2 = activeUsers[j];
          const pairKey = [user1.id, user2.id].sort().join('_');
          if (processedPairs.has(pairKey)) continue;

          const compatibility = checkCompatibility(user1, user2);
          if (compatibility.compatible && compatibility.score >= 50) {
            suggestions.push({
              user1,
              user2,
              reason: `High compatibility: ${compatibility.reason}`,
              score: compatibility.score
            });
            processedPairs.add(pairKey);
          }
        }
      }

      // Sort by score descending
      suggestions.sort((a, b) => b.score - a.score);
      
      // Limit to top 20
      setSuggestions(suggestions.slice(0, 20));

      toast({
        title: 'Suggestions ready',
        description: suggestions.length
          ? `Found ${Math.min(suggestions.length, 20)} possible matches.`
          : 'No compatible pairs right now.'
      });

    } catch (error) {
      console.error('Error generating suggestions:', error);
      toast({
        title: 'Error',
        description: friendlyAdminError(error, 'Could not build suggestions.'),
        variant: 'destructive'
      });
    } finally {
      setIsLoading(false);
    }
  };

  const createMatch = async (suggestion: MatchSuggestion) => {
    const pairKey = [suggestion.user1.id, suggestion.user2.id].sort().join('_');
    setMatchingIds(prev => new Set(prev).add(pairKey));

    try {
      const { data, error } = await supabase.rpc('admin_create_match', {
        p_user1_id: suggestion.user1.id,
        p_user2_id: suggestion.user2.id
      });

      if (error) throw error;

      const result = data as { success?: boolean; error?: string; message?: string } | null;
      if (result?.success === false) {
        toast({
          title: 'Match not created',
          description: serverMessageOr(result.error, 'Could not create this match.'),
          variant: 'destructive'
        });
        return;
      }

      toast({
        title: 'Match Created!',
        description: `${suggestion.user1.first_name} & ${suggestion.user2.first_name} are now matched!`
      });

      // Remove from suggestions
      setSuggestions(prev => prev.filter(s => 
        !(s.user1.id === suggestion.user1.id && s.user2.id === suggestion.user2.id)
      ));

      onMatchCreated();

    } catch (error) {
      console.error('Error creating match:', error);
      toast({
        title: 'Error',
        description: friendlyAdminError(error, 'Could not create this match.'),
        variant: 'destructive'
      });
    } finally {
      setMatchingIds(prev => {
        const next = new Set(prev);
        next.delete(pairKey);
        return next;
      });
    }
  };

  return (
    <div className="space-y-3">
      <Button
        onClick={generateSuggestions}
        disabled={isLoading}
        variant="outline"
        className="w-full text-xs h-8"
        size="sm"
      >
        {isLoading ? (
          <>
            <Sparkles className="w-3 h-3 mr-1 animate-spin" />
            Analyzing...
          </>
        ) : (
          <>
            <Lightbulb className="w-3 h-3 mr-1" />
            Smart Suggest Matches
          </>
        )}
      </Button>

      {suggestions.length > 0 && (
        <ScrollArea className="h-64 border rounded-lg p-2">
          <div className="space-y-2">
            {suggestions.map((suggestion, idx) => {
              const pairKey = [suggestion.user1.id, suggestion.user2.id].sort().join('_');
              const isMatching = matchingIds.has(pairKey);

              return (
                <div 
                  key={idx}
                  className="p-2 bg-gradient-to-r from-pink-50 to-purple-50 rounded-lg border border-pink-200"
                >
                  <div className="flex items-center justify-between mb-1">
                    <div className="flex items-center gap-2">
                      <Users className="w-3 h-3 text-pink-500" />
                      <span className="text-xs font-medium">
                        {suggestion.user1.first_name} {suggestion.user1.last_name?.charAt(0)}.
                      </span>
                      <Heart className="w-3 h-3 text-red-400" />
                      <span className="text-xs font-medium">
                        {suggestion.user2.first_name} {suggestion.user2.last_name?.charAt(0)}.
                      </span>
                    </div>
                    <Badge variant="secondary" className="text-[10px]">
                      {suggestion.score}pts
                    </Badge>
                  </div>
                  <p className="text-[10px] text-gray-600 mb-2">{suggestion.reason}</p>
                  <Button
                    size="sm"
                    className="w-full h-6 text-[10px]"
                    onClick={() => createMatch(suggestion)}
                    disabled={isMatching}
                  >
                    {isMatching ? (
                      'Matching...'
                    ) : (
                      <>
                        <Check className="w-3 h-3 mr-1" />
                        Create Match
                      </>
                    )}
                  </Button>
                </div>
              );
            })}
          </div>
        </ScrollArea>
      )}

      {suggestions.length === 0 && !isLoading && (
        <p className="text-xs text-gray-500 text-center py-2">
          Click "Smart Suggest" to analyze users and find compatible matches
        </p>
      )}
    </div>
  );
};

export default SmartMatchSuggestions;
import React, { useState, useEffect } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Users,
  Heart,
  MessageSquare,
  UserX,
  TrendingUp,
  Calendar,
  UserPlus,
  Crown,
  Pause,
  Activity,
  Archive,
  ChevronDown,
  Radio,
} from 'lucide-react';
import { AdminStats } from '@/types';
import { supabase } from '@/integrations/supabase/client';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Button } from '@/components/ui/button';
import { format, subDays } from 'date-fns';

interface StatsCardProps {
  stats: AdminStats;
}

interface DailyActiveStat {
  stat_date: string;
  active_count: number;
}

// The database counts days in UTC (CURRENT_DATE, daily_active_stats.stat_date),
// so day keys must be UTC too or "Today" shifts for admins away from UTC.
const utcDay = (d: Date) => d.toISOString().slice(0, 10);
const fmt = (n: number | null | undefined) => (Number(n) || 0).toLocaleString();

const StatsCard: React.FC<StatsCardProps> = ({ stats }) => {
  const [historicalData, setHistoricalData] = useState<DailyActiveStat[]>([]);
  const [selectedDate, setSelectedDate] = useState<Date>(new Date());
  const [selectedDateCount, setSelectedDateCount] = useState<number | null>(null);
  const [isLoadingHistory, setIsLoadingHistory] = useState(false);

  // IMPORTANT:
  // Do NOT query `user_subscriptions` directly from the browser for admin-wide counts.
  // In production, RLS often blocks reading other users' subscriptions, which returns 0.
  // We rely on `get_admin_stats()` (SECURITY DEFINER) for Premium counts.
  const premiumNowCount = stats.premium_users ?? 0;
  const allTimePremiumCount = stats.all_time_premium_users ?? premiumNowCount;

  // Load historical data on mount
  useEffect(() => {
    const loadHistoricalData = async () => {
      setIsLoadingHistory(true);
      try {
        const { data, error } = await supabase
          .from('daily_active_stats')
          .select('stat_date, active_count')
          .order('stat_date', { ascending: false })
          .limit(30);
        
        if (error) {
          console.error('Failed to load historical stats:', error);
        } else if (data) {
          setHistoricalData(data);
        }
      } catch (err) {
        console.error('Error loading historical data:', err);
      } finally {
        setIsLoadingHistory(false);
      }
    };

    loadHistoricalData();
  }, []);

  // When selecting a historical date
  const handleSelectDate = async (date: Date) => {
    setSelectedDate(date);
    const dateStr = utcDay(date);
    
    // Check if we have this date in historical data
    const historicalEntry = historicalData.find(h => h.stat_date === dateStr);
    
    if (historicalEntry) {
      setSelectedDateCount(historicalEntry.active_count);
    } else {
      // Try to fetch from database function
      try {
        const { data, error } = await supabase.rpc('get_active_users_for_date', {
          target_date: dateStr
        });
        
        if (error) {
          console.error('Error fetching date count:', error);
          setSelectedDateCount(0);
        } else {
          setSelectedDateCount(data || 0);
        }
      } catch (err) {
        console.error('Error:', err);
        setSelectedDateCount(0);
      }
    }
  };

  // Generate date options (last 30 days)
  const dateOptions = Array.from({ length: 30 }, (_, i) => {
    const date = subDays(new Date(), i);
    return {
      date,
      label: i === 0 ? 'Today' : i === 1 ? 'Yesterday' : format(date, 'MMM d, yyyy')
    };
  });

  const isToday = utcDay(selectedDate) === utcDay(new Date());
  const displayActiveToday = isToday ? stats.active_users_today ?? 0 : selectedDateCount ?? 0;

  return (
    <Card className="w-full">
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center text-base">
          <TrendingUp className="w-5 h-5 mr-2" />
          Platform Statistics
        </CardTitle>
      </CardHeader>


      <CardContent className="pt-0">
        <div className="grid grid-cols-4 md:grid-cols-6 lg:grid-cols-8 xl:grid-cols-12 gap-1.5 md:gap-2">
          {/* Signups ever includes accounts later deleted, so it is bigger than the profiles that exist today
              (what the Users tab counts). */}
          <div
            className="flex flex-col items-center p-1.5 bg-blue-50 rounded"
            title="Every account ever created, including ones deleted since - so it is higher than the Users tab, which counts profiles that exist today."
          >
            <Users className="w-3 h-3 text-blue-600 mb-0.5" />
            <span className="text-sm font-bold text-blue-600">{fmt(stats.total_users_ever ?? stats.total_users)}</span>
            <span className="text-[10px] text-gray-600">Signups Ever</span>
          </div>
           <div
            className="flex flex-col items-center p-1.5 bg-teal-50 rounded"
            title="Members who opened the app in the last 30 days (new members count from signup)"
          >
            <Calendar className="w-3 h-3 text-teal-600 mb-0.5" />
            <span className="text-sm font-bold text-teal-600">{fmt(stats.active_users_30_days)}</span>
            <span className="text-[10px] text-gray-600">Current (30d)</span>
          </div>

               {/* Active Now */}
          <div className="flex flex-col items-center p-1.5 bg-emerald-50 rounded border border-emerald-200">
            <div className="relative">
              <Radio className="w-3 h-3 text-emerald-600 mb-0.5" />
              <span className="absolute -top-0.5 -right-0.5 w-1.5 h-1.5 bg-emerald-500 rounded-full animate-pulse" />
            </div>
            <span className="text-sm font-bold text-emerald-600">{fmt(stats.active_now)}</span>
            <span className="text-[10px] text-emerald-700">Active Now</span>
          </div>

             <div className="flex flex-col items-center p-1.5 bg-indigo-50 rounded">
            <UserPlus className="w-3 h-3 text-indigo-600 mb-0.5" />
            <span className="text-sm font-bold text-indigo-600">{fmt(stats.new_users_this_week)}</span>
            <span className="text-[10px] text-gray-600">New/Wk</span>
          </div>
          
          <div className="flex flex-col items-center p-1.5 bg-pink-50 rounded">
            <Heart className="w-3 h-3 text-pink-600 mb-0.5" />
            <span className="text-sm font-bold text-pink-600">{fmt(stats.total_matches)}</span>
            <span className="text-[10px] text-gray-600">Matches</span>
          </div>
          
          <div className="flex flex-col items-center p-1.5 bg-green-50 rounded">
            <MessageSquare className="w-3 h-3 text-green-600 mb-0.5" />
            <span className="text-sm font-bold text-green-600">{fmt(stats.total_messages)}</span>
            <span className="text-[10px] text-gray-600">Messages</span>
          </div>
          
     
          
          {/* Active Today with dropdown */}
          <div
            className="flex flex-col items-center p-1.5 bg-purple-50 rounded"
            title="Members who opened the app on this day (UTC). Tap the label to pick another day."
          >
            <Activity className="w-3 h-3 text-purple-600 mb-0.5" />
            <span className="text-sm font-bold text-purple-600">{fmt(displayActiveToday)}</span>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="sm" className="text-[10px] text-gray-600 px-0.5 py-0 h-auto">
                  {isToday ? 'Active Today' : `Active ${format(selectedDate, 'MMM d')}`}
                  <ChevronDown className="w-2 h-2 ml-0.5" />
                </Button>
              </DropdownMenuTrigger>
              {/* Light menu to match the admin page (the shared menu is dark for the app) */}
              <DropdownMenuContent className="max-h-48 overflow-y-auto z-50 bg-white text-gray-900 border-gray-200 shadow-lg">
                {dateOptions.map((option, index) => (
                  <DropdownMenuItem
                    key={index}
                    onClick={() => handleSelectDate(option.date)}
                    className={`focus:bg-purple-50 focus:text-gray-900 ${
                      utcDay(selectedDate) === utcDay(option.date)
                        ? 'bg-purple-100 text-purple-900 font-medium'
                        : ''
                    }`}
                  >
                    {option.label}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
          
          
          <div className="flex flex-col items-center p-1.5 bg-yellow-50 rounded">
            <Pause className="w-3 h-3 text-yellow-600 mb-0.5" />
            <span className="text-sm font-bold text-yellow-600">{fmt(stats.users_on_hold)}</span>
            <span className="text-[10px] text-gray-600">Hold</span>
          </div>
          
          <div className="flex flex-col items-center p-1.5 bg-red-50 rounded">
            <UserX className="w-3 h-3 text-red-600 mb-0.5" />
            <span className="text-sm font-bold text-red-600">{fmt(stats.blocked_users)}</span>
            <span className="text-[10px] text-gray-600">Blocked</span>
          </div>

          <div className="flex flex-col items-center p-1.5 bg-orange-50 rounded">
            <Crown className="w-3 h-3 text-orange-600 mb-0.5" />
            <span className="text-sm font-bold text-orange-600">{fmt(allTimePremiumCount)}</span>
            <span className="text-[10px] text-gray-600">All Time Premium</span>
          </div>
          
          <div className="flex flex-col items-center p-1.5 bg-gray-50 rounded">
            <Crown className="w-3 h-3 text-gray-600 mb-0.5" />
            <span className="text-sm font-bold text-gray-600">{fmt(premiumNowCount)}</span>
            <span className="text-[10px] text-gray-600">Premium Now</span>
          </div>
          
         
          
          <div
            className="flex flex-col items-center p-1.5 bg-amber-50 rounded"
            title="Inactive 30+ days. Those who still have the app keep getting the daily pushes."
          >
            <Archive className="w-3 h-3 text-amber-600 mb-0.5" />
            <span className="text-sm font-bold text-amber-600">{fmt(stats.archived_users)}</span>
            <span className="text-[10px] text-gray-600">Archived</span>
          </div>
        </div>
      </CardContent>
    </Card>
  );
};

export default StatsCard;
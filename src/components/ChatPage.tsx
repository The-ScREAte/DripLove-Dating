import React, { useState, useEffect, useLayoutEffect, useMemo, useCallback, useRef } from 'react';
import { setOpenConversation } from '@/services/pushNotifications';
import { ListSkeleton } from '@/components/ui/LoadingStates';
import { usePullToRefresh } from '@/hooks/usePullToRefresh';
import { ArrowDown } from 'lucide-react';
import { App } from '@capacitor/app';
import { supabase } from '@/integrations/supabase/client';
import { cacheAvatar, getCachedAvatar } from '@/cache/chatCache';
import { preloadImageToBlob } from '@/utils/imageCache';
import { useToast } from '@/hooks/use-toast';
import { usePushNotifications } from '@/hooks/usePushNotifications';
// ⭐ ANDROID FIX: Use platform utils instead of synchronous Capacitor import
import { useVirtualizer } from '@tanstack/react-virtual';
import { chatCache, updateChatCacheForUser, isCacheValidForUser, cacheUserName, type CachedChat } from '@/cache/chatCache';
// SafeAreaView removed — use plain divs with env(...) padding where necessary
import UserProfileModal from './UserProfileModal';
import BlockDialog from './BlockDialog';
import ReportDialog from '@/components/ReportDialog';
import DeleteChatDialog from './chat/DeleteChatDialog';
import MessageBubble from './chat/MessageBubble';
import MessageInput from './chat/MessageInput';
import ChatHeader from './chat/ChatHeader';
import IcebreakerChatTimer from './icebreaker/IcebreakerChatTimer';
import ChatList from './chat/ChatList';
import ChatEmptyConversation from './chat/ChatEmptyConversation';
import SafetyTip from './chat/SafetyTip';
import MilestoneNotice from './chat/MilestoneNotice';
import { getGroupFlags, startsNewDay } from './chat/chatFormat';
import {
  SYSTEM_SENDER_ID,
  NO_LIVE_MESSAGES,
  claimOnce,
  isLiveIncoming,
  markLive,
  nowMs,
  isFirstReplyToHello,
  type HelloSnapshot,
  type LiveMap,
} from './chat/chatFeel';
import { haptic, playSfx } from '@/lib/feel';
import { requestPopup } from '@/popups';
import { getIcebreakerForMatch } from '@/services/icebreaker';
import { useBackClose } from '@/utils/backStack';
import { recordRatingMoment, recordRatingNegative } from '@/rating/ratingMoments';
import { CurrentUser, ChatMatch, ChatMessage } from '@/types';
import { useTranslation } from 'react-i18next';
import { useChatKeyboardFix } from '@/hooks/useChatKeyboardFix';
import { isRecentlyOnline, CHAT_ONLINE_WINDOW_MS } from '@/utils/onlineStatus';
import { withTimeout } from '@/utils/withTimeout';
import { fetchBlockRows } from '@/utils/blockCounterparts';
import { takeChatPrefill } from '@/utils/chatPrefill';
import { blockCounterpartIdSet } from '@/utils/blockRows';

import { uniqueTopic, acquireSharedChannel } from '@/utils/realtime';
import { recordProfileView } from '@/utils/profileViews';
import type { RealtimeChannel } from '@supabase/supabase-js';
type WindowWithChatCaches = Window & {
  chatMatchesCache?: typeof chatMatchesCache;
  chatMessagesCache?: typeof chatMessagesCache;
};

interface ChatPageProps {
  currentUser: CurrentUser;
  onUnreadChange?: () => void;
  onDetailViewChange?: (inDetail: boolean) => void;
  // Set when a message notification is tapped while the app is already
  // running: opens that exact conversation even if Chat is already mounted
  // and another conversation is open.
  deepLinkMatchId?: string | null;
  onDeepLinkConsumed?: () => void;
  // Bumped when a notification should show the Chat list (a new match):
  // closes whatever conversation is open.
  showListSignal?: number;
  // Takes the user to Discover from the empty Chat list.
  onNavigateToDiscover?: () => void;
  // Chat is the tab on screen (a conversation only counts as "being read" while it is).
  isActiveTab?: boolean;
}

// Dormant conversations constants
const DORMANT_DAYS = 30;
// Auto-delete chats that have remained dormant (in "Earlier conversations") for this many additional days.
// Earlier conversations = DORMANT_DAYS; deletion happens after DORMANT_DAYS + DORMANT_DELETE_AFTER_DAYS_IN_EARLIER.
const DORMANT_DELETE_AFTER_DAYS_IN_EARLIER = 15;
const MS_PER_DAY = 24 * 60 * 60 * 1000;
const CHAT_BACK_ANIMATION_MS = 280;

// "Today"/"Yesterday" for the last 2 days, weekday name within the last
// week, and a full date beyond that - the same convention used everywhere
// else (WhatsApp/iMessage) so it needs no explanation in the UI itself.
const formatDateSeparator = (date: Date, labels: { today: string; yesterday: string }, locale?: string): string => {
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const target = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const diffDays = Math.round((today.getTime() - target.getTime()) / MS_PER_DAY);

  if (diffDays === 0) return labels.today;
  if (diffDays === 1) return labels.yesterday;
  if (diffDays > 1 && diffDays < 7) return date.toLocaleDateString(locale, { weekday: 'long' });
  return date.toLocaleDateString(locale, { month: 'long', day: 'numeric', year: date.getFullYear() !== now.getFullYear() ? 'numeric' : undefined });
};

const isDormantChat = (match: ChatMatch) => {
  if (!match.last_message_time) return false;

  const lastActivity = new Date(match.last_message_time).getTime();
  return Date.now() - lastActivity > DORMANT_DAYS * MS_PER_DAY;
};

const isAutoDeletableDormantChat = (match: ChatMatch) => {
  // Only delete chats that have actually had messages (i.e., they can enter "Earlier conversations").
  if (!match.last_message) return false;
  if (!match.last_message_time) return false;

  const lastActivity = new Date(match.last_message_time).getTime();
  return Date.now() - lastActivity > (DORMANT_DAYS + DORMANT_DELETE_AFTER_DAYS_IN_EARLIER) * MS_PER_DAY;
};

// Mirrors the DB CHECK (chats_message_length_chk) - keep in sync with the migration.
const MAX_CHAT_MESSAGE_LENGTH = 2000;
// (SYSTEM_SENDER_ID, the app's own system messages' sender, lives in chat/chatFeel.ts)

// Global cache for chat matches - persists across component mounts
const chatMatchesCache = new Map<string, { matches: ChatMatch[], timestamp: number }>();

// A user with many matches who opens many distinct conversations in one
// session used to accumulate all of them here forever (each capped at 500
// messages via MAX_CACHED_MESSAGES below, but the *number* of cached
// conversations itself was unbounded) - only explicit events like unmatch
// ever removed a whole conversation's entry. This drop-in Map replacement
// (same get/set/delete/clear surface every existing call site already uses)
// evicts the least-recently-used conversation once the cache holds more
// than MAX_CACHED_CONVERSATIONS, so total memory stays bounded regardless
// of how many chats get opened in one sitting.
const MAX_CACHED_CONVERSATIONS = 30;
class ChatMessagesLRUCache<V> {
  private map = new Map<string, V>();
  get(key: string): V | undefined {
    const value = this.map.get(key);
    if (value !== undefined) {
      // Bump recency by re-inserting - Map preserves insertion order, so
      // the least-recently-used entry is always the one at the front.
      this.map.delete(key);
      this.map.set(key, value);
    }
    return value;
  }
  set(key: string, value: V): void {
    if (this.map.has(key)) this.map.delete(key);
    this.map.set(key, value);
    if (this.map.size > MAX_CACHED_CONVERSATIONS) {
      const oldestKey = this.map.keys().next().value;
      if (oldestKey !== undefined) this.map.delete(oldestKey);
    }
  }
  delete(key: string): boolean {
    return this.map.delete(key);
  }
  has(key: string): boolean {
    return this.map.has(key);
  }
  clear(): void {
    this.map.clear();
  }
}

// Global cache for individual chat messages - NEVER expire, only update
const chatMessagesCache = new ChatMessagesLRUCache<{ messages: ChatMessage[], timestamp: number }>();
const MESSAGE_CACHE_DURATION = Infinity; // Never expire - always show cached messages instantly (capped by MAX_CACHED_MESSAGES)

// Hard cap to prevent WebView/Android memory blowups
const MAX_CACHED_MESSAGES = 500;

const trimCachedMessages = (messages: ChatMessage[]) => {
  if (messages.length <= MAX_CACHED_MESSAGES) return messages;
  return messages.slice(messages.length - MAX_CACHED_MESSAGES);
};

// Make caches globally accessible for preloading
if (typeof window !== 'undefined') {
  const w = window as WindowWithChatCaches;
  w.chatMatchesCache = chatMatchesCache;
  w.chatMessagesCache = chatMessagesCache;
}

const EXPIRING_WARNING_SENT_KEY_PREFIX = 'driplove_match_expiring_warned_v1:';
const wasExpirationWarningSent = (matchId: string): boolean => {
  try {
    return window.localStorage.getItem(`${EXPIRING_WARNING_SENT_KEY_PREFIX}${matchId}`) !== null;
  } catch {
    return false;
  }
};

const markExpirationWarningSent = (matchId: string): void => {
  try {
    window.localStorage.setItem(`${EXPIRING_WARNING_SENT_KEY_PREFIX}${matchId}`, String(Date.now()));
  } catch {
    // ignore
  }
};

const ChatPage = ({ currentUser, onUnreadChange, onDetailViewChange, deepLinkMatchId, onDeepLinkConsumed, showListSignal = 0, onNavigateToDiscover, isActiveTab = true }: ChatPageProps) => {
  const { t, i18n } = useTranslation();
  const [topCompensation, setTopCompensation] = useState(0);
  
  // ⭐ INSTANT LOAD: Initialize with cached data (0ms render, like Instagram/Telegram)
  const [matches, setMatches] = useState<ChatMatch[]>(() => {
    if (!currentUser?.id) return [];
    // Show cached chats instantly - no loading spinner
    return isCacheValidForUser(currentUser.id) ? (chatCache.chats as ChatMatch[]) : [];
  });
   
  // False until the first matches fetch has settled (or a valid cache was used), so an empty
  // list shows a skeleton instead of flashing the "No Matches Yet" empty state while loading.
  const [matchesLoaded, setMatchesLoaded] = useState<boolean>(
    () => !!currentUser?.id && isCacheValidForUser(currentUser.id)
  );

  const matchesRef = useRef<ChatMatch[]>([]);
  const [selectedMatch, setSelectedMatch] = useState<ChatMatch | null>(null);
  // Tell the notification banner which conversation is on screen (no banner for a message you're already reading).
  useEffect(() => {
    setOpenConversation(isActiveTab ? selectedMatch?.id ?? null : null);
    return () => setOpenConversation(null);
  }, [selectedMatch?.id, isActiveTab]);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  // Icebreaker chosen on the empty conversation - placed in the composer, never sent automatically.
  const [composerPrefill, setComposerPrefill] = useState<{ text: string; nonce: number } | null>(null);
  // A message that could not be sent goes back into the composer of the chat it was written in.
  const [composerRestore, setComposerRestore] = useState<{ text: string; nonce: number; matchId: string } | null>(null);
  // Whether this viewer already answered the "Is this connection heading somewhere?" question for
  // the open match (only looked up when that question is actually in the conversation).
  const [dormancyAnswered, setDormancyAnswered] = useState<{ matchId: string; answered: boolean } | null>(null);
  // "Jump to latest" button + how many partner messages arrived while scrolled up.
  const [showJumpToLatest, setShowJumpToLatest] = useState(false);
  const [unseenBelow, setUnseenBelow] = useState(0);
  const unseenTrackRef = useRef<{ matchId: string | null; count: number }>({ matchId: null, count: 0 });
  const [isSending, setIsSending] = useState(false);
  // Messages that arrived LIVE (I just sent them, or realtime pushed them while this conversation is on screen) and
  // when. Only these pop in; the history that loads with a conversation never does (see chat/chatFeel.ts).
  const [liveMessages, setLiveMessages] = useState<LiveMap>(NO_LIVE_MESSAGES);
  // Incoming messages that already got their tick + sound: once per message, however many times it is delivered.
  const feltIncomingRef = useRef<Set<string>>(new Set());
  // Read by the realtime handler, which outlives any one render: is the Chat tab the one on screen?
  const isActiveTabRef = useRef(isActiveTab);
  useEffect(() => {
    isActiveTabRef.current = isActiveTab;
  }, [isActiveTab]);
  // Is the open conversation a "say hi first" hello that waits for MY first reply? Asked once, ahead of time, when the thread
  // opens (a hello always starts a NEW conversation, so nothing about it changes while the thread is open except my own
  // reply), so pressing send is never delayed by it and no request is made per message. See sendMessage.
  const helloRef = useRef<HelloSnapshot | null>(null);
  useEffect(() => {
    const matchId = selectedMatch?.id;
    if (!matchId || !currentUser?.id) {
      helloRef.current = null;
      return undefined;
    }
    let alive = true;
    void getIcebreakerForMatch(matchId, currentUser.id).then((v) => {
      if (!alive) return;
      // Never re-arm: once my reply has answered this hello (sendMessage marks it), a slower answer that was computed
      // before the reply was saved must not turn it back into a waiting hello and celebrate the next message too.
      const current = helloRef.current;
      if (current && current.matchId === matchId && !current.pending) return;
      helloRef.current = v ? { matchId, pending: v.pending, mine: v.mine } : null;
    });
    return () => {
      alive = false;
    };
  }, [selectedMatch?.id, currentUser?.id]);
  const [isUserProfileOpen, setIsUserProfileOpen] = useState(false);
  const [selectedUserId, setSelectedUserId] = useState<string>('');
  // Opening a match's profile from a conversation counts as a view (recorded; the server sends no push between
  // matched people - see utils/profileViews).
  const viewedChatProfileId = isUserProfileOpen && selectedUserId ? selectedUserId : null;
  useEffect(() => {
    if (viewedChatProfileId) recordProfileView(viewedChatProfileId, 'chat');
  }, [viewedChatProfileId]);
  const [isBlockDialogOpen, setIsBlockDialogOpen] = useState(false);
  const [userToBlock, setUserToBlock] = useState<ChatMatch | null>(null);
  const [isReportDialogOpen, setIsReportDialogOpen] = useState(false);
  const [reportMessageId, setReportMessageId] = useState<string | undefined>(undefined);
  const [isDeleteDialogOpen, setIsDeleteDialogOpen] = useState(false);
  const autoDeletingDormantMatchIdsRef = useRef<Set<string>>(new Set());
  const markReadInFlightRef = useRef(false);
  const markReadPendingRef = useRef(false);
  const markReadDebounceTimerRef = useRef<number | null>(null);
  const { toast } = useToast();
  const { sendMessageNotification, isInitialized, isSupported } = usePushNotifications(currentUser?.id);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const messagesContainerRef = useRef<HTMLDivElement>(null);
  const isAtBottomRef = useRef<boolean>(true);
  
  // Reply state (must be before virtualizer effect that uses it)
  const [replyingTo, setReplyingTo] = useState<ChatMessage | null>(null);

  // Partner avatar for the message-group avatar (see MessageBubble) - fetched
  // once per open conversation and shared across every bubble, rather than
  // each bubble fetching it independently.
  const [partnerAvatarUrl, setPartnerAvatarUrl] = useState<string | null>(null);
  const partnerId = useMemo(
    () => selectedMatch?.partner?.id ||
      (selectedMatch?.user1_id === currentUser?.id ? selectedMatch?.user2_id : selectedMatch?.user1_id) ||
      null,
    [selectedMatch, currentUser?.id]
  );
  const partnerInitials = useMemo(
    () => `${selectedMatch?.first_name?.charAt(0) || ''}${selectedMatch?.last_name?.charAt(0) || ''}`.toUpperCase(),
    [selectedMatch?.first_name, selectedMatch?.last_name]
  );

  useEffect(() => {
    if (!partnerId) { setPartnerAvatarUrl(null); return; }
    const cached = getCachedAvatar(partnerId);
    if (cached) { setPartnerAvatarUrl(cached); return; }
    setPartnerAvatarUrl(null);
    let cancelled = false;
    (async () => {
      const { data: images } = await supabase
        .from('user_images')
        .select('image_url')
        .eq('user_id', partnerId)
        .eq('is_approved', true)
        .order('image_order', { ascending: true })
        .limit(1);
      const imageUrl = images?.[0]?.image_url;
      if (!imageUrl || cancelled) return;
      const blobUrl = await preloadImageToBlob(imageUrl);
      if (blobUrl && !cancelled) {
        cacheAvatar(partnerId, blobUrl);
        setPartnerAvatarUrl(blobUrl);
      }
    })();
    return () => { cancelled = true; };
  }, [partnerId]);

  // Typing indicator - a lightweight broadcast-only channel (no DB writes,
  // nothing persisted) separate from the postgres_changes channel above so
  // it can't interfere with message sync. Partner's "typing" broadcast flips
  // partnerTyping on and a 3s silence timer flips it back off - there's no
  // explicit "stopped typing" event to listen for.
  const [partnerTyping, setPartnerTyping] = useState(false);
  const typingChannelRef = useRef<ReturnType<typeof supabase.channel> | null>(null);
  const partnerTypingTimeoutRef = useRef<number | null>(null);

  useEffect(() => {
    if (!selectedMatch?.id || !currentUser?.id) return;
    setPartnerTyping(false);
    // The topic is shared with the other device (broadcast), so it can't be made unique; instead
    // wait for any previous channel with this topic to be fully gone (see utils/realtime.ts).
    let cancelled = false;
    let channel: RealtimeChannel | null = null;
    void (async () => {
      const ch = await acquireSharedChannel(`typing:${selectedMatch.id}`);
      if (cancelled) {
        void supabase.removeChannel(ch);
        return;
      }
      ch.on('broadcast', { event: 'typing' }, (payload) => {
        if (payload.payload?.userId === currentUser.id) return;
        setPartnerTyping(true);
        if (partnerTypingTimeoutRef.current) window.clearTimeout(partnerTypingTimeoutRef.current);
        partnerTypingTimeoutRef.current = window.setTimeout(() => setPartnerTyping(false), 3000);
      }).subscribe();
      channel = ch;
      typingChannelRef.current = ch;
    })();
    return () => {
      cancelled = true;
      if (channel) void supabase.removeChannel(channel);
      typingChannelRef.current = null;
      if (partnerTypingTimeoutRef.current) window.clearTimeout(partnerTypingTimeoutRef.current);
      setPartnerTyping(false);
    };
  }, [selectedMatch?.id, currentUser?.id]);

  const lastTypingBroadcastRef = useRef(0);
  const broadcastTyping = useCallback(() => {
    if (!currentUser?.id) return;
    const now = Date.now();
    // Throttled - no point broadcasting on every keystroke, the partner's
    // 3s silence timer already covers the gaps between throttled pings.
    if (now - lastTypingBroadcastRef.current < 1500) return;
    lastTypingBroadcastRef.current = now;
    typingChannelRef.current?.send({ type: 'broadcast', event: 'typing', payload: { userId: currentUser.id } });
  }, [currentUser?.id]);

  // "Someone is typing" on the chat LIST too, not just once a conversation
  // is open - subscribes to the exact same per-match typing broadcast
  // channel the open-conversation effect above uses (same channel name, so
  // it hears the same broadcasts), for every match that already has a
  // conversation. Only while the list itself is what's showing - the
  // moment a conversation opens, that match's own typing effect above takes
  // over and this steps out of the way instead of double-subscribing.
  const matchIdsWithConversation = useMemo(
    () => matches.filter(m => m.last_message).map(m => m.id),
    [matches]
  );
  const matchIdsWithConversationKey = matchIdsWithConversation.join(',');
  const [listTypingMatchIds, setListTypingMatchIds] = useState<Set<string>>(new Set());

  useEffect(() => {
    if (selectedMatch || !currentUser?.id || matchIdsWithConversation.length === 0) {
      setListTypingMatchIds(new Set());
      return;
    }

    const timeouts = new Map<string, number>();
    const channels: RealtimeChannel[] = [];
    let cancelled = false;
    // Shared (cross-device) topics: wait for any previous channel with the same topic to be fully
    // gone before creating it again (see utils/realtime.ts).
    void (async () => {
      for (const matchId of matchIdsWithConversation) {
        const ch = await acquireSharedChannel(`typing:${matchId}`);
        if (cancelled) {
          void supabase.removeChannel(ch);
          return;
        }
        ch.on('broadcast', { event: 'typing' }, (payload) => {
          if (payload.payload?.userId === currentUser.id) return;
          setListTypingMatchIds(prev => {
            if (prev.has(matchId)) return prev;
            const next = new Set(prev);
            next.add(matchId);
            return next;
          });
          const existing = timeouts.get(matchId);
          if (existing) window.clearTimeout(existing);
          timeouts.set(matchId, window.setTimeout(() => {
            setListTypingMatchIds(prev => {
              if (!prev.has(matchId)) return prev;
              const next = new Set(prev);
              next.delete(matchId);
              return next;
            });
          }, 3000));
        }).subscribe();
        channels.push(ch);
      }
    })();

    return () => {
      cancelled = true;
      channels.forEach(ch => supabase.removeChannel(ch));
      timeouts.forEach(id => window.clearTimeout(id));
      setListTypingMatchIds(new Set());
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedMatch, currentUser?.id, matchIdsWithConversationKey]);

  // ⭐ VIRTUAL SCROLLING: Only render visible messages (90% performance improvement)
  const rowVirtualizer = useVirtualizer({
    count: messages.length,
    getScrollElement: () => messagesContainerRef.current,
    estimateSize: () => 88, // Simple constant - let DOM measure real heights
    overscan: 8,
  });

  // Simple resize handler - single source of measurement
  useEffect(() => {
    const onResize = () => rowVirtualizer.measure();
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [rowVirtualizer]);

  // Centralized debounced fetchMatches scheduler (prevents realtime burst storms)
  const fetchMatchesDebounceTimerRef = useRef<number | null>(null);

  const scheduleFetchMatches = () => {
    if (!currentUser?.id) return;
    if (fetchMatchesDebounceTimerRef.current) {
      window.clearTimeout(fetchMatchesDebounceTimerRef.current);
    }
    fetchMatchesDebounceTimerRef.current = window.setTimeout(() => {
      fetchMatchesDebounceTimerRef.current = null;
      void fetchMatches();
    }, 300);
  };

  const scheduleMarkMessagesAsRead = (delayMs = 200) => {
    if (markReadDebounceTimerRef.current) {
      window.clearTimeout(markReadDebounceTimerRef.current);
    }
    markReadDebounceTimerRef.current = window.setTimeout(() => {
      markReadDebounceTimerRef.current = null;
      void markMessagesAsRead();
    }, delayMs);
  };

  const backgroundFetchingRef = useRef(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const conversationListRef = useRef<HTMLDivElement>(null);
  const matchesNeedsRefreshRef = useRef(false);
  
  // Swipe gesture state for back navigation
  const [swipeStartX, setSwipeStartX] = useState(0);
  const [swipeStartY, setSwipeStartY] = useState(0);
  const [isSwiping, setIsSwiping] = useState(false);
  const conversationViewRef = useRef<HTMLDivElement>(null);
  const swipeLatestXRef = useRef(0);
  const swipeStartedAtRef = useRef(0);
  const swipeBackTimerRef = useRef<number | null>(null);
  
  // Rating dialog state
  // Dormant conversations state
  const [showDormant, setShowDormant] = useState(false);

  // Highlighted message state (for scroll-to-message)
  const [highlightedMessageId, setHighlightedMessageId] = useState<string | null>(null);
  const highlightTimeoutRef = useRef<number | null>(null);

  // Keyboard handling for chat input
  useChatKeyboardFix();

  useLayoutEffect(() => {
    // MainApp's header is now a real flex sibling of the content area (not a
    // position: fixed overlay it had to reserve a JS-measured padding-top for),
    // so the content area already starts at exactly the header's real bottom
    // edge with zero gap, on every tab, regardless of how tall the header gets
    // (e.g. Discover's feathered variant). There is nothing left here to
    // compensate for - topCompensation stays 0.
    setTopCompensation(0);
  }, []);

  // Cleanup highlight timeout on unmount
  useEffect(() => {
    return () => {
      if (highlightTimeoutRef.current) {
        window.clearTimeout(highlightTimeoutRef.current);
      }
      if (markReadDebounceTimerRef.current) {
        window.clearTimeout(markReadDebounceTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!currentUser || !currentUser.id) return;
    
    // NOTE: opening the chat list must NOT wipe the notification shade.
    // Each notification is dismissed only when its own conversation is
    // opened - see the selectedMatch effect below.
    
    
    // ⭐ Check if we have valid cached data first (instant render)
    if (isCacheValidForUser(currentUser.id)) {
      setMatches(chatCache.chats as ChatMatch[]);
      setMatchesLoaded(true);
      // Still fetch in background to get latest data
      fetchMatchesInBackground();
    } else {
      // No cache or stale cache, fetch immediately
      fetchMatches();
    }
    
    // Force cleanup of expired matches on mount
    setTimeout(() => {
      if (currentUser?.id && chatCache.chats.length > 0) {
        checkExpiredMatches(chatCache.chats as unknown as ChatMatch[]);
      }
    }, 1000);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentUser]);

  // Reliability: listen for incoming unread chats addressed to this user.
  // This keeps unread badges working even if match-level unread counters drift.
  useEffect(() => {
    if (!currentUser?.id) return;

    // Filtered server-side by recipient_id (see the chats.recipient_id
    // migration) - subscribing to every INSERT on the whole table and
    // filtering client-side broadcasts every message any user sends to
    // every connected client, which doesn't scale.
    const channel = supabase
      .channel(uniqueTopic(`unread-chats:${currentUser.id}`))
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'chats',
          filter: `recipient_id=eq.${currentUser.id}`,
        },
        (payload) => {
          const newMsg = payload.new as { match_id?: string; sender_id?: string; is_read?: boolean | null; message?: string; created_at?: string };
          if (!newMsg || newMsg.is_read === true) return;
          const matchId = newMsg.match_id;
          if (!matchId) return;

          // Only treat as incoming if it wasn't sent by the current user
          if (newMsg.sender_id === currentUser.id) return;

          // Only care about matches that exist in our current list
          const isMyMatch = matchesRef.current.some((m) => m.id === matchId);
          if (!isMyMatch) return;

          // If user is currently viewing this chat, it will be marked read immediately; don't increment.
          if (selectedMatch?.id === matchId) return;

          // Update match list immediately (badge + sort + last message)
          setMatches(prev => {
            const updated = prev.map(m => {
              if (m.id !== matchId) return m;
              const currentUnread = Number.isFinite(m.unread_messages) ? Number(m.unread_messages) : 0;
              return {
                ...m,
                unread_messages: currentUnread + 1,
                last_message: newMsg.message || m.last_message,
                last_message_time: (newMsg.created_at || m.last_message_time) as string,
              };
            });

            // Move updated match to the top by most recent activity
            const sorted = [...updated].sort((a, b) => {
              const aTime = new Date(a.last_message_time || a.created_at).getTime();
              const bTime = new Date(b.last_message_time || b.created_at).getTime();
              return bTime - aTime;
            });

            // Update caches for instant render
            chatMatchesCache.set(currentUser.id, { matches: sorted, timestamp: Date.now() });
            updateChatCacheForUser(currentUser.id, sorted as unknown as CachedChat[]);

            return sorted;
          });

          onUnreadChange?.();
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [currentUser?.id, selectedMatch?.id, onUnreadChange]);

  // Handle deep linking from notifications - auto-select match if matchId in URL or hash
  useEffect(() => {
    if (!currentUser || !currentUser.id || matches.length === 0) return;
    
    // Check both query params and hash for matchId
    const params = new URLSearchParams(window.location.search);
    let matchIdFromUrl = params.get('matchId');
    
    // Also check hash (set by notification handler)
    if (!matchIdFromUrl && window.location.hash) {
      const hashParams = new URLSearchParams(window.location.hash.substring(1));
      matchIdFromUrl = hashParams.get('matchId');
    }
    
    if (matchIdFromUrl && !selectedMatch) {
      const matchToOpen = matches.find(m => m.id === matchIdFromUrl);
      if (matchToOpen) {
        setSelectedMatch(matchToOpen);
        // Clear the URL parameter and hash
        window.history.replaceState({}, '', window.location.pathname);
        window.location.hash = '';
      }
    }
  }, [currentUser, matches, selectedMatch]);

  // Same thing, but for a tap that arrives while Chat is ALREADY mounted (no
  // page reload, so no URL to read): MainApp hands the conversation id down
  // here and we switch to it even if another conversation is open.
  useEffect(() => {
    if (!deepLinkMatchId || matches.length === 0) return;
    const matchToOpen = matches.find(m => m.id === deepLinkMatchId);
    if (!matchToOpen) return;
    if (selectedMatch?.id !== matchToOpen.id) {
      setSelectedMatch(matchToOpen);
    }
    onDeepLinkConsumed?.();
  }, [deepLinkMatchId, matches, selectedMatch?.id, onDeepLinkConsumed]);

  // A notification asked for the Chat list (e.g. a new match): leave any open
  // conversation. Only on a new signal - not on mount.
  const lastListSignalRef = useRef(showListSignal);
  useEffect(() => {
    if (showListSignal === lastListSignalRef.current) return;
    lastListSignalRef.current = showListSignal;
    setSelectedMatch(null);
  }, [showListSignal]);

  // Keep matchesRef in sync
  useEffect(() => {
    matchesRef.current = matches;
  }, [matches]);

  // Real-time subscription for matches table (filtered to current user)
  useEffect(() => {
    if (!currentUser || !currentUser.id) return;

    const handleMatchesChange = () => {
      scheduleFetchMatches();
      onUnreadChange?.();
    };

    // Supabase realtime filters only support a single condition, so subscribe twice.
    const channelUser1 = supabase
      .channel(uniqueTopic(`chat-matches-user1:${currentUser.id}`))
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'matches',
          filter: `user1_id=eq.${currentUser.id}`,
        },
        handleMatchesChange
      )
      .subscribe();

    const channelUser2 = supabase
      .channel(uniqueTopic(`chat-matches-user2:${currentUser.id}`))
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'matches',
          filter: `user2_id=eq.${currentUser.id}`,
        },
        handleMatchesChange
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channelUser1);
      supabase.removeChannel(channelUser2);
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentUser?.id, onUnreadChange]);

  // Fallback polling if cache is stale and app is visible.
  // Real-time subscription handles instant updates, polling is just a fallback
  useEffect(() => {
    if (!currentUser?.id || selectedMatch) return;
    
    const interval = setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      if (backgroundFetchingRef.current) return;
      // Only refresh if this signed-in user's cache is stale.
      if (!isCacheValidForUser(currentUser.id)) {
        fetchMatchesInBackground();
      }
    }, 15000);

    return () => {
      clearInterval(interval);
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentUser?.id, selectedMatch]);

  // ⭐ ANDROID OPTIMIZATION: Lazy preload only top 3 chats, with longer delays
  useEffect(() => {
    if (!currentUser?.id || selectedMatch || matches.length === 0) return;
    
    // ⭐ ANDROID FIX: Only preload top 3 chats (reduced from 5)
    const preloadChats = async () => {
      const topChats = matches.slice(0, 3); // Reduced from 5 to 3
      for (const match of topChats) {
        const cached = chatMessagesCache.get(match.id);
        // Only preload if not cached or cache is very old
        if (!cached || cached.messages.length === 0) {
          await fetchMessagesInBackground(match.id);
          // ⭐ ANDROID FIX: Increased delay between preloads (500ms instead of 200ms)
          await new Promise(resolve => setTimeout(resolve, 500));
        }
      }
    };
    
    // ⭐ ANDROID FIX: Start preloading after 2s delay (increased from 1s)
    const timer = setTimeout(preloadChats, 2000);
    return () => clearTimeout(timer);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentUser?.id, selectedMatch, matches]);

  // Listen for new match events from DiscoverPage
  useEffect(() => {
    if (!currentUser || !currentUser.id) return;
    
    const handleNewMatch = (event: CustomEvent) => {
      if (event.detail.userId === currentUser.id) {
        // Clear cache
        chatMatchesCache.delete(currentUser.id);
        // Fetch fresh data in background
        fetchMatchesInBackground();
        // Update unread count
        onUnreadChange?.();
      }
    };
    
    window.addEventListener('newMatch', handleNewMatch as EventListener);
    
    return () => {
      window.removeEventListener('newMatch', handleNewMatch as EventListener);
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentUser?.id, onUnreadChange]);

  useEffect(() => {
    if (!currentUser || !currentUser.id) return;
    if (selectedMatch) {
      // A conversation opens with history only: nothing in it is "new" (no entrance, no tick, no sound).
      setLiveMessages(NO_LIVE_MESSAGES);
      // ALWAYS load from cache first for instant display
      const cached = chatMessagesCache.get(selectedMatch.id);
      if (cached && cached.messages.length > 0) {
        // Show cached messages instantly - don't filter, let them appear immediately
        const visibleMessages = cached.messages.filter(msg => {
          const isDeletedForMe = msg.deleted_for && msg.deleted_for.includes(currentUser.id);
          return !isDeletedForMe;
        });
        setMessages(visibleMessages);
      } else {
        // No cache yet, show empty state
        setMessages([]);
      }

      // Dismiss ONLY this conversation's notifications, now that the user has
      // actually opened it. Everything else stays in the phone's notification
      // centre until it's tapped or cleared.
      void (async () => {
        const { clearThreadNotifications } = await import('@/services/pushNotifications');
        await clearThreadNotifications(`chat-${selectedMatch.id}`);
      })();




      // ALWAYS fetch new messages in background (even if cache exists)
      fetchMessagesInBackground(selectedMatch.id);
      // Mark messages as read (fire and forget, but log for debugging)
      scheduleMarkMessagesAsRead(120);
      onDetailViewChange?.(true);
      
      // Scroll to bottom after messages load
      setTimeout(() => {
        const container = messagesContainerRef.current;
        if (container) {
          container.scrollTop = container.scrollHeight;
          // Reset state: entering a chat should consider us at bottom
          isAtBottomRef.current = true;
        }
      }, 100);
    }
    else {
      onDetailViewChange?.(false);
      // Refresh the matches list when there were changes while inside the conversation
      // OR when we're returning to the chat list view
      if (matchesNeedsRefreshRef.current) {
        scheduleFetchMatches();
      }
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedMatch]);

  // Mark messages as read when app goes to background or page is hidden
  useEffect(() => {
    if (!selectedMatch || !currentUser?.id) return;
    
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        // Mark as read when user leaves the chat/app
        scheduleMarkMessagesAsRead(0);
      }
    };
    
    const handleBeforeUnload = () => {
      // Attempt to mark as read before page unloads
      scheduleMarkMessagesAsRead(0);
    };
    
    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('beforeunload', handleBeforeUnload);
    
    return () => {
      // Also mark as read when unmounting the effect (e.g., when chat is closed)
      scheduleMarkMessagesAsRead(0);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('beforeunload', handleBeforeUnload);
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedMatch, currentUser?.id]);

  // Realtime's WebSocket can silently die while the app is backgrounded -
  // mobile OSes throttle/suspend background network and JS timers, so the
  // client's own reconnect can lag well behind the app actually coming back
  // to the foreground. Any message sent (to the open conversation, or to any
  // other match) during that gap is simply missed - postgres_changes is a
  // live stream with no replay, and nothing else was refetching to catch up.
  // That's why a message sometimes took a while to show up while the
  // conversation was already open, and why the unread badge sometimes never
  // updated at all. A one-shot resync the moment the app (or this tab) is
  // visible again fixes both, without reintroducing the polling-while-typing
  // jank the note above deliberately removed - this only ever runs on an
  // actual foreground transition, never on a timer.
  useEffect(() => {
    if (!currentUser?.id) return;

    const resync = () => {
      if (document.visibilityState === 'hidden') return;
      scheduleFetchMatches();
      if (selectedMatch?.id) {
        void fetchMessagesInBackground(selectedMatch.id);
        void resyncReadReceipts(selectedMatch.id);
      }
    };

    document.addEventListener('visibilitychange', resync);
    // Coming back online is the same situation: anything sent while offline was never streamed.
    window.addEventListener('online', resync);
    const listenerPromise = App.addListener('resume', resync);

    return () => {
      document.removeEventListener('visibilitychange', resync);
      window.removeEventListener('online', resync);
      listenerPromise.then((listener) => listener.remove()).catch(() => {});
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentUser?.id, selectedMatch?.id]);

  // ⭐ ANDROID OPTIMIZATION: Reduced message polling (3s instead of 1s)
  // Real-time subscription handles instant updates, polling is just a fallback
  // NOTE: Message polling removed to avoid UI jank while typing.

  // Ensure on open we always start at the last message unless user scrolls up
  useEffect(() => {
    const container = messagesContainerRef.current;
    if (!container) return;
    // If user hasn't scrolled up yet (near bottom or initial open), snap to bottom
    const distanceFromBottom = container.scrollHeight - container.scrollTop - container.clientHeight;
    const isUserNearBottom = distanceFromBottom < 50; // threshold
    if (isUserNearBottom) {
      // Use a microtask + animation frame to wait for layout
      setTimeout(() => {
        requestAnimationFrame(() => {
          container.scrollTop = container.scrollHeight;
        });
      }, 0);
    }
  }, [selectedMatch]);

  // On new messages, only keep user at bottom if they are already near bottom
  useEffect(() => {
    const container = messagesContainerRef.current;
    if (!container || messages.length === 0) return;

    if (isAtBottomRef.current) {
      requestAnimationFrame(() => {
        container.scrollTop = container.scrollHeight;
      });
    }
  }, [messages]);

  // Count partner messages that arrive while the user is reading history, and
  // reset per conversation (icebreaker/jump state must not leak between chats).
  useEffect(() => {
    const matchId = selectedMatch?.id ?? null;
    const track = unseenTrackRef.current;
    if (track.matchId !== matchId) {
      unseenTrackRef.current = { matchId, count: messages.length };
      setUnseenBelow(0);
      setShowJumpToLatest(false);
      setComposerPrefill(null);
      return;
    }
    if (messages.length > track.count && !isAtBottomRef.current) {
      const arrived = messages.slice(track.count).filter((m) => m.sender_id !== currentUser?.id).length;
      if (arrived > 0) setUnseenBelow((c) => c + arrived);
    }
    unseenTrackRef.current = { matchId, count: messages.length };
  }, [messages, selectedMatch?.id, currentUser?.id]);

  // A one-tap opener on the match screen that could not be sent waits here: this conversation opens with the line already
  // in the message box (never sent without a tap). Declared after the reset above, so it wins when both run for one open.
  useEffect(() => {
    if (!selectedMatch?.id) return;
    const partnerId = selectedMatch.partner?.id || (selectedMatch.user1_id === currentUser?.id ? selectedMatch.user2_id : selectedMatch.user1_id);
    const waiting = takeChatPrefill(selectedMatch.id) ?? (partnerId ? takeChatPrefill(partnerId) : null);
    if (waiting) setComposerPrefill({ text: waiting, nonce: Date.now() });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedMatch?.id]);

  // A real two-way conversation is the best "happy moment" for the store-review prompt: once BOTH people have
  // sent 3+ messages in this match, tell the rating engine (once per match per session). It shows no UI itself -
  // RatingHost decides if/when to prompt, and never while the user is typing.
  const milestoneRecordedRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    const matchId = selectedMatch?.id;
    const me = currentUser?.id;
    if (!matchId || !me || milestoneRecordedRef.current.has(matchId)) return;
    let mine = 0;
    let theirs = 0;
    for (const m of messages) {
      if (m.sender_id === '00000000-0000-0000-0000-000000000000') continue; // system messages don't count
      if (m.sender_id === me) mine += 1;
      else theirs += 1;
      if (mine >= 3 && theirs >= 3) break;
    }
    if (mine >= 3 && theirs >= 3) {
      milestoneRecordedRef.current.add(matchId);
      recordRatingMoment('conversation_milestone');
    }
  }, [messages, selectedMatch?.id, currentUser?.id]);

  const scrollToLatest = useCallback(() => {
    const container = messagesContainerRef.current;
    if (!container) return;
    container.scrollTo({ top: container.scrollHeight, behavior: 'smooth' });
    setUnseenBelow(0);
  }, []);

  // Single scroll listener: bottom tracking (all platforms) + keyboard dismiss (mobile)
  useEffect(() => {
    const container = messagesContainerRef.current; 
    if (!container) return;

    const isMobile = /iPhone|iPad|iPod|Android/i.test(navigator.userAgent);
    let lastScrollTop = container.scrollTop;
    let scrollTimeout: NodeJS.Timeout | null = null;

    const handleScroll = () => {
      const threshold = 24;
      const currentScrollTop = container.scrollTop;
      const distanceFromBottom = container.scrollHeight - (container.scrollTop + container.clientHeight);
      isAtBottomRef.current = distanceFromBottom <= threshold;
      const awayFromBottom = distanceFromBottom > 240;
      setShowJumpToLatest((prev) => (prev === awayFromBottom ? prev : awayFromBottom));
      if (isAtBottomRef.current) setUnseenBelow((prev) => (prev === 0 ? prev : 0));

      // Only dismiss keyboard when scrolling up (like iMessages)
      if (isMobile && currentScrollTop < lastScrollTop) {
        if (scrollTimeout) clearTimeout(scrollTimeout);
        scrollTimeout = setTimeout(() => {
          const activeElement = document.activeElement as HTMLElement;
          if (activeElement && (activeElement.tagName === 'INPUT' || activeElement.tagName === 'TEXTAREA')) {
            activeElement.blur();
          }
        }, 50);
      }

      lastScrollTop = currentScrollTop;
    };

    container.addEventListener('scroll', handleScroll, { passive: true });
    handleScroll();

    return () => {
      container.removeEventListener('scroll', handleScroll);
      if (scrollTimeout) clearTimeout(scrollTimeout);
    };
  }, [selectedMatch]);

  useEffect(() => {
    if (!currentUser || !currentUser.id) return;
    if (selectedMatch) {
      const channel = supabase
        .channel(uniqueTopic(`chats:${selectedMatch.id}`))
        .on(
          'postgres_changes',
          {
            event: 'INSERT',
            schema: 'public',
            table: 'chats',
            filter: `match_id=eq.${selectedMatch.id}`,
          },
          (payload) => {
            const newMsg = payload.new as ChatMessage;
            
            // Ensure sent_at is set for proper date display
            if (!newMsg.sent_at && newMsg.created_at) {
              newMsg.sent_at = newMsg.created_at;
            }
            
            // Don't skip deleted messages - they will be displayed as "deleted"

            // A message the other person just sent into this open conversation, while it is in front of me: it
            // pops in, ticks and sounds - once per message. Everything else (my own echo, a duplicate delivery,
            // anything that arrives while the tab or app is hidden) arrives quietly, like history.
            if (
              isLiveIncoming(newMsg.sender_id, {
                currentUserId: currentUser.id,
                onScreen: isActiveTabRef.current && document.visibilityState === 'visible',
                alreadyShown: !!chatMessagesCache.get(selectedMatch.id)?.messages.some((m) => m.id === newMsg.id),
              }) &&
              claimOnce(feltIncomingRef.current, newMsg.id)
            ) {
              const arrivedAt = nowMs();
              setLiveMessages((prev) => markLive(prev, newMsg.id, arrivedAt));
              haptic('select');
              playSfx('receive');
            }

            // INSTANT: Populate sender info from partner data for immediate display
            if (!newMsg.sender && selectedMatch.partner) {
              newMsg.sender = {
                first_name: selectedMatch.partner.first_name,
                last_name: selectedMatch.partner.last_name
              };
            }
            
            // Update messages state
              setMessages((prev) => {
                // Dedupe: if message id already exists, ignore (prevents duplicates from optimistic + realtime)
                if (prev.some(m => m.id === newMsg.id)) {
                  return prev;
                }
                
                // Remove any temp message with same content (optimistic update)
                // This handles the case where we added an optimistic message and now the real one arrived
                const withoutTemp = prev.filter(m => {
                  // Keep all non-temp messages
                  if (!m.id.startsWith('temp_')) return true;
                  // Remove temp message if it matches the incoming real message
                  return !(m.message === newMsg.message && m.sender_id === newMsg.sender_id);
                });
                
                const updated = trimCachedMessages([...withoutTemp, newMsg]);
                // Update cache with new message
                chatMessagesCache.set(selectedMatch.id, {
                  messages: updated,
                  timestamp: Date.now()
                });
                return updated;
              });
            
            // INSTANT UPDATE: Update the match list in the background immediately
            updateMatchInBackground(selectedMatch.id, newMsg);
            
            if (newMsg.sender_id !== currentUser.id) {
              scheduleMarkMessagesAsRead(100);
            } else {
              // If we sent the message, trigger unread count refresh for other matches
              onUnreadChange?.();
            }
          }
        )
        .on(
          'postgres_changes',
          {
            event: 'UPDATE',
            schema: 'public',
            table: 'chats',
            filter: `match_id=eq.${selectedMatch.id}`,
          },
          (payload) => {
            const updatedMsg = payload.new as ChatMessage;

            // Update the specific message in state (single state update; prevents double renders)
            setMessages((prev) => {
              const updated = trimCachedMessages(
                prev.map(m => (m.id === updatedMsg.id ? { ...m, ...updatedMsg } : m))
              );
              chatMessagesCache.set(selectedMatch.id, {
                messages: updated,
                timestamp: Date.now()
              });
              return updated;
            });
          }
        )
        .on(
          'postgres_changes',
          {
            event: 'DELETE',
            schema: 'public',
            table: 'chats',
            filter: `match_id=eq.${selectedMatch.id}`,
          },
          (payload) => {
            const deletedMsg = payload.old as { id: string };
            
            // Remove the message from state
            setMessages((prev) => {
              const updated = prev.filter(m => m.id !== deletedMsg.id);
              const trimmed = trimCachedMessages(updated);
              // Update cache
              chatMessagesCache.set(selectedMatch.id, {
                messages: trimmed,
                timestamp: Date.now()
              });
              return trimmed;
            });
          }
        )
        .subscribe();

      return () => {
        supabase.removeChannel(channel);
      };
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedMatch, currentUser?.id, onUnreadChange]);

  type MatchRowProfile = {
    id?: string;
    first_name?: string;
    last_name?: string;
    is_admin?: boolean;
    last_login_at?: string | null;
    is_verified?: boolean | null;
    date_of_birth?: string | null;
  };

  type MatchRowChat = {
    id: string;
    message: string;
    created_at: string;
    sender_id: string;
  };

  type MatchRow = {
    id: string;
    created_at: string;
    user1_id: string;
    user2_id: string;
    user1?: MatchRowProfile | null;
    user2?: MatchRowProfile | null;
    chats?: MatchRowChat[] | null;
    user1_unread_count?: unknown;
    user2_unread_count?: unknown;
  };

  const processMatchesData = (rows: MatchRow[]): ChatMatch[] => {
    const mapped: ChatMatch[] = (rows || [])
      .map((row) => {
        const partner = row.user1_id === currentUser.id ? row.user2 : row.user1;

        // Deliberately does NOT filter on is_archived - that flag just marks
        // a lower-priority/backfill pool Discover tops decks up with when a
        // country's active supply is thin (see LikedMePage's identical note
        // and DiscoverPage's active-then-archived top-up query). It does not
        // mean removed, deleted, or unmatchable. A real mutual match with an
        // archived profile is still a real match - hiding it here silently
        // dropped matches from Chat the moment either party happened to be
        // archived, even though the `matches` row (and the match animation
        // the user already saw) was entirely legitimate.
        const partnerId = partner?.id;
        const firstName = partner?.first_name || '';
        const lastName = partner?.last_name || '';

        if (partnerId && firstName && lastName) {
          cacheUserName(partnerId, firstName, lastName);
        }

        const lastMessage = row.chats?.[0];
        const isUser1 = row.user1_id === currentUser.id;
        const rawUnread = isUser1 ? row.user1_unread_count : row.user2_unread_count;
        let unreadCount = Number(rawUnread);
        if (!Number.isFinite(unreadCount) || unreadCount < 0) unreadCount = 0;

        const match: ChatMatch = {
          id: row.id,
          created_at: row.created_at,
          user1_id: row.user1_id,
          user2_id: row.user2_id,
          partner: partnerId
            ? {
                id: partnerId,
                first_name: firstName,
                last_name: lastName,
                is_admin: partner?.is_admin === true,
              }
            : undefined,
          first_name: firstName,
          last_name: lastName,
          last_login_at: partner?.last_login_at ?? null,
          is_verified: partner?.is_verified === true,
          date_of_birth: partner?.date_of_birth ?? null,
          last_message_obj: lastMessage,
          unread_messages: unreadCount,
          last_message: lastMessage?.message || '',
          last_message_time: lastMessage?.created_at || row.created_at,
        };

        return match;
      })
      .filter((m): m is ChatMatch => Boolean(m))
      .sort((a, b) => {
        const aTime = new Date(a.last_message_time || a.created_at).getTime();
        const bTime = new Date(b.last_message_time || b.created_at).getTime();
        return bTime - aTime;
      });

    return mapped;
  };

  // Optimistically update a specific match in the cached list (for instant UI updates)
  const updateMatchInBackground = (matchId: string, newMessage: ChatMessage) => {
    if (!currentUser?.id) return;
    
    // Update the matches state immediately (optimistic update)
    setMatches(prev => {
      const updated = prev.map(match => {
        if (match.id === matchId) {
          return {
            ...match,
            last_message: newMessage.message,
            last_message_time: newMessage.created_at,
          };
        }
        return match;
      });
      
      // Re-sort by most recent message only if this match isn't already at the top
      let sorted = updated;
      if (sorted.length > 1 && sorted[0]?.id !== matchId) {
        sorted = sorted.sort((a, b) => {
          const aTime = new Date(a.last_message_time || a.created_at).getTime();
          const bTime = new Date(b.last_message_time || b.created_at).getTime();
          return bTime - aTime;
        });
      }
      
      // Update cache with optimistic data
      chatMatchesCache.set(currentUser.id, {
        matches: sorted,
        timestamp: Date.now()
      });
      
      return sorted;
    });
  };

  // ⭐ Background refresh (quiet, no UI lock - like Telegram)
  const fetchMatchesInBackground = async () => {
    if (backgroundFetchingRef.current) return;
    if (!currentUser || !currentUser.id) return;
    backgroundFetchingRef.current = true;

    try {
      const { data: matches, error } = await supabase
        .from('matches')
        .select(`
          id, created_at, user1_id, user2_id, user1_unread_count, user2_unread_count,
          user1:profiles!matches_user1_id_fkey(id, first_name, last_name, is_admin, last_login_at, is_verified, date_of_birth),
          user2:profiles!matches_user2_id_fkey(id, first_name, last_name, is_admin, last_login_at, is_verified, date_of_birth),
          chats(id, message, created_at, sender_id)
        `)
        .or(`user1_id.eq.${currentUser.id},user2_id.eq.${currentUser.id}`)
        .order('created_at', { ascending: false })
        .limit(1, { foreignTable: 'chats' })
        .order('created_at', { foreignTable: 'chats', ascending: false });

      if (error) throw error;

      const processedMatches = processMatchesData((matches || []) as unknown as MatchRow[]);

      const autoDeleteCandidates = processedMatches
        .filter(isAutoDeletableDormantChat)
        .map((m) => m.id)
        .filter((id) => !autoDeletingDormantMatchIdsRef.current.has(id));

      for (const id of autoDeleteCandidates) {
        autoDeletingDormantMatchIdsRef.current.add(id);
      }

      // A block (either direction) must also take the conversation out of the list; the block
      // insert itself never deletes the match. Fails open (empty set) if the lookup errors.
      const blockedPartnerIds = blockCounterpartIdSet((await fetchBlockRows(currentUser.id)).data, currentUser.id);
      const visibleMatches = processedMatches.filter(
        (m) => !autoDeletingDormantMatchIdsRef.current.has(m.id)
          && !blockedPartnerIds.has(m.user1_id === currentUser.id ? m.user2_id : m.user1_id)
      );

      // Unread counts come from match-level counters (user1_unread_count/user2_unread_count).
      
      // ⭐ OPTIMIZED: Fast shallow comparison instead of expensive JSON.stringify
      const listChanged = visibleMatches.length !== chatCache.chats.length ||
        visibleMatches.some((m, i) =>
          m.id !== chatCache.chats[i]?.id ||
          m.last_message_time !== chatCache.chats[i]?.last_message_time
        );
      
      if (listChanged) {
        updateChatCacheForUser(currentUser.id, visibleMatches as unknown as CachedChat[]);
        setMatches(visibleMatches);
      }

      if (autoDeleteCandidates.length > 0) {
        void (async () => {
          for (const matchId of autoDeleteCandidates) {
            try {
              const { error: deleteError } = await supabase.rpc('delete_match_with_chats', {
                match_id_param: matchId,
              });

              if (deleteError) throw deleteError;

              chatMessagesCache.delete(matchId);
              autoDeletingDormantMatchIdsRef.current.delete(matchId);
            } catch {
              // If delete fails, allow it to reappear on a future refresh.
              autoDeletingDormantMatchIdsRef.current.delete(matchId);
            }
          }
          // Ensure we don't rehydrate deleted items from the in-memory cache.
          chatMatchesCache.delete(currentUser.id);
        })();
      }
      
      // We've refreshed matches in the background; clear the "needs refresh" flag
      matchesNeedsRefreshRef.current = false;
    } catch (error) {
      // Silently handle background fetch errors
    } finally {
      backgroundFetchingRef.current = false;
      setMatchesLoaded(true);
    }
  };

  const fetchMatches = async (showLoading = false) => {
    if (showLoading) setIsRefreshing(true);
    if (!currentUser || !currentUser.id) {
      if (showLoading) setIsRefreshing(false);
      return;
    }
    try {
      const { data: matches, error } = await supabase
        .from('matches')
        .select(`
          id, created_at, user1_id, user2_id, user1_unread_count, user2_unread_count,
          user1:profiles!matches_user1_id_fkey(id, first_name, last_name, is_admin, last_login_at, is_verified, date_of_birth),
          user2:profiles!matches_user2_id_fkey(id, first_name, last_name, is_admin, last_login_at, is_verified, date_of_birth),
          chats(id, message, created_at, sender_id)
        `)
        .or(`user1_id.eq.${currentUser.id},user2_id.eq.${currentUser.id}`)
        .order('created_at', { ascending: false })
        .limit(1, { foreignTable: 'chats' })
        .order('created_at', { foreignTable: 'chats', ascending: false });

      if (error) throw error;

      const processedMatches = processMatchesData((matches || []) as unknown as MatchRow[]);

      const autoDeleteCandidates = processedMatches
        .filter(isAutoDeletableDormantChat)
        .map((m) => m.id)
        .filter((id) => !autoDeletingDormantMatchIdsRef.current.has(id));

      for (const id of autoDeleteCandidates) {
        autoDeletingDormantMatchIdsRef.current.add(id);
      }

      // A block (either direction) must also take the conversation out of the list; the block
      // insert itself never deletes the match. Fails open (empty set) if the lookup errors.
      const blockedPartnerIds = blockCounterpartIdSet((await fetchBlockRows(currentUser.id)).data, currentUser.id);
      const visibleMatches = processedMatches.filter(
        (m) => !autoDeletingDormantMatchIdsRef.current.has(m.id)
          && !blockedPartnerIds.has(m.user1_id === currentUser.id ? m.user2_id : m.user1_id)
      );

      // Unread counts come from match-level counters (user1_unread_count/user2_unread_count).
      
      // ⭐ Update global cache (survives route changes like Instagram)
      updateChatCacheForUser(currentUser.id, visibleMatches as unknown as CachedChat[]);

      setMatches(visibleMatches);
      // Clear the refresh flag when we've just fetched
      matchesNeedsRefreshRef.current = false;

      if (autoDeleteCandidates.length > 0) {
        void (async () => {
          // If the currently-open chat is being auto-deleted, leave detail view.
          if (selectedMatch?.id && autoDeleteCandidates.includes(selectedMatch.id)) {
            setSelectedMatch(null);
            setMessages([]);
          }

          for (const matchId of autoDeleteCandidates) {
            try {
              const { error: deleteError } = await supabase.rpc('delete_match_with_chats', {
                match_id_param: matchId,
              });

              if (deleteError) throw deleteError;

              chatMessagesCache.delete(matchId);
              autoDeletingDormantMatchIdsRef.current.delete(matchId);
            } catch {
              // If delete fails, allow it to reappear on a future refresh.
              autoDeletingDormantMatchIdsRef.current.delete(matchId);
            }
          }
          // Ensure we don't rehydrate deleted items from the in-memory cache.
          chatMatchesCache.delete(currentUser.id);
        })();
      }
      
      // Check for expired matches and send notifications
      checkExpiredMatches(visibleMatches);
    } catch (error) {
      toast({
        title: "Couldn't load your chats",
        description: 'Check your connection and try again.',
        variant: 'destructive'
      });
    }
    finally {
      setMatchesLoaded(true);
      if (showLoading) setIsRefreshing(false); // (how long the hopping logo stays up is the pull-to-refresh hook's job)
    }
  };

  // Check for expired matches and handle dissolution/notifications
  const checkExpiredMatches = async (matchesList: ChatMatch[]) => {
    if (!currentUser || !currentUser.id) return;

    const EXPIRATION_DAYS = 10;
    const WARNING_DAYS = 9; // Send notification after 9 days (1 day before expiration)
    const MS_PER_DAY = 24 * 60 * 60 * 1000;
    const now = new Date();
    
    const expiredMatchIds: string[] = [];

    for (const match of matchesList) {
      const hasMessages = !!match.last_message;
      if (hasMessages) continue; // Skip matches with messages

      const matchCreated = new Date(match.created_at);
      const daysSinceMatch = (now.getTime() - matchCreated.getTime()) / MS_PER_DAY;

      // Dissolve match if 10 days have passed
      if (daysSinceMatch >= EXPIRATION_DAYS) {
        expiredMatchIds.push(match.id);
      }
      // Send warning notification if 9 days have passed
      else if (daysSinceMatch >= WARNING_DAYS && daysSinceMatch < WARNING_DAYS + 0.1) {
        if (wasExpirationWarningSent(match.id)) {
          continue;
        }
        const partnerId = match.user1_id === currentUser.id ? match.user2_id : match.user1_id;
        const partnerName = match.first_name;
        
        try {
          // Send notification via push notification service
          const { sendPushNotification } = await import('@/services/pushNotifications');
          await sendPushNotification({
            title: t('chat.matchExpiringTitle'),
            body: t('chat.matchExpiringBody', { name: partnerName }),
            userId: currentUser.id,
            type: 'match',
            // senderId lets the edge function resolve the partner's photo
            // server-side for the notification avatar.
            data: { matchId: match.id, partnerId, senderId: partnerId }
          });

          markExpirationWarningSent(match.id);

        } catch (error) {
          console.error('[ChatPage] Error sending expiration notification:', error);
        }
      }
    }
    
    // Dissolve all expired matches in one batch. This also destroys the two
    // mutual `likes` rows behind the match and starts a 14-day cooldown for
    // the pair (see dissolve_matches / match_cooldowns) so they aren't stuck
    // permanently excluded from each other's Discover deck with no match to
    // show for it - a plain matches delete used to leave that dead end.
    if (expiredMatchIds.length > 0) {
      try {
        const { error } = await (supabase as unknown as {
          rpc: (fn: string, args?: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>;
        }).rpc('dissolve_matches', { match_ids: expiredMatchIds });

        if (!error) {
          // Clear cache so next fetch gets fresh data without expired matches
          chatMatchesCache.delete(currentUser.id);
          // A matched person is already excluded from "who liked you" while
          // matched, so this doesn't reveal anyone new - but the underlying
          // like row is now gone too, so force a clean refetch instead of
          // letting the liked-me cache coast on its normal TTL.
          if (typeof window !== 'undefined') {
            window.likedMeCache?.delete(currentUser.id);
            try {
              sessionStorage.removeItem(`likedMe_v1_${currentUser.id}`);
            } catch {
              // sessionStorage can be unavailable (private mode) - safe to skip
            }
          }
          // Refresh the matches list
          fetchMatches();
        } else {
          console.error('[ChatPage] Error dissolving expired matches:', error);
        }
      } catch (error) {
        console.error('[ChatPage] Error in checkExpiredMatches:', error);
      }
    }
  };
  const fetchMessagesInBackground = async (matchId: string) => {
    try {
      // Get the latest message ID from cache to only fetch newer messages
      const cached = chatMessagesCache.get(matchId);
      let query = supabase
        .from('chats')
        .select(`
          *,
          sender:profiles!chats_sender_id_fkey(first_name, last_name)
        `)
        .eq('match_id', matchId)
        .order('created_at', { ascending: true });

      // If we have cached messages, only fetch messages newer than the latest one
      if (cached && cached.messages.length > 0) {
        const latestMessage = cached.messages[cached.messages.length - 1];
        query = query.gt('created_at', latestMessage.created_at);
      }

      const { data, error } = await query;

      if (error) throw error;

      const matchForReceiver = matchesRef.current.find((m) => m.id === matchId);
      const mappedMessages = data?.map(msg => ({
        ...msg,
        sent_at: msg.created_at,
        receiver_id: msg.sender_id === currentUser.id
          ? (
              matchForReceiver
                ? (matchForReceiver.user1_id === currentUser.id ? matchForReceiver.user2_id : matchForReceiver.user1_id)
                : (selectedMatch?.user1_id === currentUser.id ? selectedMatch?.user2_id : selectedMatch?.user1_id)
            )
          : currentUser.id
      })) || [];

      const fetchedMessages = mappedMessages as unknown as ChatMessage[];
      // A realtime insert can race this background fetch, so never append a
      // message the cache already holds (de-dupe by id).
      const cachedIds = new Set((cached?.messages ?? []).map((m) => m.id));
      const newMessages = fetchedMessages.filter((m) => !cachedIds.has(m.id));
      
      // Merge new messages with cached messages
      const allMessages = trimCachedMessages(
        cached ? [...cached.messages, ...newMessages] : newMessages
      );
      
      // Update cache with merged messages
      chatMessagesCache.set(matchId, {
        messages: allMessages,
        timestamp: Date.now()
      });

      // Update state if this is still the selected match and we have new messages
      if (selectedMatch?.id === matchId && newMessages.length > 0) {
        setMessages(allMessages);
        
        // Auto-scroll to bottom if user was already at bottom
        setTimeout(() => {
          if (isAtBottomRef.current) {
            const container = messagesContainerRef.current;
            if (container) {
              container.scrollTop = container.scrollHeight;
            }
          }
        }, 50);
      }
    } catch (error) {
      // Silently handle background fetch errors
    }
  };

  // fetchMessagesInBackground above only ever asks for rows newer than the
  // last cached message - it can't catch a read receipt, which is an UPDATE
  // to a message already in the cache (mine, now marked is_read by the
  // other person). The live 'UPDATE' subscription usually catches this
  // instantly, but not if it fired while this device's socket was silently
  // dead (see the resume-resync effect below) - without this, a checkmark
  // could stay single/grey forever even though the other person read it.
  // Only ever reads is_read for messages I sent; never touches theirs.
  const resyncReadReceipts = async (matchId: string) => {
    try {
      const { data, error } = await supabase
        .from('chats')
        .select('id')
        .eq('match_id', matchId)
        .eq('sender_id', currentUser.id)
        .eq('is_read', true);

      if (error || !data || data.length === 0) return;

      const readIds = new Set(data.map(row => row.id));
      setMessages(prev => {
        let changed = false;
        const updated = prev.map(m => {
          if (m.sender_id === currentUser.id && !m.is_read && readIds.has(m.id)) {
            changed = true;
            return { ...m, is_read: true };
          }
          return m;
        });
        if (!changed) return prev;
        chatMessagesCache.set(matchId, { messages: updated, timestamp: Date.now() });
        return updated;
      });
    } catch (error) {
      // Best-effort only - a missed read receipt self-corrects next time
      // this runs, never worth surfacing an error for.
    }
  };

  const markMessagesAsRead = async () => {
    if (!selectedMatch) return;

    if (markReadInFlightRef.current) {
      markReadPendingRef.current = true;
      return;
    }

    markReadInFlightRef.current = true;

    try {
      // Both writes (chats.is_read + matches.*_unread_count) happen in one
      // DB transaction via this RPC - they used to be two separate awaited
      // calls here, which could land only the second one if the app got
      // backgrounded/killed mid-flight (this function is scheduled from
      // visibilitychange/beforeunload/unmount, exactly when that's likely).
      // That permanently zeroed the unread counter while the messages
      // stayed is_read=false underneath, silently killing the nav badge for
      // that conversation. See migration
      // atomic_mark_match_read_and_repair_unread_counts.
      const { error } = await supabase.rpc('mark_match_messages_read', {
        p_match_id: selectedMatch.id,
      });

      if (error) {
        console.error('[ChatPage] Failed to mark match messages as read:', error);
      } else {
        // Update local state to show double checkmarks immediately
        setMessages(prev => prev.map(msg =>
          msg.sender_id !== currentUser.id ? { ...msg, is_read: true } : msg
        ));

        // Update local matches state to reflect zero unread count
        setMatches(prev => prev.map(m =>
          m.id === selectedMatch.id ? { ...m, unread_messages: 0 } : m
        ));

        // Update cache as well
        const cached = chatMatchesCache.get(currentUser.id);
        if (cached) {
          cached.matches = cached.matches.map(m =>
            m.id === selectedMatch.id ? { ...m, unread_messages: 0 } : m
          );
          chatMatchesCache.set(currentUser.id, cached);
        }
      }
    } catch (error) {
      console.error('[ChatPage] markMessagesAsRead unexpected error:', error);
    } finally {
      markReadInFlightRef.current = false;

      if (markReadPendingRef.current) {
        markReadPendingRef.current = false;
        scheduleMarkMessagesAsRead(120);
      }

      // Always ask the parent to refresh nav unread badge after a short delay
      // to ensure the DB transaction is fully committed
      setTimeout(() => {
        onUnreadChange?.();
      }, 100);
    }
  };

  // The "heading somewhere?" question is rare: only when it is in the open conversation, read whether
  // this viewer already answered it, so the answered state survives leaving and reopening the chat.
  const hasDormancyQuestion = messages.some((m) => m.sender_id === SYSTEM_SENDER_ID);
  const openMatchId = selectedMatch?.id ?? null;
  useEffect(() => {
    if (!openMatchId || !hasDormancyQuestion || !currentUser?.id) return undefined;
    let cancelled = false;
    void (async () => {
      const { data } = await supabase
        .from('matches')
        .select('user1_id, user1_heading_somewhere, user2_heading_somewhere')
        .eq('id', openMatchId)
        .maybeSingle();
      if (cancelled || !data) return;
      const mine = data.user1_id === currentUser.id ? data.user1_heading_somewhere : data.user2_heading_somewhere;
      setDormancyAnswered((prev) => (prev?.matchId === openMatchId && prev.answered ? prev : { matchId: openMatchId, answered: mine !== null && mine !== undefined }));
    })();
    return () => { cancelled = true; };
  }, [openMatchId, hasDormancyQuestion, currentUser?.id]);

  // The composer's send: checks that can refuse a message run BEFORE the composer clears, so a
  // refused message stays in the box (returns false) instead of being lost.
  const handleComposerSend = (rawText: string): boolean => {
    const messageText = rawText.trim();
    if (!messageText || !selectedMatch || isSending) return false;
    if (messageText.length > MAX_CHAT_MESSAGE_LENGTH) {
      toast({ title: t('chat.cannotSend'), description: t('chat.tooLong', { max: MAX_CHAT_MESSAGE_LENGTH, defaultValue: "That's a long one. Keep it under {{max}} characters." }), variant: 'destructive' });
      return false;
    }
    if (selectedMatch.partner?.is_admin) {
      toast({
        title: t('chat.cannotSendToAdmin'),
        description: t('chat.cannotSendToAdminDesc'),
        variant: 'destructive'
      });
      return false;
    }
    void sendMessage(messageText);
    return true;
  };

  const sendMessage = async (rawText: string) => {
    const messageText = rawText.trim();
    if (!messageText || !selectedMatch || isSending) return;
    if (messageText.length > MAX_CHAT_MESSAGE_LENGTH) return;
    if (selectedMatch.partner?.is_admin) return;
    const restoreDraft = () => setComposerRestore({ text: messageText, nonce: Date.now(), matchId: selectedMatch.id });

    setIsSending(true);

    try {
    const tempId = `temp_${Date.now()}`;
    // what this conversation was BEFORE this message (the server flips a hello to 'answered' the moment it is saved)
    const helloAtSend = helloRef.current;

    // Optimistic update - show message immediately
    const optimisticMessage: ChatMessage = {
      id: tempId,
      match_id: selectedMatch.id,
      sender_id: currentUser.id,
      message: messageText,
      created_at: new Date().toISOString(),
      sent_at: new Date().toISOString(),
      is_read: false, // Initially not read - shows single checkmark
      receiver_id: selectedMatch.user1_id === currentUser.id ? selectedMatch.user2_id : selectedMatch.user1_id,
      reply_to: replyingTo?.id || null, // the quote shows at once, so the bubble keeps its size when the server confirms
      sender: {
        first_name: currentUser.first_name,
        last_name: currentUser.last_name
      }
    } as ChatMessage;

    // The bubble appears - popping in, with a tick and a whoosh - the moment the send is accepted, before any
    // network round trip (the block check below is one). If that check refuses, the bubble is taken back out.
    isAtBottomRef.current = true; // sending always brings the conversation to the newest message
    const sentAt = nowMs();
    setLiveMessages((prev) => markLive(prev, tempId, sentAt));
    haptic('light');
    playSfx('send');

    // Add to messages immediately
    setMessages(prev => {
      const updated = trimCachedMessages([...prev, optimisticMessage]);
      // Update cache
      chatMessagesCache.set(selectedMatch.id, {
        messages: updated,
        timestamp: Date.now()
      });
      return updated;
    });

    // Take the optimistic message back out (the send was refused or failed)
    const dropOptimistic = () => {
      setMessages(prev => {
        const updated = trimCachedMessages(prev.filter(msg => msg.id !== tempId));
        chatMessagesCache.set(selectedMatch.id, {
          messages: updated,
          timestamp: Date.now()
        });
        return updated;
      });
    };

      // Check if either user has blocked the other
      try {
        const partnerId = selectedMatch.user1_id === currentUser.id
          ? selectedMatch.user2_id
          : selectedMatch.user1_id;

        // The plain blocks select only sees rows the caller created (RLS), so it never saw
        // "they blocked me"; the RPC returns both directions. The DB also rejects the insert.
        const { data: blockRows, error: blockError } = await fetchBlockRows(currentUser.id);

        if (blockError) throw blockError;

        if (blockCounterpartIdSet(blockRows, currentUser.id).has(partnerId)) {
          dropOptimistic();
          toast({
            title: t('chat.cannotSend'),
            description: t('chat.cannotMessagePerson', "You can't message this person."),
            variant: 'destructive'
          });
          restoreDraft();
          return;
        }
      } catch {
        // Continue with sending message if block check fails
      }

    // INSTANT OPTIMISTIC UPDATE: Update match list immediately even before server confirms
    updateMatchInBackground(selectedMatch.id, optimisticMessage);

      try {
      // Send the message to server with timeout
      const queryPromise = new Promise<{ data: unknown; error: unknown }>((resolve) => {
        supabase
          .from('chats')
          .insert({
            match_id: selectedMatch.id,
            sender_id: currentUser.id,
            message: messageText,
            reply_to: replyingTo?.id || null
          })
          .select(`
            *,
            sender:profiles!chats_sender_id_fkey(first_name, last_name)
          `)
          .single()
          .then(resolve);
      });
      
      const { data, error } = await withTimeout(queryPromise, 12000, 'sendMessage');

      if (error) {
        throw error;
      }

      // Clear reply state once it is really sent (a failed send keeps the reply for the retry)
      setReplyingTo(null);

      // The first reply to a hello someone sent me is the moment it becomes a match (the server records both likes and
      // tells them): celebrate it like every other match, once.
      if (isFirstReplyToHello(helloAtSend, selectedMatch.id)) {
        helloRef.current = helloAtSend ? { ...helloAtSend, pending: false } : null;
        const partnerId = selectedMatch.partner?.id || (selectedMatch.user1_id === currentUser.id ? selectedMatch.user2_id : selectedMatch.user1_id);
        requestPopup('match', {
          matchedUserId: partnerId,
          matchedUserName: `${selectedMatch.first_name || ''} ${selectedMatch.last_name || ''}`.trim(),
          matchedUserImage: selectedMatch.profile_photo,
          afterReply: true,
        });
      }


      // Replace optimistic message with real one from server
      if (data) {
        const serverData = data as unknown as ChatMessage;
        // INSTANT UPDATE: Update match list immediately with new message
        updateMatchInBackground(selectedMatch.id, serverData);
        
        setMessages(prev => {
          const serverMsg: ChatMessage = {
            id: serverData.id,
            sender_id: serverData.sender_id,
            receiver_id: optimisticMessage.receiver_id,
            message: serverData.message,
            sent_at: serverData.created_at || serverData.sent_at,
            created_at: serverData.created_at,
            is_read: serverData.is_read,
            match_id: serverData.match_id || selectedMatch.id,
            deleted_for: serverData.deleted_for,
            reply_to: serverData.reply_to,
            sender: serverData.sender,
          };

          const hasServer = prev.some(m => m.id === serverData.id);
          const hasTemp = prev.some(m => m.id === tempId);


          // If temp exists, replace it with server message
          if (hasTemp) {
            const replaced = prev.map(m => (m.id === tempId ? serverMsg : m));
            // Ensure uniqueness by id (in case server message was already appended by realtime)
            const unique: ChatMessage[] = [];
            const seen = new Set<string>();
            for (const m of replaced) {
              if (!seen.has(m.id)) {
                unique.push(m);
                seen.add(m.id);
              }
            }
            const trimmed = trimCachedMessages(unique);
            chatMessagesCache.set(selectedMatch.id, { messages: trimmed, timestamp: Date.now() });
            return trimmed;
          }

          // If temp doesn't exist and server message not present, append server message
          if (!hasServer) {
            const updated = trimCachedMessages([...prev, serverMsg]);
            chatMessagesCache.set(selectedMatch.id, { messages: updated, timestamp: Date.now() });
            return updated;
          }

          // Server message already present and no temp to replace — keep as-is
          return prev;
        });
      }
      } catch (error) {
      // Remove optimistic message on error
      dropOptimistic();

      // A "Break the ice" chat: the sender can send up to 2 messages before the other person replies.
      const waitForReply = /icebreaker_wait_for_reply/.test(String((error as { message?: string } | null)?.message || ''));
      toast({
        title: waitForReply ? t('icebreaker.chatTimer.limitTitle', 'Wait for a reply') : t('chat.error'),
        description: waitForReply
          ? t('icebreaker.chatTimer.limitBody', 'You can send more once {{name}} replies.', { name: selectedMatch.first_name || '' })
          : t('chat.failedToSend'),
        variant: waitForReply ? undefined : 'destructive'
      });
      // The text goes back into the composer so nothing typed is lost.
      restoreDraft();
      return;
      }

      // Send push notification (non-blocking)
      // These operations should not block message sending or show errors to user
      (async () => {
        try {
          // Send push notification to the recipient
          const recipientId = selectedMatch.user1_id === currentUser.id
            ? selectedMatch.user2_id
            : selectedMatch.user1_id;
          const senderName = `${currentUser.first_name || ''} ${currentUser.last_name || ''}`.trim() || 'Someone';

          try {
            await sendMessageNotification(senderName, messageText, recipientId, selectedMatch.id);
          } catch {
            // ignore notification errors
          }

          onUnreadChange?.();

          // IMPORTANT: Refresh matches immediately when first message is sent
          // This moves the match from "New Matches" to "Conversations" instantly
          matchesNeedsRefreshRef.current = true;
          scheduleFetchMatches();
        } catch {
          // ignore post-send side effects
        }
      })();
    } finally {
      setIsSending(false);
    }
  };
  const deleteMessageForMe = async (messageId: string) => {
    if (!selectedMatch) return;

    try {
      // Fetch fresh data from database
      const { data: currentMsg, error: fetchError } = await supabase
        .from('chats')
        .select('*')
        .eq('id', messageId)
        .single();

      if (fetchError) {
        throw fetchError;
      }
      if (!currentMsg) {
        return;
      }

      // Get current deleted_for array or initialize empty
      const deletedFor = (currentMsg.deleted_for || []) as string[];
      // Add current user to deleted_for array if not already there
      if (!deletedFor.includes(currentUser.id)) {
        deletedFor.push(currentUser.id);
      }

      // Get the other user ID
      const otherUserId = selectedMatch.user1_id === currentUser.id 
        ? selectedMatch.user2_id 
        : selectedMatch.user1_id;

      // If both users have deleted, remove from database completely
      if (deletedFor.includes(otherUserId)) {
        const { error: deleteError } = await supabase
          .from('chats')
          .delete()
          .eq('id', messageId);
        if (deleteError) {
          throw deleteError;
        }
        // Remove from UI completely
        setMessages(prev => prev.filter(msg => msg.id !== messageId));
        chatMessagesCache.delete(selectedMatch.id);
      } else {
        // Otherwise just update the deleted_for field
        const { error: updateError } = await supabase
          .from('chats')
          .update({ deleted_for: deletedFor })
          .eq('id', messageId);
        if (updateError) {
          throw updateError;
        }
        
        // Update message in UI to show as deleted
        setMessages(prev => prev.map(msg => 
          msg.id === messageId ? { ...msg, deleted_for: deletedFor } : msg
        ));
        
        // Update cache
        const cachedData = chatMessagesCache.get(selectedMatch.id);
        if (cachedData) {
          const updatedMessages = trimCachedMessages(cachedData.messages.map(m =>
            m.id === messageId ? { ...m, deleted_for: deletedFor } : m
          ));
          chatMessagesCache.set(selectedMatch.id, {
            messages: updatedMessages,
            timestamp: Date.now()
          });
        }
      }
    } catch (error) {
      // ignore delete errors
    }
  };

  const deleteMessageForEveryone = async (messageId: string) => {
    if (!selectedMatch) return;

    try {
      // Get the message to check if user is the sender
      const message = messages.find(msg => msg.id === messageId);
      if (!message || message.sender_id !== currentUser.id) {
        return;
      }

      // Same 24h window the delete RLS policy enforces server-side - caught
      // here too so a menu opened right as the window closed fails with a
      // clear message instead of a silent, unexplained no-op.
      const sentAt = message.created_at || message.sent_at;
      if (!sentAt || Date.now() - new Date(sentAt).getTime() >= 24 * 60 * 60 * 1000) {
        toast({
          title: t('deleteMessage.tooOldTitle', 'Too late to delete for all'),
          description: t('deleteMessage.tooOldDescription', 'This message is older than 24 hours - you can still delete it for yourself.'),
          variant: 'destructive'
        });
        return;
      }

      // Delete from database completely
      const { error: deleteError } = await supabase
        .from('chats')
        .delete()
        .eq('id', messageId)
        .eq('sender_id', currentUser.id); // Double-check it's their message
      
      if (deleteError) {
        throw deleteError;
      }
      
      // Remove from UI completely for everyone
      setMessages(prev => prev.filter(msg => msg.id !== messageId));
      
      // Clear cache
      chatMessagesCache.delete(selectedMatch.id);
    } catch (error) {
      // ignore delete errors
    }
  };

  const handleScrollToMessage = (messageId: string) => {
    const messageIndex = messages.findIndex((m) => m.id === messageId);
    if (messageIndex === -1) return;

    // Scroll to the message using the virtualizer
    rowVirtualizer.scrollToIndex(messageIndex, {
      align: 'center',
      behavior: 'smooth',
    });

    // Highlight the message briefly
    setHighlightedMessageId(messageId);

    // Clear previous timeout if any
    if (highlightTimeoutRef.current) {
      window.clearTimeout(highlightTimeoutRef.current);
    }

    // Auto-remove highlight after 2 seconds
    highlightTimeoutRef.current = window.setTimeout(() => {
      setHighlightedMessageId(null);
    }, 2000);
  };

  // NOTE: This handles user feedback prompts (separate from dormant conversations feature).
  // The "heading somewhere" prompt asks users if they're progressing with a conversation.
  const handleDormancyResponse = async (response: boolean): Promise<boolean> => {
    if (!selectedMatch) return false;

    try {
      const isUser1 = selectedMatch.user1_id === currentUser.id;
      
      const { error } = await supabase
        .from('matches')
        .update(isUser1 ? { user1_heading_somewhere: response } : { user2_heading_somewhere: response })
        .eq('id', selectedMatch.id);

      if (error) throw error;

      toast({
        title: response ? t('chat.thankYouYes') : t('chat.thankYouNo'),
        description: response 
          ? t('chat.keepTheConversationGoing') 
          : t('chat.weWillCleanThingsUp'),
      });
      setDormancyAnswered({ matchId: selectedMatch.id, answered: true });
      return true;
    } catch (error) {
      toast({ title: t('chat.error'), description: t('chat.answerNotSaved', "Couldn't save your answer. Please try again."), variant: 'destructive' });
      return false;
    }
  };

  const testNotification = async () => {
    try {
      // First check if browser supports notifications
      if (!('Notification' in window)) {
        toast({
          title: t('chat.notSupported'),
          description: t('chat.notSupportedDesc'),
          variant: 'destructive'
        });
        return;
      }

      // Check current permission
      if (Notification.permission === 'denied') {
        toast({
          title: t('chat.permissionDenied'),
          description: t('chat.permissionDeniedDesc'),
          variant: 'destructive'
        });
        return;
      }

      // Request permission if not granted
      if (Notification.permission === 'default') {
        const { requestNotificationPermission } = await import('@/services/pushNotifications');
        const granted = await requestNotificationPermission();
        if (!granted) {
          toast({
            title: t('chat.permissionRequired'),
            description: t('chat.permissionRequiredDesc'),
            variant: 'destructive'
          });
          return;
        }
      }

      // Send test notification
      if (Notification.permission === 'granted') {
        new Notification('DripLove Test', {
          body: "Notifications are on. We'll let you know when a new message arrives.",
          icon: '/favicon.ico'
        });
        
        toast({
          title: t('chat.testSuccessful'),
          description: t('chat.testSuccessfulDesc'),
        });
      }
    } catch (error) {
      toast({
        title: t('chat.testFailed'),
        description: t('chat.testFailedDesc'),
        variant: 'destructive'
      });
    }
  };
  // Pull to refresh the conversation list: a deliberate pull from the very top of the list (never while scrolling).
  // The hook keeps the hopping logo up for at least 3 s while this reloads the chats fresh.
  const pullToRefresh = usePullToRefresh({
    onRefresh: () => fetchMatches(true),
    isRefreshing,
    getScroller: () => conversationListRef.current,
  });

  const handleUserProfileClick = (userId?: string) => {
    if (userId) {
      setSelectedUserId(userId);
      setIsUserProfileOpen(true);
    }
  };

  // Swipe gesture handlers for back navigation
  const handleSwipeStart = (e: React.TouchEvent) => {
    const touch = e.touches[0];
    // A narrow edge keeps message-bubble reply gestures independent.
    if (touch.clientX < 36) {
      setSwipeStartX(touch.clientX);
      setSwipeStartY(touch.clientY);
      setIsSwiping(true);
      swipeLatestXRef.current = 0;
      swipeStartedAtRef.current = performance.now();
      if (conversationViewRef.current) {
        conversationViewRef.current.style.transition = 'none';
        conversationViewRef.current.style.willChange = 'transform';
      }
    }
  };

  const handleSwipeMove = (e: React.TouchEvent) => {
    if (!isSwiping) return;
    
    const touch = e.touches[0];
    const deltaX = touch.clientX - swipeStartX;
    const deltaY = touch.clientY - swipeStartY;
    
    if (Math.abs(deltaY) > Math.abs(deltaX) * 1.15) {
      handleSwipeCancel();
      return;
    }

    if (deltaX > 0 && Math.abs(deltaX) > Math.abs(deltaY)) {
      swipeLatestXRef.current = Math.min(window.innerWidth, deltaX);
      const resistedX = Math.min(window.innerWidth, deltaX * 0.92);
      if (conversationViewRef.current) {
        conversationViewRef.current.style.transform = `translate3d(${resistedX}px, 0, 0)`;
      }
    }
  };

  const resetConversationPosition = () => {
    const view = conversationViewRef.current;
    if (!view) return;
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    view.style.transition = reducedMotion ? 'none' : 'transform 280ms cubic-bezier(0.22, 1, 0.36, 1)';
    view.style.transform = 'translate3d(0, 0, 0)';
    window.setTimeout(() => {
      if (conversationViewRef.current === view) {
        view.style.transition = '';
        view.style.willChange = '';
      }
    }, CHAT_BACK_ANIMATION_MS);
  };

  const handleSwipeCancel = () => {
    resetConversationPosition();
    setIsSwiping(false);
    setSwipeStartX(0);
    setSwipeStartY(0);
    swipeLatestXRef.current = 0;
  };

  const handleSwipeEnd = () => {
    const distance = swipeLatestXRef.current;
    const elapsed = Math.max(1, performance.now() - swipeStartedAtRef.current);
    const velocity = distance / elapsed;
    const shouldGoBack = isSwiping && (distance >= Math.min(120, window.innerWidth * 0.28) || velocity > 0.65);

    if (shouldGoBack && conversationViewRef.current) {
      const view = conversationViewRef.current;
      const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      view.style.transition = reducedMotion ? 'none' : `transform ${CHAT_BACK_ANIMATION_MS}ms cubic-bezier(0.32, 0.72, 0, 1)`;
      view.style.transform = `translate3d(${window.innerWidth}px, 0, 0)`;
      scheduleMarkMessagesAsRead(0);
      swipeBackTimerRef.current = window.setTimeout(() => {
        setSelectedMatch(null);
        swipeBackTimerRef.current = null;
      }, reducedMotion ? 0 : CHAT_BACK_ANIMATION_MS);
    } else {
      resetConversationPosition();
    }
    setIsSwiping(false);
    setSwipeStartX(0);
    setSwipeStartY(0);
    swipeLatestXRef.current = 0;
  };

  useEffect(() => () => {
    if (swipeBackTimerRef.current !== null) window.clearTimeout(swipeBackTimerRef.current);
  }, []);

  // Android hardware back from an open conversation returns to the chat list (same steps as the
  // in-app back arrow). Overlays opened inside the conversation register later, so they close first.
  useBackClose(
    !!selectedMatch,
    () => {
      scheduleMarkMessagesAsRead(0);
      if (currentUser?.id) chatMatchesCache.delete(currentUser.id);
      void fetchMatchesInBackground();
      setSelectedMatch(null);
    },
    { escape: false }
  );

  // If there's no authenticated user yet, render a light loading state to avoid
  // dereferencing `currentUser.id` in JSX/handlers. Hooks above must remain
  // unconditionally called (so don't early-return before them).
  if (!currentUser || !currentUser.id) {
    return (
      <div className="h-full min-h-screen bg-black overflow-hidden">
        <ListSkeleton rows={7} />
      </div>
    );
  }

  const handleBlockClick = () => {
    if (selectedMatch?.partner) {
      setUserToBlock(selectedMatch as ChatMatch);
      setIsBlockDialogOpen(true);
    }
  };

  const handleBlockSuccess = () => {
    recordRatingNegative('report_or_block'); // a bad moment: keeps the review prompt away for a while
    setMatches(prev => prev.filter(match => match.id !== selectedMatch?.id));
    setSelectedMatch(null);
    toast({
      title: "Blocked",
      description: "They're removed from your matches and can't message you.",
    });
  };

  const handleDeleteChatClick = () => {
    setIsDeleteDialogOpen(true);
  };

  const handleDeleteChatConfirm = async () => {
    if (!selectedMatch) return;

    try {
      // Use the database function to delete match and all related chats
      const { error } = await supabase.rpc('delete_match_with_chats', {
        match_id_param: selectedMatch.id
      });

      if (error) throw error;

      // Remove from local state
      setMatches(prev => prev.filter(match => match.id !== selectedMatch.id));
      setSelectedMatch(null);

      // Clear cache
      chatMatchesCache.delete(currentUser.id);
      chatMessagesCache.delete(selectedMatch.id);

      toast({
        title: t('chat.chatDeleted'),
        description: t('chat.chatDeletedDescription'),
      });
    } catch (error) {
      toast({
        title: t('chat.error'),
        description: t('chat.failedToDeleteChat'),
        variant: 'destructive'
      });
    } finally {
      setIsDeleteDialogOpen(false);
    }
  };

  if (!selectedMatch) {
    return (
      <div className="flex h-full min-h-0 flex-col">
        <ChatList
          currentUserId={currentUser.id}
          matches={matches}
          matchesLoaded={matchesLoaded}
          typingMatchIds={listTypingMatchIds}
          isDormant={isDormantChat}
          isOnline={(m) => isRecentlyOnline(m.last_login_at, CHAT_ONLINE_WINDOW_MS)}
          onSelectMatch={setSelectedMatch}
          onFindMatch={onNavigateToDiscover}
          topCompensation={topCompensation}
          listRef={conversationListRef}
          pullHandlers={pullToRefresh.handlers}
          pullIndicator={pullToRefresh.indicator}
          pullContentRef={pullToRefresh.contentRef}
        />

        <UserProfileModal
          isOpen={isUserProfileOpen}
          onClose={() => setIsUserProfileOpen(false)}
          userId={selectedUserId}
        />

        <BlockDialog
          isOpen={isBlockDialogOpen}
          onClose={() => setIsBlockDialogOpen(false)}
          userToBlock={userToBlock}
          currentUserId={currentUser?.id}
          onBlockSuccess={handleBlockSuccess}
        />
      </div>
    );
  }

  const handleBackClick = () => {
    // Mark messages as read in background to keep navigation snappy
    scheduleMarkMessagesAsRead(0);
    // Clear cache to force fresh data
    chatMatchesCache.delete(currentUser.id);
    // Refresh matches immediately
    void fetchMatchesInBackground();
    // Close the chat
    setSelectedMatch(null);
  };

  return (
  <div
    ref={conversationViewRef}
    className="mx-auto h-full min-h-0 w-full max-w-3xl flex flex-col bg-black shadow-2xl dl-route md:border-x md:border-white/10"
    style={{ paddingTop: `${topCompensation}px`, paddingLeft: 'env(safe-area-inset-left)', paddingRight: 'env(safe-area-inset-right)', transform: 'translate3d(0, 0, 0)' }}
  >
      {/* Chat Header (below global header) */}
  <div
    className="shrink-0 border-b border-white/10 shadow-sm z-20 m-0 p-0"
    style={{ background: 'linear-gradient(to bottom, rgba(0,0,0,0.95), rgba(0,0,0,0.9))' }}
  >
        <ChatHeader
          selectedMatch={selectedMatch}
          onBack={handleBackClick}
          onUserProfileOpen={handleUserProfileClick}
          onBlockUser={handleBlockClick}
          onDeleteChat={handleDeleteChatClick}
          onReport={(messageId?: string) => {
            setReportMessageId(messageId);
            setIsReportDialogOpen(true);
          }}
          onTestNotification={testNotification}
          isMobile={true}
          currentUserId={currentUser?.id ?? ''}
          isPartnerTyping={partnerTyping}
        />
      </div>

      <SafetyTip matchId={selectedMatch.id} />
      <MilestoneNotice userId={currentUser?.id} />
      <IcebreakerChatTimer matchId={selectedMatch.id} myId={currentUser.id} messageCount={messages.length} mySentCount={messages.filter((m) => m.sender_id === currentUser.id).length} />

      {/* Scrollable Messages Area (only this area scrolls). The faint dot
          pattern on bg-black gives the background a little depth instead of
          reading as flat/dead black.
          NOTE: this must stay a plain block-flow container, not a flex
          column - react-virtual's rows are absolutely positioned assuming
          they start flush at this container's own content-box top ("scrollTop
          0 == first row"); a flex `justify-end` (tried once to close the gap
          above the input bar on short conversations) shifts that content
          down without the virtualizer knowing, desyncing which rows it thinks
          are visible from where they actually paint - visible as the date
          separator floating detached below the last bubble instead of above
          the first message of its day. Not worth the tradeoff. */}
      <div
        ref={messagesContainerRef}
        className="flex-1 overflow-y-auto px-3 sm:px-4 py-2 bg-black chat-messages-container chat-texture-bg scrollbar-hide"
        style={{
          WebkitOverflowScrolling: 'touch',
          paddingTop: '10px'
        }}
        onTouchStart={handleSwipeStart}
        onTouchMove={handleSwipeMove}
        onTouchEnd={handleSwipeEnd}
        onTouchCancel={handleSwipeCancel}
      >
        {messages.length === 0 ? (
          <ChatEmptyConversation
            currentUserId={currentUser.id}
            currentFirstName={currentUser.first_name}
            currentLastName={currentUser.last_name}
            partnerId={selectedMatch.partner?.id || (selectedMatch.user1_id === currentUser.id ? selectedMatch.user2_id : selectedMatch.user1_id)}
            partnerFirstName={selectedMatch.first_name}
            partnerLastName={selectedMatch.last_name}
            onPickIcebreaker={(text) => setComposerPrefill({ text, nonce: Date.now() })}
          />
        ) : (
          <>
            {/* ⭐ VIRTUAL SCROLLING: Only render visible messages */}
            <div style={{ height: `${rowVirtualizer.getTotalSize()}px`, position: 'relative' }}>
              {rowVirtualizer.getVirtualItems().map((virtualRow) => {
                const message = messages[virtualRow.index];
                const prevMessage = messages[virtualRow.index - 1];

                const { isConsecutive, isLastInGroup } = getGroupFlags(messages, virtualRow.index);
                const messageDate = new Date(message.created_at || message.sent_at || '');
                const dateSeparatorLabel = startsNewDay(prevMessage, message)
                  ? formatDateSeparator(messageDate, { today: t('chat.today'), yesterday: t('chat.yesterday') }, i18n.language)
                  : null;

                const repliedMessage = message.reply_to
                  ? messages.find((m) => m.id === message.reply_to) ?? null
                  : null;

                return (
                  <div
                    key={virtualRow.key}
                    ref={rowVirtualizer.measureElement}
                    data-index={virtualRow.index}
                    style={{
                      position: 'absolute',
                      top: 0,
                      left: 0,
                      width: '100%',
                      transform: `translateY(${virtualRow.start}px)`,
                      boxSizing: 'border-box',
                    }}
                  >
                    {dateSeparatorLabel && (
                      <div className="flex items-center justify-center my-3">
                        <span className="px-3 py-1 rounded-full bg-white/[0.06] text-[11px] font-medium text-white/50">
                          {dateSeparatorLabel}
                        </span>
                      </div>
                    )}
                    <MessageBubble
                      message={message}
                      currentUser={currentUser}
                      isConsecutive={isConsecutive}
                      isLastInGroup={isLastInGroup}
                      onDeleteForMe={deleteMessageForMe}
                      onDeleteForEveryone={deleteMessageForEveryone}
                      onDormancyResponse={handleDormancyResponse}
                      dormancyAnswered={dormancyAnswered?.matchId === selectedMatch.id && dormancyAnswered.answered}
                      onReply={(msg) => setReplyingTo(msg)}
                      repliedMessage={repliedMessage}
                      onReplyClick={handleScrollToMessage}
                      isHighlighted={highlightedMessageId === message.id}
                      partnerAvatarUrl={partnerAvatarUrl}
                      partnerInitials={partnerInitials}
                      conversationAreaRef={messagesContainerRef}
                      liveAt={liveMessages.get(message.id)}
                    />
                  </div>
                );
              })}
            </div>
            <div ref={messagesEndRef} />
          </>
        )}
      </div>

      {/* Message Input (fixed, non-scrolling). MessageInput now owns its container so it can control safe-area and stacking */}
      <div className="shrink-0 z-20">
        <MessageInput
          matchId={selectedMatch?.id || null}
          onSendMessage={handleComposerSend}
          sending={isSending}
          restore={composerRestore}
          maxLength={MAX_CHAT_MESSAGE_LENGTH}
          replyingTo={replyingTo}
          onCancelReply={() => setReplyingTo(null)}
          onTyping={broadcastTyping}
          prefill={composerPrefill}
        />
      </div>

      {/* Jump to latest. Fixed (not inside the virtualized scroller) and lifted by the same CSS
          variables the composer uses, so it always sits just above the input bar and the keyboard. */}
      {showJumpToLatest && messages.length > 0 && (
        <button
          type="button"
          onClick={scrollToLatest}
          aria-label={t('chat.jumpToLatest')}
          className="dl-pop dl-press fixed z-[9990] flex h-11 items-center gap-1.5 rounded-full border border-white/15 bg-neutral-900/95 px-3.5 text-sm font-semibold text-white shadow-[0_8px_24px_rgba(0,0,0,0.5)]"
          style={{ bottom: 'calc(var(--input-bar-height, 60px) + var(--keyboard-height, 0px) + 14px)', right: 'max(1rem, calc(50% - 24rem + 1rem))' }}
        >
          <ArrowDown className="h-4 w-4 text-brand-ink" aria-hidden="true" />
          {unseenBelow > 0 && (
            <span className="grid h-5 min-w-[20px] place-items-center rounded-full bg-brand-gradient px-1.5 text-[11px] font-bold leading-none">
              {unseenBelow > 99 ? '99+' : unseenBelow}
            </span>
          )}
        </button>
      )}

      {/* Modals */}
      <UserProfileModal
        isOpen={isUserProfileOpen}
        onClose={() => setIsUserProfileOpen(false)}
        userId={selectedUserId}
      />

      <BlockDialog
        isOpen={isBlockDialogOpen}
        onClose={() => setIsBlockDialogOpen(false)}
        userToBlock={userToBlock}
        currentUserId={currentUser?.id}
        onBlockSuccess={handleBlockSuccess}
      />

      <ReportDialog
        isOpen={isReportDialogOpen}
        onClose={() => { setIsReportDialogOpen(false); setReportMessageId(undefined); }}
        reporterId={currentUser?.id ?? ''}
        reportedUserId={
          selectedMatch?.partner?.id ||
          (selectedMatch?.user1_id === currentUser?.id ? selectedMatch?.user2_id : selectedMatch?.user1_id) ||
          ''
        }
        messageId={reportMessageId}
        onReportSuccess={() => {
          recordRatingNegative('report_or_block');
        }}
      />

      <DeleteChatDialog
        isOpen={isDeleteDialogOpen}
        onClose={() => setIsDeleteDialogOpen(false)}
        onConfirm={handleDeleteChatConfirm}
        matchName={selectedMatch ? `${selectedMatch.first_name} ${selectedMatch.last_name}` : ''}
      />
    </div>
  );
};

export default React.memo(ChatPage);

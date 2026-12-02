import React from 'react';
import { useNavigate } from 'react-router-dom';
import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Gamepad2, Target, Flag, Home, ArrowLeftRight, HeartHandshake, ScanSearch, CalendarHeart } from 'lucide-react';
import { useAllowScreenshots } from '@/hooks/useAllowScreenshots';

const Games = () => {
  const navigate = useNavigate();
  // The mini-games are one of the two exemptions from the app-wide
  // screenshot block (the other is Profile) - on for as long as this page
  // is mounted.
  useAllowScreenshots();

  const games = [
    {
      id: 'test-your-toast',
      title: 'Test Your Toast',
      subtitle: 'Flagship Game',
      tagline: 'Win them over with your words',
      description: 'Practice texting through real-life moments. Pick a level and grow your chat skills.',
      icon: Gamepad2,
      gradient: 'from-yellow-400 to-orange-500',
      image: '/images/games/toast-chat.svg',
      cta: 'Raise a toast',
      path: '/games/test-your-toast'
    },
    {
      id: 'shoot-your-shot',
      title: 'Shoot Your Shot',
      subtitle: 'Quick Challenge',
      tagline: 'One shot. Make it count.',
      description: 'One message, a ticking clock. Test your wit under pressure.',
      icon: Target,
      gradient: 'from-blue-400 to-purple-500',
      image: '/images/games/shot-target.svg',
      cta: 'Take the shot',
      path: '/games/shoot-your-shot'
    },
    {
      id: 'red-flag-green-flag',
      title: 'Red Flag or Green Flag',
      subtitle: 'Dating Instincts',
      tagline: 'Would you swipe right?',
      description: 'Judge real dating moments and profiles. Sharpen your instincts.',
      icon: Flag,
      gradient: 'from-red-400 to-green-500',
      image: '/images/games/flags-instinct.svg',
      cta: 'Read the signals',
      path: '/games/red-flag-green-flag'
    },
    {
      id: 'this-or-that',
      title: 'This or That',
      subtitle: 'Dating Style',
      tagline: 'Rooftop bar or cozy café?',
      description: '12 quick picks reveal your dating style, your ideal first date and an opener that fits you.',
      icon: ArrowLeftRight,
      gradient: 'from-fuchsia-500 to-purple-600',
      image: '/images/games/this-or-that.svg',
      cta: 'Find my style',
      path: '/games/this-or-that'
    },
    {
      id: 'love-languages',
      title: 'Love Languages',
      subtitle: 'Know Yourself',
      tagline: 'How do you feel loved?',
      description: 'Discover your love language, how it shows up on dates and how to spot it in a match.',
      icon: HeartHandshake,
      gradient: 'from-rose-400 to-pink-600',
      image: '/images/games/love-languages.svg',
      cta: 'Take the quiz',
      path: '/games/love-languages'
    },
    {
      id: 'two-truths',
      title: 'Two Truths & a Lie',
      subtitle: 'Profile Skills',
      tagline: 'The clue is in the bio',
      description: 'Spot the lie in real-feeling profiles, then write a prompt people want to reply to.',
      icon: ScanSearch,
      gradient: 'from-indigo-400 to-violet-600',
      image: '/images/games/two-truths.svg',
      cta: 'Spot the lie',
      path: '/games/two-truths'
    },
    {
      id: 'date-spinner',
      title: 'First Date Spinner',
      subtitle: 'Date Ideas',
      tagline: 'Spin for the perfect plan',
      description: 'Spin for first-date ideas with tips and conversation starters, then send a ready-made invite.',
      icon: CalendarHeart,
      gradient: 'from-pink-500 to-orange-400',
      image: '/images/games/date-spinner.svg',
      cta: 'Spin the wheel',
      path: '/games/date-spinner'
    }
  ];

  return (
    <div className="h-screen bg-black flex flex-col">
      {/* Header */}
      <div className="bg-black/90 backdrop-blur-sm border-b border-pink-500/30 shadow-sm sticky top-0 z-10" style={{ paddingTop: 'clamp(8px, env(safe-area-inset-top, 8px), 72px)' }}>
        <div className="max-w-6xl mx-auto px-4 py-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-3">
              <Button variant="quiet" size="sm" className="text-white"
                onClick={() => navigate('/')}
                title="Home"
              >
                <Home className="w-5 h-5" />
              </Button>
              <div>
                <h1 className="text-xl font-bold bg-gradient-to-r from-pink-500 to-purple-600 bg-clip-text text-transparent">DripLove</h1>
                <p className="text-sm text-gray-300">Games</p>
              </div>
            </div>
            <div className="hidden sm:flex items-center gap-2 rounded-full border border-pink-500/40 bg-black/60 px-3 py-1.5 text-xs font-medium text-gray-200">
              <span className="h-2 w-2 rounded-full bg-emerald-400" />
              Practice for real chats
            </div>
          </div>
        </div>
      </div>

      {/* Scrollable body */}
      <div className="flex-1 overflow-y-auto overflow-x-hidden pb-8">
        <div className="max-w-6xl mx-auto px-4 pb-32 pb-safe-offset-32">
          <div className="mb-5 pt-4">
            <h2 className="text-lg sm:text-xl font-semibold text-white">Pick your vibe</h2>
            <p className="text-sm text-gray-300">Quick, fun games to sharpen your dating game.</p>
          </div>

          <div className="grid grid-cols-1 min-[400px]:grid-cols-2 xl:grid-cols-3 gap-3 sm:gap-4 dl-stagger">
          {games.map((game, index) => {
            const IconComponent = game.icon;
            return (
              <Card variant="surface"
                key={game.id}
                style={{ '--i': index } as React.CSSProperties}
                className="group flex flex-col active:scale-[0.98] overflow-hidden backdrop-blur-sm hover:border-pink-500/70 hover:shadow-xl hover:shadow-pink-500/10 hover:-translate-y-0.5 transition-all duration-250 cursor-pointer h-full"
                onClick={() => navigate(game.path)}
              >
                <div className="relative">
                  <img
                    src={game.image}
                    alt={`${game.title} artwork`}
                    className="h-16 sm:h-20 w-full object-cover"
                    loading="lazy"
                    decoding="async"
                  />
                  <div className="absolute inset-0 bg-gradient-to-t from-black/60 via-transparent to-transparent" />
                  <div className={`absolute right-2 top-2 p-2 rounded-xl bg-gradient-to-br ${game.gradient} shadow-lg ring-2 ring-pink-500/40`}>
                    <IconComponent className="w-4 h-4 text-white" />
                  </div>
                </div>

                <CardHeader className="p-3 pb-1.5">
                  <div className="flex items-start gap-3">
                    <div className="flex-1">
                      <div className="inline-flex items-center rounded-full bg-white/10 px-2 py-0.5 text-[11px] font-medium text-gray-200 mb-1.5">
                        {game.subtitle}
                      </div>
                      <CardTitle className="text-sm sm:text-base mb-0.5 text-white leading-tight">{game.title}</CardTitle>
                      <p className="text-xs font-medium text-gray-300">{game.tagline}</p>
                    </div>
                  </div>
                </CardHeader>
                <CardContent className="p-3 pt-0 flex flex-col flex-1">
                  <p className="text-xs text-gray-400 mb-3">{game.description}</p>
                  <Button variant="primary" size="md" className="mt-auto w-full"
                   
                    onClick={(e) => {
                      e.stopPropagation();
                      navigate(game.path);
                    }}
                  >
                    {game.cta}
                  </Button>
                </CardContent>
              </Card>
            );
          })}
          </div>
        </div>
      </div>
    </div>
  );
};

export default Games;

# Roadmap

## Selected security findings
- [x] Restrict public settings to the four existing client-needed settings
- [x] Replace full payment configuration reads with current customer-facing prices
- [x] Verify live public price/settings restrictions, security rescan, compilation, and 25 pricing tests
- [ ] Restrict profile access without breaking discovery/chat — waiting for confirmation of the broader safe-profile reader change

## Discovery review and Android swipe performance
- [x] Explain actual DripCheck and Circle injection/ranking behavior over 50 swipes
- [x] Research fair reciprocal recommendations; propose improvements without implementing ranking changes
- [x] Reduce repeated gesture renders and cancel accumulated idle image work; 80 targeted tests passed
- [x] Verify desktop/mobile signed-out preview and compilation
- [ ] Verify signed-in swiping on a real Android device — external authentication cannot provide a test session; native device required

## Native payment unlocking
- [x] Show immediate progress while Apple/Google verify the purchase
- [x] Synchronize confirmed premium access across the running app before celebrating
- [x] Test activation, retry, tier changes, and existing native purchase flows (85 automated tests passed)
- [ ] Verify a real paid purchase on iOS and Android — requires store devices and a test purchase

- [x] Keep admin deletion updates in place without page-wide loaders
- [x] Remove redundant content Remove controls
- [x] Allow confirmed account deletion from the admin user preview
- [x] Pass moderation/image tests, check preview runtime, and resolve the existing compilation error
- [ ] Verify deletions with a signed-in admin account — blocked: this project's external sign-in does not provide a test session

- [x] Smooth profile info expand/collapse across Discover, Liked Me, preview, and Circle
- [x] Replace Chat and Liked Me pull-to-refresh loader with small hopping logo
- [x] Keep all Admin inputs visible above mobile keyboards
- [x] Verify typecheck, runtime, and key mobile interactions
- [x] Unify like and match outcomes across Discover, Liked Me, and Circle
- [x] Refine Circle category and daily-like overlays
- [x] Verify web, iOS, and Android-safe behavior

## Feel, music, hello and queue rules (Dec 2026)
- [x] One swipe engine (velocity-true throw, spring snap-back, grab-point lean, commit-line cue) shared by Discover, Liked Me and the profile preview
- [x] Sounds, touch feedback (iOS and Android haptics) and the matching on/off switches in Profile; slim switches app-wide
- [x] Popups, sheets, menus, toasts, chat and pull-to-refresh share one motion vocabulary
- [x] Swipe guide that demonstrates the gestures on the real card
- [x] Replying to a hello celebrates the match in the chat (client)
- [ ] Hello reply = real mutual like + "It's a match" push (supabase/pending-review/20261209000000_*) — written, waiting to be applied
- [ ] One canonical "who is never shown" rule for every queue (supabase/pending-review/20261209010000_*) — written, waiting to be applied
- [x] Music shows and plays on Circle, Discover and Liked Me (one bottom-sheet player, seven providers); Circle overview and opened profile agree
- [ ] More games, smarter rotation
- [ ] docs/APP_RULES.md: the rules the app enforces, and where two parts disagree


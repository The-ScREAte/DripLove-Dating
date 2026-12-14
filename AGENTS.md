# Architecture rules

- Customer pricing reads use the price-only database function; full payment configuration remains administrator-only to avoid exposing operational fields.
- Public app settings use an explicit client-needed identifier allowlist so newly added operational settings are private by default.

- Admin user previews delegate account deletion to the parent admin action so confirmation, face cleanup, and account deletion use the existing single path.
- Admin deletion actions update loaded lists in place; refresh counts separately to avoid page-wide loading flashes.
- Native purchase success must confirm the purchased tier and publish the server subscription to mounted screens before celebrating; shared reads supersede older requests so stale free access cannot return.
- Pull-to-refresh exists only on Profile, Liked Me and Chat, all through `usePullToRefresh`: it starts only from a list resting at the very top, never from a flick, and the hopping logo stays at least 3 s while the page reloads fresh.
- Swipe distance feedback stays in the shared gesture engine's DOM frame updates; publish direction changes only to avoid repeated full-page renders during Android gestures.
- Discover idle image warming targets upcoming cards and cancels scheduled work on interaction or cleanup so background work cannot accumulate during swiping.

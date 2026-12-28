# Migrations waiting for review

These SQL files are **NOT applied** to the live database and are deliberately kept out of
`supabase/migrations/` so a Supabase GitHub integration / `supabase db push` cannot apply them by accident.

- `20261126130000_payment_hardening_for_review.sql` - payment hardening (unique payment reference index, revoke
  `handle_payment_failure` from logged-in users, cron recipe). Deploy the payment edge functions together with it.
- `20261127000000_icebreakers_for_review.sql` - "Break the ice" (table, RPCs, RLS, push trigger, and a replacement of
  `notify_like_received` with the same body plus a guard). Until it is applied the feature hides itself, or run the app
  with `?icebreakerPreview=1` to preview the popup with mocked data.

To apply one after review: move it into `supabase/migrations/` (keep the timestamp order) and run it, then check the
verification SQL in the comments at the bottom of the file.

## Undo + server-side swipe limit (added 2026-11-26)
- `20261128000000_free_undo_limit_2_for_review.sql` - free undo limit 1 -> 2 per day in `update_user_usage`. The app already shows 2; until this is applied the server refuses the 2nd undo.
- `20261128010000_server_side_swipe_limits_for_review.sql` - `discover_swipe` (limit + like/pass + usage in one transaction) and `undo_pass` (2/day free, gives the swipe back). The app calls them when they exist and falls back to the old calls when they don't. Apply the undo-limit file first.


## Applied 2026-11-27
`20261128000000_free_undo_limit_2_for_review.sql` and `20261128010000_server_side_swipe_limits_for_review.sql` were consolidated (with the ownership guard, expiry-aware premium, block/cooldown checks) into `supabase/migrations/20261127190000_server_side_swipe_limits.sql` and applied. Do not apply the two files above.


## Break the ice: weekly allowance + 24h reply timer (added 2026-11-28)
`20261128120000_icebreakers_weekly_24h_for_review.sql` is the ONE file to apply for "Break the ice" (it replaces
`20261127000000_icebreakers_for_review.sql`, which must NOT be applied). 10 hellos per 7 days (renews, no carry-over),
24 hours for the other person to answer, expired hellos return the person to the sender's queue, 5-minute cleanup cron,
`notify_like_received` based on the current live body. Kept out of `supabase/migrations/` until you approve it. To apply:
move it into `supabase/migrations/` (same name without `_for_review`) and run it; verification SQL is in the comments.


## Applied 2026-11-28
`20261128120000_icebreakers_weekly_24h` was approved by the owner and applied; it now lives in `supabase/migrations/`.


## A reply to a hello is a match, one queue rule, like-back push (added 2026-12-09)
Three files, **in this order**, each run as ONE batch (SQL editor "Run", `supabase db push` or `apply_migration`), not statement by statement:
1. `20261209000000_icebreaker_reply_is_a_match_for_review.sql` - when the person a hello was sent to replies in the chat, the hello becomes a REAL mutual like (their like is recorded, not charged to their daily limit), and the person who said hi first gets one "It's a match" push. Also adds the missing like for hellos answered before this fix (2 on production today). A failure inside never blocks the reply.
2. `20261209010000_queue_rules_one_source_of_truth_for_review.sql` - `queue_hidden_ids()`, the ONE definition of who is never shown to a member (liked, recently passed, matched, blocked either way, cool-down, waiting or declined hello); the deck, both Circle overloads, Sign and Energy subtract it on the server instead of trusting the phone's list; a like-back also answers a waiting hello. Patches the live function bodies by exact text and aborts, changing nothing, if a body is not what was reviewed.
3. (optional) `20261209020000_icebreaker_like_back_push_for_review.sql` - the person who said hi first also gets the "It's a match" push when the other person likes back instead of replying. A product choice, so it is its own file.

Tested 2026-12-09 on a local replica (PostgreSQL 17.4) holding byte-identical copies of the live function bodies and ACLs: every check passed, the files are idempotent, and the replica could not show real concurrency, `pg_net` delivery or RLS. Run each file's VERIFY queries afterwards, then do a real test with two TEST accounts.
Apply file 2 **before** `supabase/migrations_staged/20261201000000_profiles_column_privacy.sql`: that file renames the same RPCs, so the queue patch would abort.
After applying, move each file to `supabase/migrations/` without the `_for_review` suffix.


## Applied 2026-12-09
`20261209000000_icebreaker_reply_is_a_match` was applied to production (verified: 5 copy rows, 0 answered hellos missing the replier's like) and now lives in `supabase/migrations/`.
`20261209010000_queue_rules_one_source_of_truth` was applied later the same day and verified (queue_hidden_ids locked down, 5 builders patched, like-back trigger present); it now lives in `supabase/migrations/`. Only the optional like-back push file (`20261209020000_...`) is still waiting here.


## People with a photo come first + admin "No photos" list (added 2026-12-09)
`20261209030000_photos_first_and_admin_no_photo_list_for_review.sql` - NOT applied (the production apply was blocked). Members without a live photo
(`is_approved = true and image_order <> -1`, 376 of 5,134 at the time) get 0.35 of the normal weight on the DripCheck deck and both Circle overloads
(still shown, further down; live boosts untouched), and adds `admin_users_without_photos(limit, offset, search)` for the Content tab. Patches are exact-text
replacements that abort if a live body differs (all three anchors verified once each on 2026-12-09). Run the whole file in one go; then move it to
`supabase/migrations/` without `_for_review`. Until it is applied the admin "No Photos" tab uses a direct-query fallback (same list, no reason labels).


## Applied 2026-12-09 (later the same day)
Applied to production and verified: `20261209010000` queue rules, `20261209020000` like-back push (moved to `supabase/migrations/`), `20261209030000` photos first + admin "No photos" list
(deck + both Circle overloads weighted 0.35 without a live photo; admin function returns 376 and refuses non-admins), and `20261205020000_location_checks` (RLS on, no client access).
Deliberately NOT applied: `20261126130000_payment_hardening` (its EXECUTE revoke is already live; its unique payment-reference index is skipped while 13 payment references
are duplicated - clean those first), `20261127000000_icebreakers` (superseded, must never be applied), the two swipe-limit files (already consolidated and live),
`migrations_staged/20261201000000_profiles_column_privacy` (breaks every installed old app build; follow its runbook after adoption) and
`migrations_staged/20261205010000_three_daily_pushes` (the owner declined it on 2026-12-05; it changes how many pushes every member gets).


## Applied 2026-12-09: Silver / Gold tiers
`20261210000000_subscription_tiers_gold_priority` is live (moved to `supabase/migrations/`): `user_subscriptions.tier` (all 5,135 rows = silver), `payment_config.gold_price`,
`is_gold_member()` (not callable by app users), Gold 1.5x weight on the deck and both Circle overloads (deck and Circle still return rows). Deploy the edge functions next.


## Status 2026-12-28
Applied today and moved to `supabase/migrations/`: `20261227200000_invite_fixes.sql`, `20261228000000_story_admin_delete.sql`,
`20261228010000_follow_up_live_flag.sql` (the match follow-ups migration `20261227100000_match_follow_ups.sql` was applied on 2026-12-27).
Already live (do not apply): the undo-limit / server-side swipe-limit files (consolidated into `20261127190000_server_side_swipe_limits.sql`)
and the first icebreakers file (replaced by `20261128120000_icebreakers_weekly_24h_for_review.sql`; the feature is live).
Still waiting for a decision: `20261126130000_payment_hardening_for_review.sql` (deploy the payment edge functions together with it)
and `20261211010000_enticing_notification_copy_for_review.sql` (wording only).

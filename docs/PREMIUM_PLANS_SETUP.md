# Premium tiers: Silver and Gold

Two monthly subscriptions. Gold costs more and adds extras on top of everything Silver has.

| Tier | Price (you set it in the stores) | In-app | iOS product ID | Android subscription ID |
|---|---|---|---|---|
| Silver | e.g. $11.99 / month | "All Premium features" | `com.driplove.dating.premium.monthlysub2` (exists) | `premium_monthly` (exists - every current Android Premium member is on it) |
| Gold | e.g. $16.99 / month | "Everything in Silver, plus more" + Priority placement | `com.driplove.dating.premium.monthlysub3` (exists) | `premium_gold` (NEW) |

**Gold extras today:** priority placement in Discover and Circle (a Gold member's weight is 1.5x; nobody is hidden). To add more Gold perks
later, add the id to `GOLD_PERKS` in `src/constants/premiumPlans.ts`, a line under `premium.plans.perks.<id>` in the language files, and enforce it on the server.

Prices are never typed into the app: the screen shows whatever each store charges, in each member's own currency.
The app shows the two-tier choice only when the store returns BOTH products; with one it behaves as before.

## Names

Implemented: **Silver** and **Gold** (translated in all 8 languages, strings `premium.plans.silver.*` / `premium.plans.gold.*`).
Other good pairs if you prefer: **Plus / Elite**, **Premium / Premium Gold**, **Premium / Premium Plus**. Use the same display names in both stores.

## Which existing member is which tier

* iOS: whoever is subscribed to `monthlysub3` is **Gold**, `monthlysub2` is **Silver**. If you would rather swap them, swap the two ids in
  `src/constants/premiumPlans.ts` AND `supabase/functions/_shared/premium-plans.ts` (one line each). The tier is read from the product at the next
  receipt validation / renewal notification; until then everybody already subscribed counts as Silver (the database default).
* Android: everyone already subscribed is on `premium_monthly` = Silver. Gold is a new subscription, so nobody is Gold until they buy it.

## Steps, in this order

### 1. Database (once)
Apply `supabase/pending-review/20261210000000_subscription_tiers_gold_priority_for_review.sql` (SQL editor, one run; or tell me to apply it).
It adds `user_subscriptions.tier` (default `silver`), `payment_config.gold_price` (web Gold price), `is_gold_member()` and the Gold priority weight. Safe for old app builds. It must go in BEFORE step 2.

### 2. Edge functions
```
supabase functions deploy iap-receipt-validator google-iap-validator apple-app-store-webhook google-play-webhook sync-google-subscriptions subscription-checker paystack-init paystack-verify paystack-webhook paystack-recurring-billing --project-ref tgjsyyihabsovironesw
supabase secrets set IAP_GOLD_PRICE_RATIO=1.42 --project-ref tgjsyyihabsovironesw
```
`IAP_GOLD_PRICE_RATIO` = Gold price / Silver price (16.99 / 11.99 = 1.42). A receipt carries no price, so a Gold payment is recorded as the configured
monthly amount (Admin > payment config) times this ratio, for revenue and influencer commission.

### 2b. Web (card checkout)
The web has the same two tiers. Set the prices in **Admin > Payment settings**: the usual price field is **Silver**; the new **Gold price** field (same currency)
turns Gold on. Leave Gold empty and the web keeps one plan. Prices are charged in GHS at the live exchange rate, as before.
Gold is recognised from the amount actually paid (a Silver-sized payment can never become Gold, whatever the browser sends), and a Gold member renews at the Gold price.
To look at the web screen on your computer BEFORE the database step: run the app locally and open the Premium screen with `?plansPreview=1` in the address
(sample prices, development server only).

### 3. App Store Connect (iOS)
1. Monetization > Subscriptions > your subscription group. You already have two monthly products in it.
2. Open `...monthlysub2` (Silver): set display name **Silver** (or your name), description, and its price (e.g. $11.99).
3. Open `...monthlysub3` (Gold): display name **Gold**, description mentioning the extras, price (e.g. $16.99).
4. Group order: Gold above Silver (higher level) so Silver -> Gold is an immediate upgrade and Gold -> Silver applies at renewal.
5. Both products must be **Ready to Submit / Approved**; a changed price or name goes through App Review with the next build.
6. Optional: give both the same free-trial intro offer so the cards show the same promise.
7. Test: Users and Access > Sandbox testers; sign in under Settings > App Store > Sandbox Account.

### 4. Google Play Console (Android)
1. Keep `premium_monthly` as Silver: update its name/benefits and set its price if you want it at $11.99
   (a price change for existing subscribers needs their opt-in in Play Console; new buyers get the new price right away).
2. Monetize with Play > Subscriptions > **Create subscription**: Product ID `premium_gold` (exactly), name **Gold**, benefits, one auto-renewing
   monthly **base plan** (any base plan ID, e.g. `gold-monthly`), price $16.99, regions, then **Activate**.
3. Optional: the same free-trial offer as Silver.
4. Release the new build to Internal testing, add licence testers (Setup > License testing), install from the Play link, buy.

### 5. Release the app
Android 1.23.58 (112) and iOS 2.1.1 (4) are already numbered. Release only after steps 1-4.

## 6. Check it works
1. Premium screen shows **Gold** (selected, with the extras) and **Silver**, each at the store's real price.
2. Buy Silver: Premium active; `user_subscriptions.tier = 'silver'`. Buy Gold on another test account: `tier = 'gold'`.
3. `subscription_payments.amount` for Gold = Silver amount x ratio.
4. Gold account appears earlier on Discover/Circle on other accounts (run with a few test accounts over a day; it is a 1.5x weight, not a fixed slot).
5. Restore purchases on a second device restores either tier.

Not changed: a Silver member has no "upgrade to Gold" button yet (they can buy Gold from the Premium screen
after their Silver ends, or from the store's own subscription page).

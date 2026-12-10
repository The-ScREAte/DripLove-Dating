-- Web (card) checkout: the four plan prices and a flat discount for members in African countries.
-- The prices are the same as the app stores: Silver $7.99 a week / $19.99 a month, Gold $12.99 a week / $34.99 a month.
-- africa_discount_usd is taken off EVERY web plan for a member whose profile country is in Africa (list in
-- supabase/functions/_shared/payment-guards.ts AFRICAN_COUNTRY_CODES and src/constants/premiumPlans.ts). Null or 0 = no discount.
alter table public.payment_config
  add column if not exists africa_discount_usd numeric;

alter table public.payment_config
  drop constraint if exists payment_config_africa_discount_usd_check;
alter table public.payment_config
  add constraint payment_config_africa_discount_usd_check check (africa_discount_usd is null or (africa_discount_usd >= 0 and africa_discount_usd < 5));

comment on column public.payment_config.africa_discount_usd is
  'USD taken off every web plan price for members whose profile country is in Africa (null/0 = none).';

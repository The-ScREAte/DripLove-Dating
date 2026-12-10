-- =====================================================================================
-- WEEKLY AND MONTHLY PRICES FOR BOTH TIERS (owner, 2026-12-10)
--
--                 1 week     1 month
--   Silver        $7.99      $19.99
--   Gold          $12.99     $34.99
--
--   1. user_subscriptions.billing_period ('week' | 'month', default 'month'): how long one payment lasts. Written only by the
--      server (purchase functions / admins); an app session can never change it (same pin as tier / legacy_unlimited).
--   2. payment_config.silver_week_price / gold_week_price: the two weekly prices for the web card checkout (the existing
--      default_international_price = Silver monthly and gold_price = Gold monthly stay as they are). NULL = no weekly plan on the web.
-- Exact-text patch of the live trigger body; aborts changing nothing if it is not what was reviewed; safe to run twice.
-- =====================================================================================
alter table public.user_subscriptions add column if not exists billing_period text not null default 'month';

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'user_subscriptions_billing_period_check' and conrelid = 'public.user_subscriptions'::regclass) then
    alter table public.user_subscriptions add constraint user_subscriptions_billing_period_check check (billing_period in ('week', 'month'));
  end if;
end $$;

alter table public.payment_config add column if not exists silver_week_price numeric;
alter table public.payment_config add column if not exists gold_week_price numeric;

do $$
declare
  v_def text;
  v_old constant text := $a$      NEW.tier := 'silver';
      NEW.legacy_unlimited := false;
    ELSE
      NEW.tier := OLD.tier;
      NEW.legacy_unlimited := OLD.legacy_unlimited;$a$;
  v_new constant text := $b$      NEW.tier := 'silver';
      NEW.legacy_unlimited := false;
      NEW.billing_period := 'month';
    ELSE
      NEW.tier := OLD.tier;
      NEW.legacy_unlimited := OLD.legacy_unlimited;
      NEW.billing_period := OLD.billing_period;$b$;
begin
  select pg_get_functiondef('public.protect_subscription_entitlement()'::regprocedure) into v_def;
  if position(v_new in v_def) > 0 then
    return;  -- already applied
  end if;
  if (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old) <> 1 then
    raise exception 'billing period: the live protect_subscription_entitlement is not what was reviewed';
  end if;
  execute replace(v_def, v_old, v_new);
end $$;

notify pgrst, 'reload schema';

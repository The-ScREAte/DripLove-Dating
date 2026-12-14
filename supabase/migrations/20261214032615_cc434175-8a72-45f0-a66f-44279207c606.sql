CREATE OR REPLACE FUNCTION public.get_public_plan_prices()
RETURNS TABLE(default_international_price numeric, default_international_currency text, gold_price numeric, silver_week_price numeric, gold_week_price numeric, africa_discount_usd numeric)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $function$
 SELECT c.default_international_price,c.default_international_currency,c.gold_price,c.silver_week_price,c.gold_week_price,c.africa_discount_usd
 FROM public.payment_config c ORDER BY c.created_at DESC,c.id LIMIT 1;
$function$;
REVOKE ALL ON FUNCTION public.get_public_plan_prices() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_public_plan_prices() TO anon,authenticated,service_role;
DROP POLICY "Users can read payment config" ON public.payment_config;
DROP POLICY "App settings are publicly readable" ON public.app_settings;
CREATE POLICY "Client-visible app settings only" ON public.app_settings FOR SELECT TO anon,authenticated USING (id IN ('ad_rates','paystack_mode','stripe_mode','promo_code_enabled'));

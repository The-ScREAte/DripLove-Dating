-- =====================================================================================
-- FOLLOW-UP to 20261210040000 (found by the local replica test of every tier number, 2026-12-10)
--
-- The trigger that pins user_subscriptions.tier / legacy_unlimited also pinned them for the server's OWN maintenance run
-- (the expiry cron, SQL editor, migrations: no app session, so auth.role() is NULL). handle_subscription_expiry therefore
-- could not reset a lapsed member's tier or grandfathering, and a lapsed grandfathered member would have come back as
-- unlimited on resubscribing. The pin now applies only to app sessions (the 'anon' / 'authenticated' roles), which are the
-- only callers that must never write these two columns. Edge functions (service role) and admins were already exempt.
-- Exact-text patch; aborts changing nothing if the live body is not what was reviewed; safe to run twice.
-- =====================================================================================
do $$
declare
  v_def text;
  v_old constant text := $a$  IF TG_OP = 'INSERT' THEN
    NEW.tier := 'silver';
    NEW.legacy_unlimited := false;
  ELSE
    NEW.tier := OLD.tier;
    NEW.legacy_unlimited := OLD.legacy_unlimited;
  END IF;$a$;
  v_new constant text := $b$  IF auth.role() IN ('anon', 'authenticated') THEN
    IF TG_OP = 'INSERT' THEN
      NEW.tier := 'silver';
      NEW.legacy_unlimited := false;
    ELSE
      NEW.tier := OLD.tier;
      NEW.legacy_unlimited := OLD.legacy_unlimited;
    END IF;
  END IF;$b$;
begin
  select pg_get_functiondef('public.protect_subscription_entitlement()'::regprocedure) into v_def;
  if position(v_new in v_def) > 0 then
    return;  -- already applied
  end if;
  if (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old) <> 1 then
    raise exception 'tier pin: the live protect_subscription_entitlement is not what was reviewed';
  end if;
  execute replace(v_def, v_old, v_new);
end $$;

notify pgrst, 'reload schema';

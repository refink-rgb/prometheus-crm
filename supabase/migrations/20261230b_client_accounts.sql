-- Client sign-ins: a client opens their dashboard (/client) in the same app as
-- the team, and must never reach anything but their own brands.
--
-- The app's tables let every signed-in account read and write, so a client
-- account needs a wall in the database itself. A client account is a Supabase
-- Auth user whose app_metadata has client_brand_ids. Only the service role can
-- set app_metadata, and it is part of every token.
--
--   block_client_accounts()  runs before every Data API request and refuses
--                            client accounts: every table, present and future.
--   client_accounts_no_files the same for private files in Storage.
--   client_accounts_blocked() tells the app the wall is up. The app won't make a
--                            client sign-in until it is.
--
-- /client reads through the server instead (src/lib/requests/client.ts), which
-- hands over only what a client may see.
--
-- Team accounts, public links and the service role are unaffected. Safe to
-- re-run. To undo:
--   ALTER ROLE authenticator RESET pgrst.db_pre_request; NOTIFY pgrst, 'reload config';

BEGIN;

CREATE OR REPLACE FUNCTION public.block_client_accounts() RETURNS void
LANGUAGE plpgsql STABLE SET search_path = '' AS $$
BEGIN
  IF COALESCE((NULLIF(current_setting('request.jwt.claims', true), '')::jsonb -> 'app_metadata') ? 'client_brand_ids', false) THEN
    RAISE insufficient_privilege USING MESSAGE = 'Client accounts have no direct access to data.';
  END IF;
END $$;
GRANT EXECUTE ON FUNCTION public.block_client_accounts() TO anon, authenticated, service_role;

DO $$
BEGIN
  IF to_regclass('storage.objects') IS NOT NULL THEN
    DROP POLICY IF EXISTS client_accounts_no_files ON storage.objects;
    CREATE POLICY client_accounts_no_files ON storage.objects AS RESTRICTIVE FOR ALL TO authenticated
      USING (NOT COALESCE((auth.jwt() -> 'app_metadata') ? 'client_brand_ids', false))
      WITH CHECK (NOT COALESCE((auth.jwt() -> 'app_metadata') ? 'client_brand_ids', false));
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.client_accounts_blocked() RETURNS boolean
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT 1 FROM pg_catalog.pg_db_role_setting s JOIN pg_catalog.pg_roles r ON r.oid = s.setrole
    WHERE r.rolname = 'authenticator' AND 'pgrst.db_pre_request=public.block_client_accounts' = ANY (s.setconfig))
  AND (to_regclass('storage.objects') IS NULL OR EXISTS (
    SELECT 1 FROM pg_catalog.pg_policies WHERE schemaname = 'storage' AND policyname = 'client_accounts_no_files'))
$$;
REVOKE EXECUTE ON FUNCTION public.client_accounts_blocked() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.client_accounts_blocked() TO service_role;

ALTER ROLE authenticator SET pgrst.db_pre_request = 'public.block_client_accounts';

COMMIT;

NOTIFY pgrst, 'reload schema';
NOTIFY pgrst, 'reload config';

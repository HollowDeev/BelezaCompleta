-- =============================================================================
-- MIGRATION: 20261202_rls_hardening_client_portal.sql
-- Purpose (R4): Harden RLS policies on PII tables (appointments, proposals,
--   triage_submissions, pre_reservations, salon_clients) to revoke public anon
--   SELECT/UPDATE/ALL USING (true) access.
--
-- WARNING — DO NOT APPLY UNTIL ALL 3 PREREQUISITES BELOW ARE DEPLOYED IN CODE:
--   1. src/app/page.tsx:
--      Currently calls SupabaseDataService.getAppointments() (for SlotPicker /
--      GamifiedTriage busy-slot calculation) and getProposals() from the browser
--      using the anon key. Before applying this migration, move busy-slot
--      retrieval to a non-PII public endpoint or SECURITY DEFINER RPC returning
--      only { date, startTime, endTime, stepBlocks } (no client_name/client_phone).
--   2. src/app/proposta/[id]/page.tsx:
--      Currently reads and approves proposals directly from the browser using the
--      anon Supabase client (getProposalById, recordProposalFirstView, approveProposal).
--      Before applying this migration, move these operations to server-side Route
--      Handlers using createServerSupabaseClient() (SUPABASE_SERVICE_ROLE_KEY).
--   3. src/app/api/cron/notifications/route.ts:
--      Currently calls SupabaseDataService.getAppointments() / saveAppointment()
--      which use the anon client. Before applying this migration, update it to
--      use createServerSupabaseClient() (SUPABASE_SERVICE_ROLE_KEY).
--
-- Note: /api/client-portal/lookup already uses createServerSupabaseClient()
--       preferring SUPABASE_SERVICE_ROLE_KEY, so it continues working after RLS
--       hardening. Do NOT re-run legacy scripts/fix-rls-policies.mjs afterwards.
-- =============================================================================

-- 1. appointments
DROP POLICY IF EXISTS "Public Read Appointments" ON public.appointments;
DROP POLICY IF EXISTS "Public Update Appointments" ON public.appointments;
DROP POLICY IF EXISTS "Public Insert Appointments" ON public.appointments;
DROP POLICY IF EXISTS "Staff Manage Appointments" ON public.appointments;

CREATE POLICY "Staff Manage Appointments" ON public.appointments
    FOR ALL TO authenticated
    USING (true)
    WITH CHECK (true);

-- 2. proposals
DROP POLICY IF EXISTS "Public Read Proposals" ON public.proposals;
DROP POLICY IF EXISTS "Public Update Proposals" ON public.proposals;
DROP POLICY IF EXISTS "Public Insert Proposals" ON public.proposals;
DROP POLICY IF EXISTS "Public Manage Proposals" ON public.proposals;
DROP POLICY IF EXISTS "Staff Manage Proposals" ON public.proposals;

CREATE POLICY "Staff Manage Proposals" ON public.proposals
    FOR ALL TO authenticated
    USING (true)
    WITH CHECK (true);

-- 3. triage_submissions
DROP POLICY IF EXISTS "Public Read Submissions" ON public.triage_submissions;
DROP POLICY IF EXISTS "Public Update Submissions" ON public.triage_submissions;
DROP POLICY IF EXISTS "Staff Manage Submissions" ON public.triage_submissions;

CREATE POLICY "Staff Manage Submissions" ON public.triage_submissions
    FOR ALL TO authenticated
    USING (true)
    WITH CHECK (true);

-- Keep public form submission insert if client triage posts directly from browser
DROP POLICY IF EXISTS "Public Insert Submissions" ON public.triage_submissions;
CREATE POLICY "Public Insert Submissions" ON public.triage_submissions
    FOR INSERT TO anon, authenticated
    WITH CHECK (true);

-- 4. pre_reservations
DROP POLICY IF EXISTS "Public read pre reservations" ON public.pre_reservations;
DROP POLICY IF EXISTS "Public Update Pre Reservations" ON public.pre_reservations;
DROP POLICY IF EXISTS "Staff manage pre reservations" ON public.pre_reservations;

CREATE POLICY "Staff manage pre reservations" ON public.pre_reservations
    FOR ALL TO authenticated
    USING (true)
    WITH CHECK (true);

DROP POLICY IF EXISTS "Public insert pre reservations" ON public.pre_reservations;
CREATE POLICY "Public insert pre reservations" ON public.pre_reservations
    FOR INSERT TO anon, authenticated
    WITH CHECK (true);

-- 5. salon_clients
DROP POLICY IF EXISTS "Public Access salon_clients" ON public.salon_clients;
DROP POLICY IF EXISTS "Staff Manage salon_clients" ON public.salon_clients;

CREATE POLICY "Staff Manage salon_clients" ON public.salon_clients
    FOR ALL TO authenticated
    USING (true)
    WITH CHECK (true);

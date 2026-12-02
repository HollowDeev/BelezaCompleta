-- =============================================================================
-- MIGRATION: 20261202_phone_normalization_and_cleanup.sql
-- Purpose (R4): Non-breaking schema alignment for optional appointment phones,
--   non-destructive cleanup of invalid/<10-digit phone rows (e.g. "tati"),
--   cleanup of invalid synthetic salon_clients rows, and normalized phone indexes.
--
-- SAFETY:
--   - Safe and non-breaking: preserves all appointments (updates invalid phones
--     to '' instead of deleting rows).
--   - Review the commented PREVIEW SELECT queries before executing in production.
-- =============================================================================

-- 1. Schema alignment (R2): allow appointments without a phone number
ALTER TABLE public.appointments
    ALTER COLUMN client_phone DROP NOT NULL;

ALTER TABLE public.appointments
    ALTER COLUMN client_phone SET DEFAULT '';

-- 2. Immutable helper for canonical Brazilian phone digit normalization
--    (mirrors src/lib/phone.ts: strip \D, remove leading '55' ONLY when length > 11)
CREATE OR REPLACE FUNCTION public.normalize_br_phone(raw_phone TEXT)
RETURNS TEXT
LANGUAGE SQL
IMMUTABLE
AS $$
    SELECT CASE
        WHEN raw_phone IS NULL THEN ''
        WHEN length(regexp_replace(raw_phone, '\D', '', 'g')) > 11
             AND regexp_replace(raw_phone, '\D', '', 'g') LIKE '55%'
            THEN substring(regexp_replace(raw_phone, '\D', '', 'g') FROM 3)
        ELSE regexp_replace(raw_phone, '\D', '', 'g')
    END;
$$;

-- 3. Non-destructive cleanup of invalid/<10-digit/placeholder client_phone values on appointments
-- PREVIEW (uncomment to inspect affected rows such as "tati" or repeating/00-DDD placeholders before updating):
-- SELECT id, client_name, client_phone, date, status
-- FROM public.appointments
-- WHERE client_phone IS NULL
--    OR (
--        client_phone <> ''
--        AND (
--            length(public.normalize_br_phone(client_phone)) < 10
--            OR public.normalize_br_phone(client_phone) ~ '^(\d)\1+$'
--            OR public.normalize_br_phone(client_phone) LIKE '00%'
--        )
--    );

UPDATE public.appointments
SET client_phone = ''
WHERE client_phone IS NULL
   OR (
       client_phone <> ''
       AND (
           length(public.normalize_br_phone(client_phone)) < 10
           OR public.normalize_br_phone(client_phone) ~ '^(\d)\1+$'
           OR public.normalize_br_phone(client_phone) LIKE '00%'
       )
   );

-- 4. Cleanup of invalid synthetic CRM entries in salon_clients (< 10 valid digits or repeating/00-DDD placeholders)
-- PREVIEW (uncomment to inspect before deleting):
-- SELECT id, name, phone, created_at
-- FROM public.salon_clients
-- WHERE phone IS NULL
--    OR length(public.normalize_br_phone(phone)) < 10
--    OR public.normalize_br_phone(phone) ~ '^(\d)\1+$'
--    OR public.normalize_br_phone(phone) LIKE '00%';

DELETE FROM public.salon_clients
WHERE phone IS NULL
   OR length(public.normalize_br_phone(phone)) < 10
   OR public.normalize_br_phone(phone) ~ '^(\d)\1+$'
   OR public.normalize_br_phone(phone) LIKE '00%';

-- 5. Functional indexes on normalized phone digits for fast server-side lookups
CREATE INDEX IF NOT EXISTS idx_appointments_client_phone_digits
    ON public.appointments ((public.normalize_br_phone(client_phone)));

CREATE INDEX IF NOT EXISTS idx_proposals_client_phone_digits
    ON public.proposals ((public.normalize_br_phone(client_phone)));

CREATE INDEX IF NOT EXISTS idx_triage_submissions_client_phone_digits
    ON public.triage_submissions ((public.normalize_br_phone(client_phone)));

CREATE INDEX IF NOT EXISTS idx_pre_reservations_client_phone_digits
    ON public.pre_reservations ((public.normalize_br_phone(client_phone)));

CREATE INDEX IF NOT EXISTS idx_salon_clients_phone_digits
    ON public.salon_clients ((public.normalize_br_phone(phone)));

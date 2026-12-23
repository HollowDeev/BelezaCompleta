-- =============================================================================
-- MIGRATION: 20261223_appointment_confirmation_flow.sql
-- Purpose (R1, R2, R3, R5):
--   1. Add confirmation/decline audit columns & status check constraint on appointments.
--   2. Add composite index idx_appointments_prof_date_status.
--   3. Create atomic RPC create_public_appointment_atomic(...) with pg_advisory_xact_lock
--      and 1:1 parity with hasAppointmentSlotConflict.
--   4. Harden cancellation_requests RLS idempotently and ensure Realtime publications.
-- =============================================================================

-- 1. Novas colunas em public.appointments
ALTER TABLE public.appointments ADD COLUMN IF NOT EXISTS decline_reason TEXT;
ALTER TABLE public.appointments ADD COLUMN IF NOT EXISTS reviewed_by VARCHAR(255);
ALTER TABLE public.appointments ADD COLUMN IF NOT EXISTS reviewed_at TIMESTAMP WITH TIME ZONE;
ALTER TABLE public.appointments ADD COLUMN IF NOT EXISTS confirmed_at TIMESTAMP WITH TIME ZONE;
ALTER TABLE public.appointments ADD COLUMN IF NOT EXISTS declined_at TIMESTAMP WITH TIME ZONE;

-- 2. Check constraint idempotente de status
ALTER TABLE public.appointments DROP CONSTRAINT IF EXISTS appointments_status_check;
ALTER TABLE public.appointments
    ADD CONSTRAINT appointments_status_check CHECK (
        status IN (
            'pending_triage',
            'pending_confirmation',
            'pending_proposal',
            'proposal_sent',
            'confirmed',
            'in_service',
            'completed',
            'cancelled',
            'declined',
            'uncommitted_quote'
        )
    );

-- 3. Índice composto para consultas de disponibilidade e dashboard
CREATE INDEX IF NOT EXISTS idx_appointments_prof_date_status
    ON public.appointments(professional_id, date, status);

-- 4. Endurecimento idempotente de RLS em cancellation_requests (caso a tabela exista)
DO $$
BEGIN
    IF to_regclass('public.cancellation_requests') IS NOT NULL THEN
        ALTER TABLE public.cancellation_requests ENABLE ROW LEVEL SECURITY;

        DROP POLICY IF EXISTS "Public read cancellation requests" ON public.cancellation_requests;
        DROP POLICY IF EXISTS "Public insert cancellation requests" ON public.cancellation_requests;
        DROP POLICY IF EXISTS "Staff manage cancellation requests" ON public.cancellation_requests;

        CREATE POLICY "Staff manage cancellation requests" ON public.cancellation_requests
            FOR ALL TO authenticated
            USING (true)
            WITH CHECK (true);
    END IF;
END $$;

-- 5. Publicação Realtime idempotente para appointments e cancellation_requests
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
        CREATE PUBLICATION supabase_realtime;
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_publication_tables
        WHERE pubname = 'supabase_realtime'
          AND schemaname = 'public'
          AND tablename = 'appointments'
    ) THEN
        ALTER PUBLICATION supabase_realtime ADD TABLE public.appointments;
    END IF;

    IF to_regclass('public.cancellation_requests') IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM pg_publication_tables
        WHERE pubname = 'supabase_realtime'
          AND schemaname = 'public'
          AND tablename = 'cancellation_requests'
    ) THEN
        ALTER PUBLICATION supabase_realtime ADD TABLE public.cancellation_requests;
    END IF;
END $$;

ALTER TABLE public.appointments REPLICA IDENTITY FULL;
DO $$
BEGIN
    IF to_regclass('public.cancellation_requests') IS NOT NULL THEN
        ALTER TABLE public.cancellation_requests REPLICA IDENTITY FULL;
    END IF;
END $$;

-- 6. RPC atômica para criação de agendamentos públicos sem race condition
CREATE OR REPLACE FUNCTION public.create_public_appointment_atomic(
    p_org_id UUID,
    p_professional_id UUID,
    p_service_id UUID DEFAULT NULL,
    p_service_title VARCHAR DEFAULT NULL,
    p_procedures JSONB DEFAULT '[]'::jsonb,
    p_is_uncommitted_quote BOOLEAN DEFAULT FALSE,
    p_client_name VARCHAR DEFAULT '',
    p_client_phone VARCHAR DEFAULT '',
    p_client_email VARCHAR DEFAULT NULL,
    p_date DATE DEFAULT NULL,
    p_start_time VARCHAR DEFAULT NULL,
    p_end_time VARCHAR DEFAULT NULL,
    p_total_duration_min INT DEFAULT 60,
    p_price NUMERIC DEFAULT 0,
    p_payment_method VARCHAR DEFAULT NULL,
    p_payment_status VARCHAR DEFAULT 'pending',
    p_proposal_id UUID DEFAULT NULL,
    p_triage_submission_id UUID DEFAULT NULL,
    p_step_blocks JSONB DEFAULT '[]'::jsonb,
    p_notes TEXT DEFAULT NULL,
    p_id UUID DEFAULT NULL
)
RETURNS SETOF public.appointments
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_is_quote BOOLEAN := COALESCE(p_is_uncommitted_quote, FALSE);
    v_status VARCHAR(30) := CASE WHEN v_is_quote THEN 'uncommitted_quote' ELSE 'pending_confirmation' END;
    v_raw_phone TEXT := regexp_replace(COALESCE(p_client_phone, ''), '\D', '', 'g');
    v_clean_phone TEXT;
    v_existing public.appointments%ROWTYPE;
    v_conflict BOOLEAN := FALSE;
    v_target_id UUID;
    v_start_min INT;
    v_end_min INT;
BEGIN
    IF length(v_raw_phone) >= 12 AND left(v_raw_phone, 2) = '55' THEN
        v_clean_phone := substr(v_raw_phone, 3);
    ELSE
        v_clean_phone := v_raw_phone;
    END IF;

    IF NOT (COALESCE(p_start_time, '') ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$')
       OR NOT (COALESCE(p_end_time, '') ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$') THEN
        RAISE EXCEPTION 'INVALID_TIME_RANGE' USING ERRCODE = 'P0001';
    END IF;

    v_start_min := (split_part(p_start_time, ':', 1)::int * 60 + split_part(p_start_time, ':', 2)::int);
    v_end_min := (split_part(p_end_time, ':', 1)::int * 60 + split_part(p_end_time, ':', 2)::int);
    IF v_end_min <= v_start_min THEN
        RAISE EXCEPTION 'INVALID_TIME_RANGE' USING ERRCODE = 'P0001';
    END IF;

    IF (CASE WHEN jsonb_typeof(p_step_blocks) = 'array' THEN jsonb_array_length(p_step_blocks) ELSE 0 END) > 0 THEN
        IF EXISTS (
            SELECT 1
            FROM jsonb_array_elements(
                CASE WHEN jsonb_typeof(p_step_blocks) = 'array' THEN p_step_blocks ELSE '[]'::jsonb END
            ) AS elem
            WHERE COALESCE(elem->>'type', '') NOT IN ('active', 'pause')
               OR NOT (COALESCE(elem->>'startTime', '') ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$')
               OR NOT (COALESCE(elem->>'endTime', '') ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$')
               OR (split_part(elem->>'endTime', ':', 1)::int * 60 + split_part(elem->>'endTime', ':', 2)::int)
                  <= (split_part(elem->>'startTime', ':', 1)::int * 60 + split_part(elem->>'startTime', ':', 2)::int)
               OR (split_part(elem->>'startTime', ':', 1)::int * 60 + split_part(elem->>'startTime', ':', 2)::int) < v_start_min
               OR (split_part(elem->>'endTime', ':', 1)::int * 60 + split_part(elem->>'endTime', ':', 2)::int) > v_end_min
        ) THEN
            RAISE EXCEPTION 'INVALID_STEP_BLOCKS' USING ERRCODE = 'P0001';
        END IF;

        IF NOT EXISTS (
            SELECT 1
            FROM jsonb_array_elements(
                CASE WHEN jsonb_typeof(p_step_blocks) = 'array' THEN p_step_blocks ELSE '[]'::jsonb END
            ) AS elem
            WHERE elem->>'type' = 'active'
        ) THEN
            RAISE EXCEPTION 'INVALID_STEP_BLOCKS' USING ERRCODE = 'P0001';
        END IF;
    END IF;

    PERFORM pg_advisory_xact_lock(
        hashtext(COALESCE(p_professional_id::text, '') || ':' || COALESCE(p_date::text, ''))
    );

    IF NOT v_is_quote THEN
        -- Idempotência de duplo envio pendente para o mesmo cliente, serviço e intervalo
        SELECT a.* INTO v_existing
        FROM public.appointments a
        WHERE a.org_id = p_org_id
          AND a.professional_id = p_professional_id
          AND a.date = p_date
          AND a.start_time = p_start_time
          AND a.end_time = p_end_time
          AND a.status = 'pending_confirmation'
          AND COALESCE(a.is_uncommitted_quote, FALSE) = FALSE
          AND (
              (
                  v_clean_phone <> ''
                  AND (
                      CASE
                          WHEN length(regexp_replace(COALESCE(a.client_phone, ''), '\D', '', 'g')) >= 12
                               AND left(regexp_replace(COALESCE(a.client_phone, ''), '\D', '', 'g'), 2) = '55'
                          THEN substr(regexp_replace(COALESCE(a.client_phone, ''), '\D', '', 'g'), 3)
                          ELSE regexp_replace(COALESCE(a.client_phone, ''), '\D', '', 'g')
                      END = v_clean_phone
                      OR (
                          length(v_clean_phone) >= 10
                          AND length(
                              CASE
                                  WHEN length(regexp_replace(COALESCE(a.client_phone, ''), '\D', '', 'g')) >= 12
                                       AND left(regexp_replace(COALESCE(a.client_phone, ''), '\D', '', 'g'), 2) = '55'
                                  THEN substr(regexp_replace(COALESCE(a.client_phone, ''), '\D', '', 'g'), 3)
                                  ELSE regexp_replace(COALESCE(a.client_phone, ''), '\D', '', 'g')
                              END
                          ) >= 10
                          AND left(
                              CASE
                                  WHEN length(regexp_replace(COALESCE(a.client_phone, ''), '\D', '', 'g')) >= 12
                                       AND left(regexp_replace(COALESCE(a.client_phone, ''), '\D', '', 'g'), 2) = '55'
                                  THEN substr(regexp_replace(COALESCE(a.client_phone, ''), '\D', '', 'g'), 3)
                                  ELSE regexp_replace(COALESCE(a.client_phone, ''), '\D', '', 'g')
                              END, 2
                          ) = left(v_clean_phone, 2)
                          AND right(
                              CASE
                                  WHEN length(regexp_replace(COALESCE(a.client_phone, ''), '\D', '', 'g')) >= 12
                                       AND left(regexp_replace(COALESCE(a.client_phone, ''), '\D', '', 'g'), 2) = '55'
                                  THEN substr(regexp_replace(COALESCE(a.client_phone, ''), '\D', '', 'g'), 3)
                                  ELSE regexp_replace(COALESCE(a.client_phone, ''), '\D', '', 'g')
                              END, 8
                          ) = right(v_clean_phone, 8)
                      )
                  )
              )
              OR (
                  v_clean_phone = ''
                  AND lower(trim(COALESCE(a.client_name, ''))) = lower(trim(COALESCE(p_client_name, '')))
              )
          )
          AND lower(COALESCE(NULLIF(trim(a.service_title), ''), 'Atendimento Personalizado'))
              = lower(COALESCE(NULLIF(trim(p_service_title), ''), 'Atendimento Personalizado'))
          AND (
              p_service_id IS NULL
              OR p_service_id = '22222222-2222-4222-8222-222222222221'::uuid
              OR a.service_id = p_service_id
          )
        ORDER BY a.created_at DESC
        LIMIT 1;

        IF FOUND THEN
            RETURN NEXT v_existing;
            RETURN;
        END IF;

        -- Verificação de conflito de intervalos ativos (paridade 1:1 com hasAppointmentSlotConflict)
        WITH cand_active AS (
            SELECT
                (split_part(elem->>'startTime', ':', 1)::int * 60 + split_part(elem->>'startTime', ':', 2)::int) AS s_min,
                (split_part(elem->>'endTime', ':', 1)::int * 60 + split_part(elem->>'endTime', ':', 2)::int) AS e_min
            FROM jsonb_array_elements(
                CASE WHEN jsonb_typeof(p_step_blocks) = 'array' THEN p_step_blocks ELSE '[]'::jsonb END
            ) AS elem
            WHERE elem->>'type' = 'active'
              AND (elem->>'startTime') ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
              AND (elem->>'endTime') ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
              AND (split_part(elem->>'startTime', ':', 1)::int * 60 + split_part(elem->>'startTime', ':', 2)::int) >= v_start_min
              AND (split_part(elem->>'endTime', ':', 1)::int * 60 + split_part(elem->>'endTime', ':', 2)::int) <= v_end_min
              AND (split_part(elem->>'endTime', ':', 1)::int * 60 + split_part(elem->>'endTime', ':', 2)::int) >
                  (split_part(elem->>'startTime', ':', 1)::int * 60 + split_part(elem->>'startTime', ':', 2)::int)
        ),
        cand_blocks AS (
            SELECT s_min, e_min FROM cand_active
            UNION ALL
            SELECT v_start_min AS s_min, v_end_min AS e_min
            WHERE NOT EXISTS (SELECT 1 FROM cand_active)
        ),
        existing_blocks AS (
            SELECT
                (split_part(elem->>'startTime', ':', 1)::int * 60 + split_part(elem->>'startTime', ':', 2)::int) AS s_min,
                (split_part(elem->>'endTime', ':', 1)::int * 60 + split_part(elem->>'endTime', ':', 2)::int) AS e_min
            FROM public.appointments a
            CROSS JOIN LATERAL jsonb_array_elements(
                CASE WHEN jsonb_typeof(a.step_blocks) = 'array' THEN a.step_blocks ELSE '[]'::jsonb END
            ) AS elem
            WHERE a.professional_id = p_professional_id
              AND a.date = p_date
              AND a.status NOT IN ('cancelled', 'declined', 'pending_proposal', 'uncommitted_quote')
              AND COALESCE(a.is_uncommitted_quote, FALSE) = FALSE
              AND (CASE WHEN jsonb_typeof(a.step_blocks) = 'array' THEN jsonb_array_length(a.step_blocks) ELSE 0 END) > 0
              AND elem->>'type' = 'active'
              AND (elem->>'startTime') ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
              AND (elem->>'endTime') ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
            UNION ALL
            SELECT
                (split_part(a.start_time, ':', 1)::int * 60 + split_part(a.start_time, ':', 2)::int) AS s_min,
                (split_part(a.end_time, ':', 1)::int * 60 + split_part(a.end_time, ':', 2)::int) AS e_min
            FROM public.appointments a
            WHERE a.professional_id = p_professional_id
              AND a.date = p_date
              AND a.status NOT IN ('cancelled', 'declined', 'pending_proposal', 'uncommitted_quote')
              AND COALESCE(a.is_uncommitted_quote, FALSE) = FALSE
              AND (CASE WHEN jsonb_typeof(a.step_blocks) = 'array' THEN jsonb_array_length(a.step_blocks) ELSE 0 END) = 0
              AND a.start_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
              AND a.end_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
        )
        SELECT EXISTS (
            SELECT 1
            FROM cand_blocks c
            JOIN existing_blocks e
              ON GREATEST(c.s_min, e.s_min) < LEAST(c.e_min, e.e_min)
        ) INTO v_conflict;

        IF v_conflict THEN
            RAISE EXCEPTION 'SLOT_CONFLICT' USING ERRCODE = 'P0001';
        END IF;
    END IF;

    v_target_id := gen_random_uuid();

    INSERT INTO public.appointments (
        id,
        org_id,
        professional_id,
        service_id,
        service_title,
        procedures,
        is_uncommitted_quote,
        client_name,
        client_phone,
        client_email,
        date,
        start_time,
        end_time,
        total_duration_min,
        status,
        price,
        payment_method,
        payment_status,
        proposal_id,
        triage_submission_id,
        step_blocks,
        notes
    ) VALUES (
        v_target_id,
        p_org_id,
        p_professional_id,
        p_service_id,
        p_service_title,
        COALESCE(p_procedures, '[]'::jsonb),
        v_is_quote,
        p_client_name,
        COALESCE(v_clean_phone, ''),
        p_client_email,
        p_date,
        p_start_time,
        p_end_time,
        COALESCE(p_total_duration_min, 60),
        v_status,
        COALESCE(p_price, 0),
        p_payment_method,
        COALESCE(p_payment_status, 'pending'),
        p_proposal_id,
        p_triage_submission_id,
        COALESCE(p_step_blocks, '[]'::jsonb),
        p_notes
    );

    RETURN QUERY SELECT * FROM public.appointments WHERE id = v_target_id;
END;
$$;

GRANT EXECUTE ON FUNCTION public.create_public_appointment_atomic(
    UUID, UUID, UUID, VARCHAR, JSONB, BOOLEAN, VARCHAR, VARCHAR, VARCHAR,
    DATE, VARCHAR, VARCHAR, INT, NUMERIC, VARCHAR, VARCHAR, UUID, UUID, JSONB, TEXT, UUID
) TO service_role, authenticated;

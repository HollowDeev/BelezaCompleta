# Checklist Executável de Deploy — Branch `cancelamento_agendamento_cliente`

Este documento consolida **todas** as alterações de banco de dados (Supabase SQL) e de servidor/ambiente (Next.js / Vercel / Supabase / Evolution API) necessárias antes do `git push` e publicação da branch `cancelamento_agendamento_cliente`, cobrindo:

1. **Modificação anterior**: Solicitação de cancelamento pelo portal da cliente (`public.cancellation_requests`, `/meus-agendamentos`, `/api/client-portal/cancellations`, `/api/dashboard/cancellations`).
2. **Nova modificação**: Fluxo de confirmação e recusa pela Gleicy para serviços sem triagem feitos pela cliente (`public.appointments`, RPC atômica `create_public_appointment_atomic`, `/api/dashboard/appointments/confirmations`, endurecimento de auth staff em `/api/dashboard/*`).

---

## 1. Alterações de Banco de Dados (Supabase SQL) — Prontas para Execução

Execute os scripts no **SQL Editor** do Supabase na ordem abaixo. Todos os blocos principais foram estruturados de forma **idempotente** (podem ser re-executados com segurança).

### 1.0 Pré-requisitos já versionados (executar apenas se ainda não aplicados em produção)

Antes das alterações desta branch, confirme se as duas migrations de 02/12/2026 já foram aplicadas no banco de produção:

1. **`scripts/migrations/20261202_phone_normalization_and_cleanup.sql`**
   - Torna `public.appointments.client_phone` opcional (`DROP NOT NULL`, `DEFAULT ''`).
   - Cria a função `public.normalize_br_phone(TEXT)`.
   - Higieniza telefones inválidos em `public.appointments` e `public.salon_clients`.
   - Cria os índices funcionais `idx_appointments_client_phone_digits`, `idx_proposals_client_phone_digits`, `idx_triage_submissions_client_phone_digits`, `idx_pre_reservations_client_phone_digits` e `idx_salon_clients_phone_digits`.
2. **`scripts/migrations/20261202_rls_hardening_client_portal.sql`**
   - Remove políticas públicas abertas (`Public Read/Update/Insert`) das tabelas com PII (`appointments`, `proposals`, `triage_submissions`, `pre_reservations`, `salon_clients`) e mantém políticas restritas a `authenticated` (`"Staff Manage ..."` / `"Staff manage ..."`).
   - > **Atenção:** Nunca execute scripts legados como `scripts/fix-rls-policies.mjs` após aplicar o endurecimento de RLS.

---

### 1.1 Parte 1 — Modificação Anterior (`public.cancellation_requests`)

Cria a tabela `public.cancellation_requests`, seus índices, aplica **RLS endurecida** (removendo eventuais políticas públicas antigas, pois o portal da cliente acessa exclusivamente via rotas server-side com `SUPABASE_SERVICE_ROLE_KEY`) e habilita Realtime de forma idempotente:

```sql
-- =============================================================================
-- PARTE 1: TABELA public.cancellation_requests + ÍNDICES + RLS + REALTIME
-- =============================================================================

CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

CREATE TABLE IF NOT EXISTS public.cancellation_requests (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    org_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
    appointment_id UUID NOT NULL REFERENCES public.appointments(id) ON DELETE CASCADE,
    client_name VARCHAR(255) NOT NULL,
    client_phone VARCHAR(30) NOT NULL,
    reason TEXT NOT NULL,
    status VARCHAR(30) NOT NULL DEFAULT 'pending', -- 'pending', 'approved', 'rejected'
    admin_response TEXT,
    reviewed_by VARCHAR(255),
    reviewed_at TIMESTAMP WITH TIME ZONE,
    appointment_date DATE,
    appointment_start_time VARCHAR(10),
    appointment_end_time VARCHAR(10),
    appointment_service_title VARCHAR(255),
    appointment_price NUMERIC(10, 2),
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_cancellation_requests_status
    ON public.cancellation_requests(status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_cancellation_requests_appointment
    ON public.cancellation_requests(appointment_id);

CREATE INDEX IF NOT EXISTS idx_cancellation_requests_phone
    ON public.cancellation_requests(client_phone);

ALTER TABLE public.cancellation_requests ENABLE ROW LEVEL SECURITY;

-- Remove políticas públicas caso tenham sido criadas em versão anterior do schema
DROP POLICY IF EXISTS "Public read cancellation requests" ON public.cancellation_requests;
DROP POLICY IF EXISTS "Public insert cancellation requests" ON public.cancellation_requests;
DROP POLICY IF EXISTS "Staff manage cancellation requests" ON public.cancellation_requests;

CREATE POLICY "Staff manage cancellation requests" ON public.cancellation_requests
    FOR ALL TO authenticated
    USING (true)
    WITH CHECK (true);

-- Publicação Realtime idempotente
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
        CREATE PUBLICATION supabase_realtime;
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM pg_publication_tables
        WHERE pubname = 'supabase_realtime'
          AND schemaname = 'public'
          AND tablename = 'cancellation_requests'
    ) THEN
        ALTER PUBLICATION supabase_realtime ADD TABLE public.cancellation_requests;
    END IF;
END $$;

ALTER TABLE public.cancellation_requests REPLICA IDENTITY FULL;
```

---

### 1.2 Parte 2 — Nova Modificação (`public.appointments` confirmação/recusa & RPC atômico)

Executa integralmente o conteúdo de `scripts/migrations/20261223_appointment_confirmation_flow.sql`:

1. Adiciona 5 colunas de auditoria/recusa em `public.appointments` (`decline_reason`, `reviewed_by`, `reviewed_at`, `confirmed_at`, `declined_at`).
2. Aplica `CHECK` constraint `appointments_status_check` com os 10 status válidos (incluindo `'pending_confirmation'` e `'declined'`).
3. Cria o índice composto `idx_appointments_prof_date_status`.
4. Garante idempotentemente a política `"Staff manage cancellation requests"` e a publicação `supabase_realtime` + `REPLICA IDENTITY FULL` para `appointments` e `cancellation_requests`.
5. Cria a função RPC `public.create_public_appointment_atomic(...)` com `pg_advisory_xact_lock`, validação de horário/etapas (`INVALID_TIME_RANGE`, `INVALID_STEP_BLOCKS`), geração sempre via `gen_random_uuid()` (sem `ON CONFLICT (id) DO UPDATE`), normalização de `service_title` / `DEFAULT_SERVICE_ID` na idempotência de duplo envio e paridade 1:1 com `hasAppointmentSlotConflict` (expansão de blocos `'active'`, encaixes em `'pause'` e exceção `'SLOT_CONFLICT'`), além de `GRANT EXECUTE` para `service_role` e `authenticated`.

```sql
-- =============================================================================
-- PARTE 2: scripts/migrations/20261223_appointment_confirmation_flow.sql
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
```

---

### 1.3 SQL de Verificação Pós-Execução

Rode as consultas abaixo no SQL Editor do Supabase para confirmar que todas as alterações entraram em vigor corretamente:

```sql
-- 1. Confirmar novas colunas em public.appointments (esperado: 5 linhas)
SELECT column_name, data_type
FROM information_schema.columns
WHERE table_schema = 'public'
  AND table_name = 'appointments'
  AND column_name IN ('decline_reason', 'reviewed_by', 'reviewed_at', 'confirmed_at', 'declined_at')
ORDER BY column_name;

-- 2. Confirmar check constraint appointments_status_check
SELECT conname, pg_get_constraintdef(oid) AS definition
FROM pg_constraint
WHERE conrelid = 'public.appointments'::regclass
  AND conname = 'appointments_status_check';

-- 3. Confirmar índices novos em appointments e cancellation_requests (esperado: 4 linhas)
SELECT tablename, indexname
FROM pg_indexes
WHERE schemaname = 'public'
  AND indexname IN (
      'idx_appointments_prof_date_status',
      'idx_cancellation_requests_status',
      'idx_cancellation_requests_appointment',
      'idx_cancellation_requests_phone'
  )
ORDER BY tablename, indexname;

-- 4. Confirmar políticas RLS (não deve existir nenhuma política "Public *" em appointments ou cancellation_requests)
SELECT tablename, policyname, roles, cmd
FROM pg_policies
WHERE schemaname = 'public'
  AND tablename IN ('appointments', 'cancellation_requests')
ORDER BY tablename, policyname;

-- 5. Confirmar função RPC create_public_appointment_atomic e permissões
SELECT p.proname, pg_get_function_identity_arguments(p.oid) AS args
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
  AND p.proname = 'create_public_appointment_atomic';

-- 6. Confirmar Realtime (publicação supabase_realtime + REPLICA IDENTITY FULL = 'f')
SELECT pt.schemaname, pt.tablename, c.relreplident
FROM pg_publication_tables pt
JOIN pg_class c ON c.relname = pt.tablename
JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = pt.schemaname
WHERE pt.pubname = 'supabase_realtime'
  AND pt.schemaname = 'public'
  AND pt.tablename IN ('appointments', 'cancellation_requests')
ORDER BY pt.tablename;
```

---

## 2. Alterações de Servidor, Variáveis de Ambiente e Infraestrutura (Vercel / Supabase / Evolution API)

### 2.1 Variáveis de Ambiente (Vercel / Servidor Next.js)

#### Obrigatórias (críticas para produção)

| Variável | Onde é usada | Impacto se ausente / incorreta |
| --- | --- | --- |
| `NEXT_PUBLIC_SUPABASE_URL` | `src/lib/supabase/client.ts`, `src/lib/supabase/server.ts` | Desabilita o Supabase (sistema cai em `SalonStore` local). |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | `src/lib/supabase/client.ts`, `src/lib/supabase/server.ts` | Impede login no `/dashboard`, Realtime e consultas client-side. |
| `SUPABASE_SERVICE_ROLE_KEY` | `src/lib/supabase/server.ts` (`createServerSupabaseClient`), `src/lib/supabase/staffAuth.ts` (`requireStaffAuth`) | **CRÍTICA:** sem ela, o servidor usa a `anon` key como fallback. Após o endurecimento de RLS, `/api/public/appointments`, `/api/public/busy-slots`, `/api/client-portal/lookup`, `/api/client-portal/cancellations`, `/api/dashboard/*` e `/api/cron/notifications` passam a falhar por falta de permissão RLS. **Nunca expor com prefixo `NEXT_PUBLIC_`.** |

#### Opcionais / Integrações já existentes no código

| Variável | Onde é usada | Observação |
| --- | --- | --- |
| `NEXT_PUBLIC_SITE_URL` | `src/app/layout.tsx`, `src/app/robots.ts`, `src/app/sitemap.ts` | URL canônica do site (fallback: `https://espacogleicyronha.vercel.app`). |
| `NEXT_PUBLIC_APP_URL` / `APP_URL` | `src/lib/whatsapp/eventEngine.ts` | Base URL usada nos links enviados em lembretes WhatsApp (fallback para `VERCEL_URL` ou `https://gleicyronha.com.br`). |
| `EVOLUTION_API_URL` | `src/lib/whatsapp/evolutionClient.ts` | Endpoint da Evolution API v2 (fallback local: `http://localhost:8080`). Necessária em produção caso use envio automático (`sendWhatsappViaApi: true` ou cron). |
| `EVOLUTION_API_KEY` | `src/lib/whatsapp/evolutionClient.ts` | Chave `apikey` da Evolution API. |
| `EVOLUTION_INSTANCE_NAME` | `src/lib/whatsapp/evolutionClient.ts` | Nome da instância (padrão: `gleicy-salon`). |
| `CLOUDFLARE_R2_ACCOUNT_ID`, `CLOUDFLARE_R2_ACCESS_KEY_ID`, `CLOUDFLARE_R2_SECRET_ACCESS_KEY`, `CLOUDFLARE_R2_BUCKET_NAME`, `NEXT_PUBLIC_CLOUDFLARE_R2_PUBLIC_URL` | `src/lib/storage/r2Client.ts`, `/api/storage/upload` | Necessárias para upload de fotos na triagem em produção. |

> **Nota sobre `/api/cron/notifications`:** A rota `src/app/api/cron/notifications/route.ts` utiliza `createServerSupabaseClient()` (com `SUPABASE_SERVICE_ROLE_KEY`) e `EvolutionWhatsAppService.getConnectionState()`, e **não** verifica `CRON_SECRET` na implementação atual. Se você utiliza Vercel Cron, confirme que `SUPABASE_SERVICE_ROLE_KEY` e `EVOLUTION_API_*` estão configuradas (e, caso deseje restringir chamadas externas no futuro, adicione checagem de `CRON_SECRET` antes de expor publicamente).

---

### 2.2 Rotas API Next.js Novas / Atualizadas e Requisitos de Autenticação

Todas as rotas abaixo precisam estar no build publicado do Next.js:

| Rota | Origem | Autenticação / Segurança | Papel no fluxo |
| --- | --- | --- | --- |
| `GET` / `PATCH /api/dashboard/appointments/confirmations` | **Nova** (`src/app/api/dashboard/appointments/confirmations/route.ts`) | `requireStaffAuth` (`Authorization: Bearer <jwt>` + perfil ativo com `role` em `super_admin`, `salon_owner`, `professional`) | Lista pendentes/status (`GET`) e confirma ou recusa com motivo opcional (`PATCH`), validando transição a partir de `pending_confirmation` e conflito com cancelamentos pendentes. |
| `GET` / `PATCH /api/dashboard/cancellations` | **Nova / Endurecida** (`src/app/api/dashboard/cancellations/route.ts`) | `requireStaffAuth` (mesma regra acima; retorna `401` sem token e `403` para `role: 'client'`) | Lista solicitações de cancelamento (`GET`), aprova/rejeita (`PATCH`) e suporta `action: "resend_whatsapp"`. |
| `POST /api/client-portal/cancellations` | **Nova** (`src/app/api/client-portal/cancellations/route.ts`) | Pública para cliente; valida `phone` + `password` contra `salon_clients` via `SUPABASE_SERVICE_ROLE_KEY` | Cria solicitação em `public.cancellation_requests` vinculada a agendamento elegível. |
| `POST` / `GET /api/client-portal/lookup` | Atualizada (`src/lib/clientPortalLookup.ts`) | Pública por telefone normalizado; usa `SUPABASE_SERVICE_ROLE_KEY` | Retorna `appointments` (incluindo `declineReason`, `reviewedBy`, `reviewedAt`, `confirmedAt`, `declinedAt`), `proposals` e `cancellationRequests`. |
| `POST /api/public/appointments` | Atualizada (`src/lib/publicServerActions.ts`) | Pública; usa `SUPABASE_SERVICE_ROLE_KEY` e chama RPC `create_public_appointment_atomic` | Valida campos/horários/stepBlocks, força `status = 'pending_confirmation'` (exceto orçamentos `uncommitted_quote`) e bloqueia conflitos/concorrência (`409 Conflict`). |
| `GET /api/public/busy-slots` | Atualizada (`src/app/api/public/busy-slots/route.ts`) | Pública sem PII (`Cache-Control: no-store`); usa `SUPABASE_SERVICE_ROLE_KEY` | Retorna apenas blocos de horário ocupados (incluindo `pending_confirmation` e excluindo `cancelled`, `declined`, `pending_proposal`, `uncommitted_quote`). |
| `GET /api/cron/notifications` | Atualizada (`src/app/api/cron/notifications/route.ts`) | Server-side via `SUPABASE_SERVICE_ROLE_KEY` | Lembrete 24h agora é enviado **somente** para `status === 'confirmed'` (não envia mais para `pending_confirmation`). |

---

### 2.3 Verificações no Painel do Supabase (Auth / Perfis / Realtime)

1. **Perfis da equipe em `public.profiles` (`requireStaffAuth`)**:
   - Em `src/lib/supabase/staffAuth.ts`, toda chamada a `/api/dashboard/*` valida o JWT do Supabase Auth (`auth.getUser(token)`) e busca o usuário em `public.profiles` por `id` (ou fallback por `email`).
   - Garanta que a conta da Gleicy (e de qualquer outra profissional/admin que acesse `/dashboard`) possua uma linha em `public.profiles` com:
     - `is_active = true`
     - `role` igual a `'salon_owner'`, `'super_admin'` ou `'professional'`.
   - Contas com `role = 'client'` ou `is_active = false` receberão **`403 Forbidden`** nas rotas `/api/dashboard/*`.
2. **Realtime (Database -> Publications -> `supabase_realtime`)**:
   - Confirme que `public.appointments` e `public.cancellation_requests` estão habilitadas na publicação `supabase_realtime` com `REPLICA IDENTITY FULL`.
   - No portal `/meus-agendamentos`, mesmo com `anon` bloqueado por RLS no listener `postgres_changes`, o cliente possui fallback de polling silencioso a cada 20 segundos (enquanto a aba estiver visível) e atualização automática no evento `focus`.

---

### 2.4 Ordem Segura de Rollout & Smoke Test Pós-Deploy

Siga esta ordem para evitar janela de erro em produção:

1. **Banco de Dados (Supabase)**:
   - Conferir/aplicar os pré-requisitos (`20261202_phone_normalization_and_cleanup.sql` e `20261202_rls_hardening_client_portal.sql`, se ainda não estiverem aplicados).
   - Executar a **Parte 1** (`public.cancellation_requests`).
   - Executar a **Parte 2** (`scripts/migrations/20261223_appointment_confirmation_flow.sql`).
   - Executar o **SQL de Verificação Pós-Execução** (Seção 1.3) e conferir todos os retornos.
2. **Variáveis de Ambiente (Vercel)**:
   - Confirmar `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` e principalmente `SUPABASE_SERVICE_ROLE_KEY` em Production (e Preview, se aplicável).
   - Confirmar variáveis opcionais (`EVOLUTION_API_*`, `CLOUDFLARE_R2_*`, `NEXT_PUBLIC_SITE_URL`, `NEXT_PUBLIC_APP_URL`).
3. **Validação Local & Push / Deploy**:
   - Rodar `npm test` e `npm run build`.
   - Realizar commit e `git push` da branch `cancelamento_agendamento_cliente` e aguardar conclusão do deploy na Vercel.
4. **Smoke Test em Produção**:
   - **Vitrine da cliente (`/`)**: agendar um serviço sem triagem -> confirmar tela de *"Solicitação Recebida / Aguardando Confirmação da Gleicy"*; verificar imediatamente no `SlotPicker` / `/api/public/busy-slots` que o horário está bloqueado.
   - **Segurança `/api/dashboard/*`**: testar `GET /api/dashboard/appointments/confirmations` e `GET /api/dashboard/cancellations` sem header `Authorization` -> deve retornar `401`.
   - **Dashboard (`/dashboard`)**: logada como Gleicy, testar **Confirmar** (status vira `confirmed`, gera mensagem WhatsApp) e testar **Recusar** com motivo opcional em outro pedido (status vira `declined` e o horário volta a ficar disponível na vitrine).
   - **Portal da Cliente (`/meus-agendamentos`)**: buscar pelo telefone da cliente e verificar exibição de *"Aguardando confirmação"*, *"Confirmado"* e *"Recusado pela Gleicy"* (com motivo exibido quando preenchido), além do fluxo de solicitar cancelamento e aprovar/rejeitar na aba **Cancelamentos** do dashboard.

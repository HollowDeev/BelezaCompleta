-- ========================================================
-- SCHEMA SQL: Glaicy Agenda (SaaS Multi-Tenant de Alta Performance)
-- ========================================================

-- Extensões necessárias
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- 1. Organizações (Salões)
CREATE TABLE IF NOT EXISTS public.organizations (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    name VARCHAR(255) NOT NULL,
    slug VARCHAR(100) UNIQUE NOT NULL,
    tagline TEXT DEFAULT 'Exclusividade & Alta Performance em Cachos e Iluminados',
    phone VARCHAR(30),
    address TEXT,
    city VARCHAR(100),
    state VARCHAR(20),
    logo_url TEXT,
    theme JSONB DEFAULT '{"primaryColor": "#54352a", "accentColor": "#c59b27"}'::jsonb,
    settings JSONB DEFAULT '{
        "isSharedMode": true,
        "allowSelfRegistration": false,
        "requireTriageApprovalHours": 36,
        "pixDiscountPercent": 5,
        "maxParallelInPause": 1
    }'::jsonb,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- 2. Perfis de Usuário (Profissionais, Admin, Clientes)
CREATE TABLE IF NOT EXISTS public.profiles (
    id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
    org_id UUID REFERENCES public.organizations(id) ON DELETE SET NULL,
    role VARCHAR(30) NOT NULL DEFAULT 'professional', -- 'super_admin', 'salon_owner', 'professional', 'client'
    name VARCHAR(255) NOT NULL,
    email VARCHAR(255) UNIQUE NOT NULL,
    phone VARCHAR(30),
    specialty TEXT,
    bio TEXT,
    avatar_url TEXT,
    dashboard_mode VARCHAR(30) DEFAULT 'intermediary', -- 'minimalist', 'intermediary', 'advanced'
    commission_rate NUMERIC(5, 2) DEFAULT 0.00,
    is_active BOOLEAN DEFAULT TRUE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- 3. Serviços Oferecidos
CREATE TABLE IF NOT EXISTS public.services (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    org_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
    professional_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
    title VARCHAR(255) NOT NULL,
    slug VARCHAR(255) NOT NULL,
    category VARCHAR(50) DEFAULT 'mechas',
    description TEXT,
    price NUMERIC(10, 2) NOT NULL,
    promotional_price NUMERIC(10, 2),
    price_type VARCHAR(20) DEFAULT 'fixed', -- 'fixed' ou 'starting_at'
    max_price NUMERIC(10, 2),
    image_url TEXT,
    requires_triage BOOLEAN DEFAULT FALSE,
    triage_form_id UUID,
    is_active BOOLEAN DEFAULT TRUE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- 4. Etapas do Serviço (Multi-etapas: Ativa vs Pausa Química)
CREATE TABLE IF NOT EXISTS public.service_steps (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    service_id UUID NOT NULL REFERENCES public.services(id) ON DELETE CASCADE,
    step_order INT NOT NULL,
    title VARCHAR(255) NOT NULL,
    step_type VARCHAR(20) NOT NULL, -- 'active' ou 'pause'
    duration_min INT NOT NULL, -- minutos nominais
    max_pause_duration_min INT, -- limite máx de espera na química
    requires_exclusive_attention BOOLEAN DEFAULT TRUE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- 5. Questionários de Triagem (Anamnese)
CREATE TABLE IF NOT EXISTS public.triage_forms (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    org_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
    target_service_id UUID REFERENCES public.services(id) ON DELETE SET NULL,
    title VARCHAR(255) NOT NULL,
    description TEXT,
    estimated_minutes INT DEFAULT 3,
    is_template BOOLEAN DEFAULT FALSE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- 6. Perguntas da Triagem
CREATE TABLE IF NOT EXISTS public.triage_questions (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    form_id UUID NOT NULL REFERENCES public.triage_forms(id) ON DELETE CASCADE,
    question_order INT NOT NULL,
    title TEXT NOT NULL,
    subtitle TEXT,
    educational_tip TEXT, -- Explicação técnica/educativa
    question_type VARCHAR(50) NOT NULL, -- 'single_choice', 'multiple_choice', 'text', 'photo_upload', 'curl_pattern'
    options_json JSONB,
    allow_multiple BOOLEAN DEFAULT FALSE,
    required BOOLEAN DEFAULT TRUE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- 7. Respostas da Triagem enviadas pelas clientes
CREATE TABLE IF NOT EXISTS public.triage_submissions (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    org_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
    form_id UUID NOT NULL REFERENCES public.triage_forms(id) ON DELETE CASCADE,
    service_id UUID REFERENCES public.services(id) ON DELETE SET NULL,
    client_name VARCHAR(255) NOT NULL,
    client_phone VARCHAR(30) NOT NULL,
    client_email VARCHAR(255),
    preferred_date DATE,
    preferred_time_slot VARCHAR(30),
    answers JSONB NOT NULL,
    photos JSONB DEFAULT '{}'::jsonb,
    proposal_id UUID,
    status VARCHAR(30) DEFAULT 'pending_review', -- 'pending_review', 'proposal_sent', 'approved', 'rejected'
    submitted_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    reviewed_at TIMESTAMP WITH TIME ZONE
);

-- 8. Propostas Comerciais Personalizadas
CREATE TABLE IF NOT EXISTS public.proposals (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    org_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
    professional_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    triage_submission_id UUID REFERENCES public.triage_submissions(id) ON DELETE SET NULL,
    client_name VARCHAR(255) NOT NULL,
    client_phone VARCHAR(30) NOT NULL,
    client_email VARCHAR(255),
    title VARCHAR(255) NOT NULL,
    subtitle TEXT,
    project_overview TEXT,
    desired_results JSONB DEFAULT '[]'::jsonb,
    chosen_technique TEXT,
    maintenance_guidance TEXT,
    included_items JSONB DEFAULT '[]'::jsonb,
    differentials JSONB DEFAULT '[]'::jsonb,
    technical_commitment TEXT,
    items JSONB DEFAULT '[]'::jsonb,
    total_original NUMERIC(10, 2) NOT NULL,
    total_with_discount NUMERIC(10, 2) NOT NULL,
    pix_discount_percent INT DEFAULT 5,
    pix_total NUMERIC(10, 2) NOT NULL,
    status VARCHAR(30) DEFAULT 'sent', -- 'draft', 'sent', 'approved', 'rejected'
    expires_at TIMESTAMP WITH TIME ZONE,
    first_viewed_at TIMESTAMP WITH TIME ZONE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    approved_at TIMESTAMP WITH TIME ZONE
);

-- 9. Modelos & Templates de Propostas
CREATE TABLE IF NOT EXISTS public.proposal_templates (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    org_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
    title VARCHAR(255) NOT NULL,
    category VARCHAR(50) DEFAULT 'mechas',
    data JSONB NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- 10. Agendamentos
CREATE TABLE IF NOT EXISTS public.appointments (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    org_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
    professional_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    service_id UUID REFERENCES public.services(id) ON DELETE SET NULL, -- Permite NULL para agendamentos personalizados / montar atendimento
    service_title VARCHAR(255),
    procedures JSONB DEFAULT '[]'::jsonb,
    is_uncommitted_quote BOOLEAN DEFAULT FALSE,
    client_name VARCHAR(255) NOT NULL,
    client_phone VARCHAR(30) NOT NULL,
    client_email VARCHAR(255),
    date DATE NOT NULL,
    start_time VARCHAR(10) NOT NULL,
    end_time VARCHAR(10) NOT NULL,
    total_duration_min INT NOT NULL,
    status VARCHAR(30) DEFAULT 'confirmed', -- 'pending_triage', 'pending_confirmation', 'pending_proposal', 'proposal_sent', 'confirmed', 'in_service', 'completed', 'cancelled', 'declined', 'uncommitted_quote'
    price NUMERIC(10, 2) NOT NULL,
    payment_method VARCHAR(30),
    payment_status VARCHAR(30) DEFAULT 'pending',
    triage_submission_id UUID REFERENCES public.triage_submissions(id) ON DELETE SET NULL,
    proposal_id UUID REFERENCES public.proposals(id) ON DELETE SET NULL,
    step_blocks JSONB DEFAULT '[]'::jsonb,
    decline_reason TEXT,
    reviewed_by VARCHAR(255),
    reviewed_at TIMESTAMP WITH TIME ZONE,
    confirmed_at TIMESTAMP WITH TIME ZONE,
    declined_at TIMESTAMP WITH TIME ZONE,
    notes TEXT,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    CONSTRAINT appointments_status_check CHECK (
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
    )
);

CREATE INDEX IF NOT EXISTS idx_appointments_prof_date_status ON public.appointments(professional_id, date, status);

-- RLS (Row Level Security)
ALTER TABLE public.organizations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.services ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.service_steps ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.triage_forms ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.triage_questions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.triage_submissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.proposals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.proposal_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.appointments ENABLE ROW LEVEL SECURITY;

-- Políticas de RLS
-- Organizações
CREATE POLICY "Public Read Organizations" ON public.organizations FOR SELECT USING (true);
CREATE POLICY "Staff Manage Organizations" ON public.organizations FOR ALL TO authenticated USING (true) WITH CHECK (true);

-- Perfis
CREATE POLICY "Public Read Profiles" ON public.profiles FOR SELECT USING (is_active = true);
CREATE POLICY "Staff Manage Profiles" ON public.profiles FOR ALL TO authenticated USING (true) WITH CHECK (true);

-- Serviços & Etapas
CREATE POLICY "Public Read Services" ON public.services FOR SELECT USING (is_active = true);
CREATE POLICY "Staff Manage Services" ON public.services FOR ALL TO authenticated USING (true) WITH CHECK (true);
CREATE POLICY "Public Read Service Steps" ON public.service_steps FOR SELECT USING (true);
CREATE POLICY "Staff Manage Service Steps" ON public.service_steps FOR ALL TO authenticated USING (true) WITH CHECK (true);

-- Triagens
CREATE POLICY "Public Read Triage Forms" ON public.triage_forms FOR SELECT USING (true);
CREATE POLICY "Staff Manage Triage Forms" ON public.triage_forms FOR ALL TO authenticated USING (true) WITH CHECK (true);
CREATE POLICY "Public Read Triage Questions" ON public.triage_questions FOR SELECT USING (true);
CREATE POLICY "Staff Manage Triage Questions" ON public.triage_questions FOR ALL TO authenticated USING (true) WITH CHECK (true);

-- Submissões de Triagem
CREATE POLICY "Public Insert Submissions" ON public.triage_submissions FOR INSERT WITH CHECK (true);
CREATE POLICY "Public Read Submissions" ON public.triage_submissions FOR SELECT USING (true);
CREATE POLICY "Staff Manage Submissions" ON public.triage_submissions FOR ALL TO authenticated USING (true) WITH CHECK (true);

-- Propostas e Modelos
CREATE POLICY "Public Read Proposals" ON public.proposals FOR SELECT USING (true);
CREATE POLICY "Public Update Proposals" ON public.proposals FOR UPDATE USING (true) WITH CHECK (true);
CREATE POLICY "Staff Manage Proposals" ON public.proposals FOR ALL TO authenticated USING (true) WITH CHECK (true);
CREATE POLICY "Staff Manage Templates" ON public.proposal_templates FOR ALL TO authenticated USING (true) WITH CHECK (true);

-- Agendamentos
CREATE POLICY "Public Read Appointments" ON public.appointments FOR SELECT USING (true);
CREATE POLICY "Public Insert Appointments" ON public.appointments FOR INSERT WITH CHECK (true);
CREATE POLICY "Public Update Appointments" ON public.appointments FOR UPDATE USING (true) WITH CHECK (true);
CREATE POLICY "Staff Manage Appointments" ON public.appointments FOR ALL TO authenticated USING (true) WITH CHECK (true);

-- ========================================================
-- MÓDULO: GESTÃO DE DISPONIBILIDADE E PRÉ-RESERVAS
-- ========================================================

-- Dias específicos abertos pela profissional para agendamento
CREATE TABLE IF NOT EXISTS public.available_days (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    org_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
    professional_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    date DATE NOT NULL,
    start_time VARCHAR(10) NOT NULL DEFAULT '08:30',
    end_time VARCHAR(10) NOT NULL DEFAULT '19:00',
    break_start VARCHAR(10),
    break_end VARCHAR(10),
    is_open BOOLEAN NOT NULL DEFAULT true,
    max_clients INT DEFAULT 8,
    slot_interval_min INT DEFAULT 15,
    custom_notes TEXT,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    CONSTRAINT unique_professional_date UNIQUE (professional_id, date)
);

-- Solicitações de pré-reserva para datas fora da janela aberta
CREATE TABLE IF NOT EXISTS public.pre_reservations (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    org_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
    professional_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    service_id UUID REFERENCES public.services(id) ON DELETE SET NULL,
    client_name VARCHAR(255) NOT NULL,
    client_phone VARCHAR(30) NOT NULL,
    client_email VARCHAR(255),
    requested_date DATE NOT NULL,
    preferred_period VARCHAR(30) NOT NULL DEFAULT 'qualquer',
    preferred_time VARCHAR(10),
    triage_submission_id UUID REFERENCES public.triage_submissions(id) ON DELETE SET NULL,
    status VARCHAR(30) NOT NULL DEFAULT 'pending',
    converted_appointment_id UUID REFERENCES public.appointments(id) ON DELETE SET NULL,
    admin_notes TEXT,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- Templates de semana reutilizáveis
CREATE TABLE IF NOT EXISTS public.availability_templates (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    org_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
    professional_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    name VARCHAR(255) NOT NULL,
    days_config JSONB NOT NULL DEFAULT '[]',
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- Índices
CREATE INDEX IF NOT EXISTS idx_available_days_prof_date ON public.available_days(professional_id, date);
CREATE INDEX IF NOT EXISTS idx_available_days_org_date ON public.available_days(org_id, date);
CREATE INDEX IF NOT EXISTS idx_pre_reservations_status ON public.pre_reservations(status, requested_date);
CREATE INDEX IF NOT EXISTS idx_pre_reservations_org ON public.pre_reservations(org_id, status);

-- RLS
ALTER TABLE public.available_days ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pre_reservations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.availability_templates ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Public read open available days" ON public.available_days
    FOR SELECT USING (is_open = true);

CREATE POLICY "Staff manage available days" ON public.available_days
    FOR ALL TO authenticated USING (true) WITH CHECK (true);

CREATE POLICY "Public insert pre reservations" ON public.pre_reservations
    FOR INSERT WITH CHECK (true);

CREATE POLICY "Public read pre reservations" ON public.pre_reservations
    FOR SELECT USING (true);

CREATE POLICY "Staff manage pre reservations" ON public.pre_reservations
    FOR ALL TO authenticated USING (true) WITH CHECK (true);

CREATE POLICY "Staff manage availability templates" ON public.availability_templates
    FOR ALL TO authenticated USING (true) WITH CHECK (true);

-- ----------------------------------------------------
-- 10. PUBLICAÇÃO REALTIME (Supabase Realtime Sync)
-- ----------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    CREATE PUBLICATION supabase_realtime;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'triage_submissions') THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.triage_submissions;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'pre_reservations') THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.pre_reservations;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'proposals') THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.proposals;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'appointments') THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.appointments;
  END IF;
END $$;

ALTER TABLE public.triage_submissions REPLICA IDENTITY FULL;
ALTER TABLE public.pre_reservations REPLICA IDENTITY FULL;
ALTER TABLE public.proposals REPLICA IDENTITY FULL;
ALTER TABLE public.appointments REPLICA IDENTITY FULL;

-- ========================================================
-- MÓDULO: SOLICITAÇÕES DE CANCELAMENTO PELO PORTAL DA CLIENTE
-- ========================================================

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

CREATE INDEX IF NOT EXISTS idx_cancellation_requests_status ON public.cancellation_requests(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_cancellation_requests_appointment ON public.cancellation_requests(appointment_id);
CREATE INDEX IF NOT EXISTS idx_cancellation_requests_phone ON public.cancellation_requests(client_phone);

ALTER TABLE public.cancellation_requests ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Public read cancellation requests" ON public.cancellation_requests;
DROP POLICY IF EXISTS "Public insert cancellation requests" ON public.cancellation_requests;
DROP POLICY IF EXISTS "Staff manage cancellation requests" ON public.cancellation_requests;

CREATE POLICY "Staff manage cancellation requests" ON public.cancellation_requests
    FOR ALL TO authenticated USING (true) WITH CHECK (true);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'cancellation_requests') THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.cancellation_requests;
  END IF;
END $$;
ALTER TABLE public.cancellation_requests REPLICA IDENTITY FULL;

-- ========================================================
-- RPC ATÔMICA: CRIAÇÃO DE AGENDAMENTO PÚBLICO SEM CONFLITO
-- ========================================================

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

    PERFORM pg_advisory_xact_lock(hashtext(COALESCE(p_professional_id::text, '') || ':' || COALESCE(p_date::text, '')));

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




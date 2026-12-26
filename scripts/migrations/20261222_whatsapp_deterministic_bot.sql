-- ==============================================================================
-- Migration: 20261222_whatsapp_deterministic_bot.sql
-- Tabelas de persistência, idempotência e configuração para Bot WhatsApp
-- 100% determinístico (opções e palavras-chave, pronto para multi-tenant SaaS).
-- ==============================================================================

CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- 1. Instâncias Evolution API e configurações do bot por organização
CREATE TABLE IF NOT EXISTS public.whatsapp_instances (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  org_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  instance_name VARCHAR(120) UNIQUE NOT NULL,
  instance_token VARCHAR(255),
  connected_phone VARCHAR(30),
  connection_state VARCHAR(30) NOT NULL DEFAULT 'close',
  last_connected_at TIMESTAMPTZ,
  last_disconnected_at TIMESTAMPTZ,
  bot_enabled BOOLEAN NOT NULL DEFAULT true,
  bot_config JSONB NOT NULL DEFAULT '{
    "greetingText": "",
    "businessHoursText": "Terça a Sábado, das 09h às 18h (com horário marcado).",
    "mapsUrl": "",
    "paymentInfoText": "Aceitamos Pix (com desconto especial), cartão de crédito/débito e dinheiro.",
    "cancellationPolicyText": "",
    "handoffNotifyPhone": "",
    "humanTakeoverMinutes": 480,
    "reminder2hEnabled": false,
    "aiEnabled": false
  }'::jsonb,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_whatsapp_instances_org_id
  ON public.whatsapp_instances(org_id);

-- 2. Sessões persistentes do bot (FSM) e controle de Human Takeover
CREATE TABLE IF NOT EXISTS public.whatsapp_sessions (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  org_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  instance_name VARCHAR(120) NOT NULL,
  contact_phone VARCHAR(30) NOT NULL,
  remote_jid VARCHAR(120) NOT NULL,
  client_name VARCHAR(255),
  current_state VARCHAR(60) NOT NULL DEFAULT 'IDLE',
  context JSONB NOT NULL DEFAULT '{}'::jsonb,
  human_takeover_until TIMESTAMPTZ,
  human_takeover_reason VARCHAR(60),
  last_inbound_at TIMESTAMPTZ,
  last_outbound_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW(),
  CONSTRAINT uq_whatsapp_session_instance_phone UNIQUE (instance_name, contact_phone)
);

CREATE INDEX IF NOT EXISTS idx_whatsapp_sessions_org_state
  ON public.whatsapp_sessions(org_id, current_state);

-- 3. Log de auditoria e idempotência estrita de mensagens inbound/outbound
CREATE TABLE IF NOT EXISTS public.whatsapp_message_logs (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  org_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  instance_name VARCHAR(120) NOT NULL,
  session_id UUID REFERENCES public.whatsapp_sessions(id) ON DELETE SET NULL,
  external_message_id VARCHAR(180),
  direction VARCHAR(15) NOT NULL,
  contact_phone VARCHAR(30) NOT NULL,
  message_type VARCHAR(30) NOT NULL DEFAULT 'text',
  content_text TEXT,
  bot_state_before VARCHAR(60),
  bot_state_after VARCHAR(60),
  matched_intent VARCHAR(60),
  delivery_status VARCHAR(30) NOT NULL DEFAULT 'received',
  error_detail TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_whatsapp_msg_logs_instance_external_id
  ON public.whatsapp_message_logs(instance_name, external_message_id)
  WHERE external_message_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_whatsapp_msg_logs_org_created
  ON public.whatsapp_message_logs(org_id, created_at DESC);

-- 4. Controle atômico de disparos ativos e cron (idempotência)
CREATE TABLE IF NOT EXISTS public.whatsapp_notification_dispatches (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  org_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  appointment_id UUID REFERENCES public.appointments(id) ON DELETE CASCADE,
  proposal_id UUID REFERENCES public.proposals(id) ON DELETE CASCADE,
  dispatch_type VARCHAR(40) NOT NULL,
  dispatch_key VARCHAR(180) UNIQUE NOT NULL,
  recipient_phone VARCHAR(30) NOT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'pending',
  external_message_id VARCHAR(180),
  error_detail TEXT,
  sent_at TIMESTAMPTZ,
  confirmed_at TIMESTAMPTZ,
  confirmation_source VARCHAR(30),
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_whatsapp_dispatches_org_type
  ON public.whatsapp_notification_dispatches(org_id, dispatch_type, created_at DESC);

-- 5. Colunas de confirmação da cliente em appointments (sem sobrecarregar notes)
ALTER TABLE public.appointments
  ADD COLUMN IF NOT EXISTS client_confirmed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS client_confirmation_source VARCHAR(30);

-- 6. RLS para tabelas WhatsApp (escopo por org_id do perfil autenticado)
ALTER TABLE public.whatsapp_instances ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.whatsapp_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.whatsapp_message_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.whatsapp_notification_dispatches ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Staff manage own org whatsapp_instances" ON public.whatsapp_instances;
CREATE POLICY "Staff manage own org whatsapp_instances"
  ON public.whatsapp_instances
  FOR ALL TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.profiles p
      WHERE (p.id = auth.uid() OR p.email = auth.email())
        AND p.is_active = true
        AND (p.role = 'super_admin' OR p.org_id = whatsapp_instances.org_id)
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.profiles p
      WHERE (p.id = auth.uid() OR p.email = auth.email())
        AND p.is_active = true
        AND (p.role = 'super_admin' OR p.org_id = whatsapp_instances.org_id)
    )
  );

DROP POLICY IF EXISTS "Staff manage own org whatsapp_sessions" ON public.whatsapp_sessions;
CREATE POLICY "Staff manage own org whatsapp_sessions"
  ON public.whatsapp_sessions
  FOR ALL TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.profiles p
      WHERE (p.id = auth.uid() OR p.email = auth.email())
        AND p.is_active = true
        AND (p.role = 'super_admin' OR p.org_id = whatsapp_sessions.org_id)
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.profiles p
      WHERE (p.id = auth.uid() OR p.email = auth.email())
        AND p.is_active = true
        AND (p.role = 'super_admin' OR p.org_id = whatsapp_sessions.org_id)
    )
  );

DROP POLICY IF EXISTS "Staff read own org whatsapp_message_logs" ON public.whatsapp_message_logs;
CREATE POLICY "Staff read own org whatsapp_message_logs"
  ON public.whatsapp_message_logs
  FOR ALL TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.profiles p
      WHERE (p.id = auth.uid() OR p.email = auth.email())
        AND p.is_active = true
        AND (p.role = 'super_admin' OR p.org_id = whatsapp_message_logs.org_id)
    )
  );

DROP POLICY IF EXISTS "Staff read own org whatsapp_notification_dispatches" ON public.whatsapp_notification_dispatches;
CREATE POLICY "Staff read own org whatsapp_notification_dispatches"
  ON public.whatsapp_notification_dispatches
  FOR ALL TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.profiles p
      WHERE (p.id = auth.uid() OR p.email = auth.email())
        AND p.is_active = true
        AND (p.role = 'super_admin' OR p.org_id = whatsapp_notification_dispatches.org_id)
    )
  );

-- 7. Seed inicial seguro da instância padrão do Espaço Gleicy Ronha (caso a org exista)
INSERT INTO public.whatsapp_instances (org_id, instance_name, connection_state, bot_enabled)
SELECT id, 'gleicy-salon', 'close', true
FROM public.organizations
WHERE id = '11111111-1111-4111-8111-111111111111'
ON CONFLICT (instance_name) DO NOTHING;

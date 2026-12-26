-- ==============================================================================
-- Migration: 20261222_whatsapp_ai_cost_telemetry.sql
-- Adiciona rastro leve de telemetria em whatsapp_message_logs para calcular
-- com precisão o custo real estimado de uma futura camada de IA (LLM + Whisper).
-- ==============================================================================

ALTER TABLE public.whatsapp_message_logs
  ADD COLUMN IF NOT EXISTS char_count INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS estimated_tokens INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS media_duration_seconds INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS would_trigger_ai BOOLEAN NOT NULL DEFAULT false;

CREATE INDEX IF NOT EXISTS idx_whatsapp_msg_logs_ai_telemetry
  ON public.whatsapp_message_logs(org_id, direction, created_at DESC);

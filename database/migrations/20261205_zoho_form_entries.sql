-- Zoho Forms entries received by webhook (or uploaded from a Zoho Forms CSV export), per event.
-- JSON (not JSONB) keeps the form's field order for display.
CREATE TABLE IF NOT EXISTS form_entries (
  id BIGSERIAL PRIMARY KEY,
  event_id UUID NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  source VARCHAR(32) NOT NULL DEFAULT 'zoho_forms',
  -- Zoho entry ID when present, else "email:<email>", else a content hash. Used to skip duplicates.
  external_id VARCHAR(300) NOT NULL,
  data JSON NOT NULL,
  received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT form_entries_event_source_external_unique UNIQUE (event_id, source, external_id)
);

CREATE INDEX IF NOT EXISTS idx_form_entries_event_received
  ON form_entries (event_id, received_at);

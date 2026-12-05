-- ScanNode PostgreSQL schema. Run this against a new database.
-- pgcrypto supplies gen_random_uuid().
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS citext;

CREATE TYPE user_role AS ENUM ('super_admin', 'admin', 'volunteer', 'attendee');
CREATE TYPE scan_result AS ENUM ('valid', 'duplicate', 'invalid', 'wrong_event');

CREATE TABLE users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name VARCHAR(150) NOT NULL,
  email CITEXT NOT NULL UNIQUE,
  password_hash TEXT,
  role user_role NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT staff_users_need_password CHECK (
    role = 'attendee' OR password_hash IS NOT NULL
  )
);

CREATE TABLE events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name VARCHAR(255) NOT NULL,
  venue VARCHAR(255) NOT NULL,
  starts_at TIMESTAMPTZ NOT NULL,
  ends_at TIMESTAMPTZ NOT NULL,
  zoho_forms_report_url TEXT,
  zoho_creator_report_url TEXT,
  google_sheet_id VARCHAR(128),
  google_sheet_import_tab VARCHAR(128),
  google_sheet_sync_tab VARCHAR(128),
  google_sheet_last_synced_at TIMESTAMPTZ,
  created_by UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT events_end_after_start CHECK (ends_at > starts_at)
);

CREATE TABLE event_volunteers (
  event_id UUID NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  PRIMARY KEY (event_id, user_id)
);

CREATE TABLE attendees (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id UUID NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  name VARCHAR(150) NOT NULL,
  email CITEXT NOT NULL,
  virtual_id VARCHAR(32) NOT NULL UNIQUE,
  qr_token VARCHAR(64) NOT NULL UNIQUE,
  checked_in BOOLEAN NOT NULL DEFAULT FALSE,
  checked_in_at TIMESTAMPTZ,
  CONSTRAINT attendees_checked_in_at_matches_status CHECK (
    (checked_in = FALSE AND checked_in_at IS NULL)
    OR (checked_in = TRUE AND checked_in_at IS NOT NULL)
  ),
  CONSTRAINT attendees_event_email_unique UNIQUE (event_id, email)
);

CREATE TABLE scan_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id UUID NOT NULL REFERENCES events(id) ON DELETE RESTRICT,
  attendee_id UUID REFERENCES attendees(id) ON DELETE SET NULL,
  volunteer_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  result scan_result NOT NULL,
  scanned_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- One current code per email. Expired/used codes are overwritten on a new request.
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

CREATE TABLE otp_codes (
  email CITEXT PRIMARY KEY,
  code_hash TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  attempts SMALLINT NOT NULL DEFAULT 0 CHECK (attempts >= 0 AND attempts <= 5),
  used BOOLEAN NOT NULL DEFAULT FALSE
);

CREATE TABLE attendee_signup_codes (
  email CITEXT PRIMARY KEY,
  name VARCHAR(150) NOT NULL,
  password_hash TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  attempts SMALLINT NOT NULL DEFAULT 0 CHECK (attempts >= 0 AND attempts <= 5),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Common ownership, lookup, scan, and reporting paths.
CREATE INDEX idx_users_active_role ON users (role) WHERE is_active = TRUE;
CREATE INDEX idx_events_created_by ON events (created_by);
CREATE INDEX idx_events_starts_at ON events (starts_at);
CREATE INDEX idx_event_volunteers_user_id ON event_volunteers (user_id, event_id);
CREATE INDEX idx_attendees_event_checked_in ON attendees (event_id, checked_in);
CREATE INDEX idx_attendees_user_id ON attendees (user_id) WHERE user_id IS NOT NULL;
CREATE INDEX idx_attendees_email ON attendees (email);
CREATE INDEX idx_scan_logs_event_scanned_at ON scan_logs (event_id, scanned_at DESC);
CREATE INDEX idx_scan_logs_volunteer_scanned_at ON scan_logs (volunteer_id, scanned_at DESC);
CREATE INDEX idx_scan_logs_result ON scan_logs (result, scanned_at DESC);
CREATE INDEX idx_otp_codes_expires_at ON otp_codes (expires_at);
CREATE INDEX idx_attendee_signup_codes_expires_at ON attendee_signup_codes (expires_at);

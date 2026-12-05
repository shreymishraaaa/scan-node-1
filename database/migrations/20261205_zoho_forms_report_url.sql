ALTER TABLE events
  ADD COLUMN IF NOT EXISTS zoho_forms_report_url TEXT;

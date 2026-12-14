-- Google Calendar sync (ADR-0017).
--
-- calendar_synced_at holds the appointments.updated_at value that was last
-- pushed to Google, not the wall-clock time of the push. A row needs syncing
-- whenever the two differ, so an edit that lands while a push is in flight is
-- never mistaken for already-synced.
ALTER TABLE appointments
  ADD COLUMN IF NOT EXISTS calendar_synced_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_appointments_calendar_unsynced
  ON appointments (scheduled_at)
  WHERE calendar_synced_at IS DISTINCT FROM updated_at;

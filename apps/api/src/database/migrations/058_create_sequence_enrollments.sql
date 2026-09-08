-- Automated email sequences (see docs/adr/ADR-0015-crm-contacts.md).
--
-- Step definitions live in code (apps/api/src/sequences/), not here. These
-- tables track only *where each contact is* in a sequence, so adding or
-- reordering a step is a code change rather than a migration — unlike the
-- per-event followup_1w_sent_at / followup_1m_sent_at columns on appointments,
-- which this supersedes for marketing sends.

CREATE TABLE sequence_enrollments (
  id            UUID         PRIMARY KEY DEFAULT gen_random_uuid(),
  contact_id    UUID         NOT NULL REFERENCES contacts (id) ON DELETE CASCADE,
  sequence_key  VARCHAR(50)  NOT NULL,

  -- Index into the step array; the next send is steps[current_step].
  current_step  INTEGER      NOT NULL DEFAULT 0,
  next_send_at  TIMESTAMPTZ,

  status        VARCHAR(20)  NOT NULL DEFAULT 'active',
  exit_reason   VARCHAR(50),

  created_at    TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  updated_at    TIMESTAMPTZ  NOT NULL DEFAULT NOW(),

  -- A contact is never in the same sequence twice.
  CONSTRAINT sequence_enrollments_unique UNIQUE (contact_id, sequence_key),

  CONSTRAINT sequence_enrollments_status_valid CHECK (
    status IN ('active', 'completed', 'exited', 'paused')
  ),

  -- An active enrollment must know when it fires next; a finished one must not.
  CONSTRAINT sequence_enrollments_next_send_at_valid CHECK (
    (status = 'active' AND next_send_at IS NOT NULL)
    OR (status <> 'active' AND next_send_at IS NULL)
  )
);

-- The worker claims due rows with FOR UPDATE SKIP LOCKED against this index.
CREATE INDEX idx_sequence_enrollments_due ON sequence_enrollments (next_send_at)
  WHERE status = 'active';

CREATE INDEX idx_sequence_enrollments_contact ON sequence_enrollments (contact_id);

-- One row per step actually sent. The composite primary key is what makes the
-- worker idempotent: a crash between sending and advancing cannot re-send,
-- because the insert conflicts. Written in the same transaction as the step
-- advance, before the SMTP call is attempted.
CREATE TABLE sequence_sends (
  enrollment_id UUID         NOT NULL REFERENCES sequence_enrollments (id) ON DELETE CASCADE,
  step_key      VARCHAR(50)  NOT NULL,
  sent_at       TIMESTAMPTZ  NOT NULL DEFAULT NOW(),

  PRIMARY KEY (enrollment_id, step_key)
);

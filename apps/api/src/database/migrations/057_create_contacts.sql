-- CRM contacts: marketing-list members captured before (or instead of) booking.
--
-- Deliberately separate from `users` (see docs/adr/ADR-0015-crm-contacts.md):
-- users.password_hash is NOT NULL, so a lead who has only given us an email
-- cannot live there. When a contact later registers, user_id links the two
-- rather than merging them.
--
-- Email is stored lowercased by the repository — there is no citext extension
-- in this database, so normalization happens in application code the same way
-- userRepository.findByEmail does it.

CREATE TABLE contacts (
  id                UUID         PRIMARY KEY DEFAULT gen_random_uuid(),
  email             VARCHAR(255) NOT NULL UNIQUE,
  first_name        VARCHAR(100) NOT NULL DEFAULT '',
  user_id           UUID         REFERENCES users (id) ON DELETE SET NULL,

  -- Where the address came from. source_detail carries the specific context:
  -- the essay slug for essay_pdf, the town for out_of_area, and so on.
  source            VARCHAR(50)  NOT NULL,
  source_detail     VARCHAR(200) NOT NULL DEFAULT '',

  -- Mirrors the UTM columns on appointments (migration 050) so a contact who
  -- eventually books can be attributed the same way.
  utm_source        VARCHAR(100),
  utm_medium        VARCHAR(100),
  utm_campaign      VARCHAR(100),

  -- CAN-SPAM evidence of opt-in, retained even after unsubscribe.
  --
  -- Nullable on purpose. An address captured mid-booking is a contact we may
  -- legitimately hold, but typing an email into a booking form is not consent
  -- to be marketed to — that requires the explicit checkbox. A contact with a
  -- NULL consented_at is visible to the owner and is never enrolled or mailed.
  consented_at      TIMESTAMPTZ,
  consent_ip        INET,

  -- Unauthenticated one-click unsubscribe: the token is the only credential,
  -- so it is generated with crypto.randomBytes and never derived from the id.
  unsubscribe_token VARCHAR(64)  NOT NULL UNIQUE,
  unsubscribed_at   TIMESTAMPTZ,
  bounced_at        TIMESTAMPTZ,

  created_at        TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  updated_at        TIMESTAMPTZ  NOT NULL DEFAULT NOW(),

  CONSTRAINT contacts_source_valid CHECK (
    source IN ('essay_pdf', 'abandoned_booking', 'footer', 'out_of_area')
  )
);

-- The owner dashboard lists newest first and filters by source.
CREATE INDEX idx_contacts_created_at ON contacts (created_at DESC);
CREATE INDEX idx_contacts_source ON contacts (source);
CREATE INDEX idx_contacts_user_id ON contacts (user_id) WHERE user_id IS NOT NULL;

-- Only mailable contacts are ever enrolled or sent to: opted in, still
-- subscribed, and not bounced.
CREATE INDEX idx_contacts_mailable ON contacts (created_at DESC)
  WHERE consented_at IS NOT NULL AND unsubscribed_at IS NULL AND bounced_at IS NULL;

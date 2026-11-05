-- Membership billing state that Stripe can now report back to us, and saved
-- payment methods that are not cards.
--
-- Numbered 059 rather than 057: feat/crm-contacts-and-sequences already uses
-- 057–058 and has been applied to the dev database.

-- A renewal payment failed and Stripe is retrying it. The member keeps their
-- remaining credits but cannot spend them until the invoice is paid.
-- (ADD VALUE is allowed inside a transaction on PG 12+ as long as the new
-- value is not used in the same transaction, which it is not here.)
ALTER TYPE membership_status ADD VALUE IF NOT EXISTS 'past_due';

-- Cancellation takes effect at the end of the paid period. Until then the
-- membership stays 'active' with cancel_at_period_end = TRUE, and the
-- customer.subscription.deleted webhook moves it to 'cancelled'.
ALTER TABLE memberships
  ADD COLUMN IF NOT EXISTS cancel_at_period_end BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS current_period_end   DATE;

-- The Payment Element can save Link as well as cards. A Link payment method
-- has no brand, last4, or expiry, so those columns become optional and a
-- type column records what the method is.
ALTER TABLE payment_methods
  ADD COLUMN IF NOT EXISTS type VARCHAR(50) NOT NULL DEFAULT 'card',
  ALTER COLUMN brand        DROP NOT NULL,
  ALTER COLUMN last4        DROP NOT NULL,
  ALTER COLUMN expiry_month DROP NOT NULL,
  ALTER COLUMN expiry_year  DROP NOT NULL;

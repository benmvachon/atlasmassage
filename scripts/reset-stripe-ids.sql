-- One-off: forget every Stripe object ID after switching to a different Stripe
-- account. IDs from the old account (customers, payment methods, subscriptions,
-- products, prices) don't exist in the new one, and any API call that uses
-- them fails. Run it once per database after changing STRIPE_SECRET_KEY.
--
--   psql -h localhost -U <db user> -d atlasmassage -f scripts/reset-stripe-ids.sql
--
-- Afterwards the app recreates what it needs on demand: a customer on a
-- client's next booking, a membership price on the first subscription.
-- Payment and gift card history is left alone; it is record-keeping only.
--
-- DESTRUCTIVE: deletes saved payment methods and cancels Stripe-billed
-- memberships. Only appropriate when nothing in the old account is real.

BEGIN;

-- Saved cards point at payment methods in the old account.
DELETE FROM payment_methods;

UPDATE users        SET stripe_customer_id = NULL WHERE stripe_customer_id IS NOT NULL;
UPDATE appointments SET stripe_customer_id = NULL, stripe_payment_method_id = NULL
  WHERE stripe_customer_id IS NOT NULL OR stripe_payment_method_id IS NOT NULL;

UPDATE membership_plans SET stripe_price_id = NULL, stripe_product_id = NULL
  WHERE stripe_price_id IS NOT NULL OR stripe_product_id IS NOT NULL;
UPDATE services         SET stripe_price_id = NULL, stripe_product_id = NULL
  WHERE stripe_price_id IS NOT NULL OR stripe_product_id IS NOT NULL;

-- Their subscriptions will never renew in the new account.
UPDATE memberships
   SET status = 'cancelled', end_date = CURRENT_DATE, cancel_at_period_end = FALSE, updated_at = NOW()
 WHERE stripe_subscription_id IS NOT NULL AND status <> 'cancelled';

COMMIT;

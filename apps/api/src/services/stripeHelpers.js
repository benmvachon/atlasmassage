// Small pure helpers shared by every module that talks to Stripe.

// Every Stripe client in the API pins this version so response shapes don't
// shift under us. Webhook payloads do NOT follow it: they use the version set
// on the webhook endpoint, and the Dashboard only offers the account's
// default (latest) version there. So any webhook field whose shape differs
// between this version and the endpoint's must be read through a tolerant
// helper like the ones below.
export const STRIPE_API_VERSION = '2024-06-20';

// What the Payment Element may offer when saving a payment method for later
// off-session charges. Apple Pay and Google Pay arrive as 'card'. Kept to
// methods that never redirect away from the page: the booking and membership
// flows run inside a modal and cannot resume after a redirect.
export const SAVED_PAYMENT_METHOD_TYPES = ['card', 'link'];

function idOf(ref) {
  if (!ref) return null;
  return typeof ref === 'string' ? ref : ref.id ?? null;
}

// The subscription an invoice belongs to. API versions from 2025-03-31 moved
// it from invoice.subscription to invoice.parent.subscription_details.
export function subscriptionIdFromInvoice(invoice) {
  return idOf(invoice?.subscription) ?? idOf(invoice?.parent?.subscription_details?.subscription);
}

// End of the subscription's current billing period as YYYY-MM-DD (UTC).
// Newer API versions moved current_period_end onto the subscription items.
export function periodEndDate(subscription) {
  const ts = subscription?.current_period_end ?? subscription?.items?.data?.[0]?.current_period_end;
  if (!ts) return null;
  return new Date(ts * 1000).toISOString().split('T')[0];
}

// The display fields we store for a saved Stripe PaymentMethod.
export function describePaymentMethod(pm) {
  if (pm.card) {
    return {
      type: 'card',
      brand: pm.card.brand,
      last4: pm.card.last4,
      expiryMonth: pm.card.exp_month,
      expiryYear: pm.card.exp_year,
    };
  }
  return { type: pm.type, brand: null, last4: null, expiryMonth: null, expiryYear: null };
}

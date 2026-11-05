import { loadStripe } from '@stripe/stripe-js';

let stripePromise = null;

export const stripePublishableKey = import.meta.env.VITE_STRIPE_PUBLISHABLE_KEY;

export function getStripePromise() {
  if (!stripePublishableKey) return null;
  if (!stripePromise) stripePromise = loadStripe(stripePublishableKey);
  return stripePromise;
}

// Options for an <Elements> provider whose <PaymentElement> saves a payment
// method for later off-session charges. "Deferred" mode: the SetupIntent is
// created only when the form is submitted.
//
// paymentMethodTypes must match SAVED_PAYMENT_METHOD_TYPES in the API's
// services/stripeHelpers.js. Apple Pay and Google Pay are included via
// 'card'. Methods that redirect away are deliberately left out: these flows
// run inside modals that can't resume after a redirect.
export const SETUP_ELEMENTS_OPTIONS = {
  mode: 'setup',
  currency: 'usd',
  paymentMethodTypes: ['card', 'link'],
  appearance: {
    theme: 'stripe',
    variables: {
      fontFamily: 'system-ui, -apple-system, sans-serif',
      colorText: '#1a1a2e',
      colorDanger: '#dc2626',
    },
  },
};

// Validates the Payment Element, confirms the SetupIntent returned by
// getClientSecret, and resolves to the new Stripe PaymentMethod ID.
//
// elements.submit() runs first, before any network request. Wallets such as
// Apple Pay must open their sheet straight from the click, and Stripe rejects
// the call if the page awaited something else in between.
export async function confirmNewPaymentMethod(stripe, elements, getClientSecret) {
  const { error: submitError } = await elements.submit();
  if (submitError) throw new Error(submitError.message);

  const clientSecret = await getClientSecret();
  const { setupIntent, error } = await stripe.confirmSetup({
    elements,
    clientSecret,
    redirect: 'if_required',
    confirmParams: { return_url: window.location.href },
  });
  if (error) throw new Error(error.message);
  return setupIntent.payment_method;
}

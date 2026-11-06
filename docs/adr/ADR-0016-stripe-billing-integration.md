# ADR-0016: Stripe billing integration rules

**Status:** Accepted
**Date:** 2026-11-05
**Supersedes:** none

> Numbered 0016 because ADR-0015 is taken by the unmerged
> `feat/crm-contacts-and-sequences` branch.

## Context

Before launch, the business moved from a personal Stripe sandbox to a new
Stripe account (Atlas Bodywork, LLC). Reviewing the integration against
Stripe's recommended practices turned up several defects that would have
reached real customers:

1. **Credits stopped renewing on new accounts.** The API pins Stripe API
   version `2024-06-20`, but webhook payloads use the version set on the
   *webhook endpoint*, which defaults to the latest. In versions from
   2025-03-31, `invoice.subscription` moved to
   `invoice.parent.subscription_details.subscription`. The renewal handler
   read only the old field, so it silently did nothing.
2. **Memberships were granted without payment.** Subscriptions were created
   with Stripe's default `payment_behavior` (`allow_incomplete`), and the
   membership was saved as active with full credits regardless of the
   result. A declined card, or one needing 3-D Secure, still produced
   credits. A request with no payment method skipped Stripe entirely.
3. **Failed renewals were invisible.** There were no handlers for
   `invoice.payment_failed` or `customer.subscription.updated`.
4. **Declined no-show charges returned a 500.** Off-session `StripeCardError`s
   were uncaught. A successful no-show charge also flipped the appointment
   from `no_show` back to `confirmed` through the `payment_intent.succeeded`
   handler.
5. **Cancelling ended a paid month early.** `subscriptions.cancel` ended
   access immediately, contradicting the confirmation copy ("You will
   retain access until the end of the current billing period").
6. **Legacy card collection.** `CardElement` with `payment_method_types:
   ['card']` offers no wallets or Link.

## Decision

- **API version.** Keep `2024-06-20` for API calls, now a single constant
  (`STRIPE_API_VERSION` in `services/stripeHelpers.js`). The webhook
  endpoint cannot match it: the Stripe Dashboard only offers the account's
  default (latest) version when creating one. Webhook objects are therefore
  read through helpers that accept both the old and new shapes
  (`subscriptionIdFromInvoice`, `periodEndDate`). Every other webhook field
  the code reads (`id`, `metadata`, `status`, `billing_reason`,
  `cancel_at_period_end`, `payment_status`) has the same shape in both
  versions.
- **No credits without a paid invoice.** Create subscriptions with
  `payment_behavior: 'error_if_incomplete'`. If the first payment fails or
  needs authentication, Stripe throws, no subscription exists, and the API
  returns 402. When Stripe is configured, a payment method is required.
  Cards are saved through a SetupIntent (`usage: 'off_session'`) first, so
  the bank can authenticate up front and the first charge rarely needs
  further action.
- **Past-due state.** A new `past_due` membership status. Credits are frozen
  but not removed (`findActiveMembershipByClient` stays `active`-only, and
  it gates credit use). A later successful invoice restores `active` and
  grants the month's credits. The client cannot open a second membership
  while one is past due.
- **First invoice.** `invoice.payment_succeeded` with `billing_reason:
  'subscription_create'` is ignored, because signup already granted the
  credits.
- **Cancel at period end.** Client cancellation sets `cancel_at_period_end`.
  The membership stays `active` (with `cancel_at_period_end` and `end_date`
  set) until `customer.subscription.deleted` marks it `cancelled`. A
  *past-due* membership is cancelled immediately, since that month was
  never paid for.
- **Payment Element in deferred-intent mode**, with `paymentMethodTypes:
  ['card', 'link']` on the client and the same list on every SetupIntent.
  Apple Pay and Google Pay come through `card`. Methods that redirect
  away (Cash App Pay, Amazon Pay, …) are deliberately excluded: booking
  and membership checkout run inside modals that create server-side state
  before confirming and cannot resume after a redirect. This is narrower
  than Stripe's "dynamic payment methods" default, chosen on purpose.
- **Saved non-card methods.** `payment_methods` gains `type`; card columns
  become nullable.
- **Plan prices are created on demand.** Seeds no longer carry
  account-specific price IDs. `ensurePlanPrice` creates the Stripe product
  and price the first time someone subscribes to a plan that has none.
- **Account switches.** `scripts/reset-stripe-ids.sql` clears every stored
  Stripe ID. Only use it when nothing in the old account is real.

## Consequences

### Positive

- Credits are granted only against paid invoices, and renewal works with a
  webhook endpoint on the account's default API version.
- Owners get an actionable message when a no-show charge is declined.
- Clients get wallets and Link without the integration owning more UI.
- Switching Stripe accounts needs no code changes.

### Negative / Trade-offs

- Payment methods are not fully dynamic. Adding a redirect-based method
  needs a return-URL resume flow first.
- A client whose card needs authentication on the *first* membership charge
  is refused (402) rather than prompted. This is rare after a SetupIntent,
  but it is a lost signup when it happens.
- Pausing a membership (`POST /memberships/:id/pause`) is still local-only
  and does not pause Stripe billing.
- Upgrading `STRIPE_API_VERSION` remains a deliberate project. Check every
  Stripe response field the code reads against the changelog first.
- The webhook endpoint and the API client run on different versions. Any new
  webhook field the code starts reading must be checked against both
  versions, and read through a tolerant helper if its shape differs.
- Webhook endpoints are tied to the account's default version at creation
  time. If the account's default is later upgraded, existing endpoints keep
  their version; new endpoints get the new one.

## Alternatives Considered

| Alternative | Why Rejected |
|-------------|-------------|
| `payment_behavior: 'default_incomplete'` + confirm the first invoice's PaymentIntent in the browser | Handles 3-D Secure on the first charge, but adds an incomplete-membership state, client-side confirmation, and cleanup of abandoned subscriptions. Not worth it for a rare case after a SetupIntent. |
| Upgrade to the latest API version now | A larger audit of every response shape the code reads. The pinned version plus tolerant readers fixes the real defect today. |
| Stripe Customer Portal for membership management | Credits, past-due rules and the booking integration live in our database. The portal would let members change plans without our credit logic running. |
| Full dynamic payment methods (`automatic_payment_methods`) | Would surface redirect-based methods that the modal flows can't complete. |

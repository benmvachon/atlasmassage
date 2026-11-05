import { jest } from '@jest/globals';

// Stripe-billed paths: memberships with a real subscription, the webhook
// events that keep them in sync, and off-session no-show charges.
// memberships.test.js covers the same routes with Stripe unconfigured.

process.env.STRIPE_SECRET_KEY = 'sk_test_fake_for_tests';
process.env.STRIPE_WEBHOOK_SECRET = 'whsec_test_fake_for_tests';

await jest.unstable_mockModule('../database/pool.js', () => ({
  getPool: jest.fn(() => ({})),
  closePool: jest.fn(),
}));

for (const [file, name] of [
  ['membershipRepository', 'MembershipRepository'],
  ['userRepository', 'UserRepository'],
  ['paymentRepository', 'PaymentRepository'],
  ['appointmentRepository', 'AppointmentRepository'],
]) {
  await jest.unstable_mockModule(`../repositories/${file}.js`, () => ({ [name]: jest.fn() }));
}

const mockStripe = {
  products: { create: jest.fn(), update: jest.fn() },
  prices: { create: jest.fn(), retrieve: jest.fn(), update: jest.fn() },
  customers: { create: jest.fn(), update: jest.fn() },
  paymentMethods: { attach: jest.fn(), retrieve: jest.fn() },
  subscriptions: { create: jest.fn(), update: jest.fn(), cancel: jest.fn() },
  setupIntents: { create: jest.fn() },
  paymentIntents: { create: jest.fn() },
  webhooks: { constructEvent: jest.fn() },
};

await jest.unstable_mockModule('stripe', () => ({
  default: jest.fn(() => mockStripe),
}));

const { default: request } = await import('supertest');
const { default: app } = await import('../app.js');
const { issueAccessToken } = await import('../services/tokenService.js');
const { PaymentService } = await import('../services/paymentService.js');
const { MembershipRepository } = await import('../repositories/membershipRepository.js');
const { UserRepository } = await import('../repositories/userRepository.js');
const { PaymentRepository } = await import('../repositories/paymentRepository.js');
const { AppointmentRepository } = await import('../repositories/appointmentRepository.js');
const { subscriptionIdFromInvoice, periodEndDate, describePaymentMethod } =
  await import('../services/stripeHelpers.js');

const CLIENT_ID = 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11';
const PLAN_ID   = 'c0eebc99-9c0b-4ef8-bb6d-6bb9bd380a33';
const MEM_ID    = 'd0eebc99-9c0b-4ef8-bb6d-6bb9bd380a44';
const APPT_ID   = 'e0eebc99-9c0b-4ef8-bb6d-6bb9bd380a55';

const clientBearer = () => `Bearer ${issueAccessToken({ id: CLIENT_ID, roles: ['client'] })}`;

// 2026-12-01T00:00:00Z
const PERIOD_END_TS = 1796083200;
const PERIOD_END_DATE = '2026-12-01';

const PLAN = {
  id: PLAN_ID,
  name: 'Wellness',
  description: 'Two massages per month.',
  price_monthly_cents: 20000,
  credits_per_month: 2,
  stripe_price_id: 'price_existing',
  stripe_product_id: 'prod_existing',
  is_active: true,
};

const MEMBERSHIP = {
  id: MEM_ID,
  client_id: CLIENT_ID,
  plan_id: PLAN_ID,
  status: 'active',
  credits_remaining: 1,
  credits_per_month: 2,
  cancel_at_period_end: false,
  stripe_subscription_id: 'sub_123',
};

let membershipRepo, userRepo, paymentRepo, appointmentRepo;

beforeEach(() => {
  jest.clearAllMocks();

  membershipRepo = {
    findPlanById: jest.fn().mockResolvedValue(PLAN),
    updatePlan: jest.fn().mockResolvedValue(PLAN),
    findCurrentMembershipByClient: jest.fn().mockResolvedValue(null),
    findMembershipById: jest.fn().mockResolvedValue(MEMBERSHIP),
    findMembershipByStripeSubscriptionId: jest.fn().mockResolvedValue(MEMBERSHIP),
    createMembership: jest.fn().mockImplementation(async m => ({ id: MEM_ID, ...m })),
    updateMembership: jest.fn().mockImplementation(async (id, u) => ({ ...MEMBERSHIP, ...u })),
    addCreditTransaction: jest.fn().mockResolvedValue({}),
  };
  userRepo = {
    findById: jest.fn().mockResolvedValue({
      id: CLIENT_ID, email: 'c@example.com', first_name: 'Jamie', last_name: 'Torres', stripe_customer_id: 'cus_123',
    }),
    updateStripeCustomerId: jest.fn(),
  };
  paymentRepo = {
    findPaymentsByAppointmentId: jest.fn().mockResolvedValue([]),
    findPaymentByStripeIntentId: jest.fn().mockResolvedValue(null),
    createPayment: jest.fn().mockImplementation(async p => ({ id: 'pay-1', ...p })),
    updatePaymentStatus: jest.fn(),
    findPaymentMethodsByClient: jest.fn().mockResolvedValue([]),
    createPaymentMethod: jest.fn().mockImplementation(async p => p),
  };
  appointmentRepo = {
    findById: jest.fn().mockResolvedValue({
      id: APPT_ID, status: 'no_show', client_id: CLIENT_ID, stripe_payment_method_id: 'pm_123',
    }),
    updateStatus: jest.fn(),
  };

  MembershipRepository.mockImplementation(() => membershipRepo);
  UserRepository.mockImplementation(() => userRepo);
  PaymentRepository.mockImplementation(() => paymentRepo);
  AppointmentRepository.mockImplementation(() => appointmentRepo);

  mockStripe.products.create.mockResolvedValue({ id: 'prod_new' });
  mockStripe.prices.create.mockResolvedValue({ id: 'price_new' });
  mockStripe.subscriptions.create.mockResolvedValue({ id: 'sub_new', status: 'active', current_period_end: PERIOD_END_TS });
  mockStripe.subscriptions.update.mockResolvedValue({ id: 'sub_123', cancel_at_period_end: true, current_period_end: PERIOD_END_TS });
  mockStripe.subscriptions.cancel.mockResolvedValue({ id: 'sub_123', status: 'canceled' });
  mockStripe.paymentIntents.create.mockResolvedValue({ id: 'pi_123', status: 'succeeded' });
});

function cardError(code, message, intentId = 'pi_failed') {
  return Object.assign(new Error(message), {
    type: 'StripeCardError', code, raw: { payment_intent: { id: intentId } },
  });
}

function postWebhook(event) {
  mockStripe.webhooks.constructEvent.mockReturnValueOnce(event);
  return request(app)
    .post('/api/v1/payments/webhook')
    .set('stripe-signature', 'sig')
    .set('Content-Type', 'application/json')
    .send(Buffer.from('{}'));
}

// ── Helpers ───────────────────────────────────────────────────────────────────

describe('stripeHelpers', () => {
  it('reads the subscription from old and new invoice shapes', () => {
    expect(subscriptionIdFromInvoice({ subscription: 'sub_old' })).toBe('sub_old');
    expect(subscriptionIdFromInvoice({
      subscription: null,
      parent: { subscription_details: { subscription: 'sub_new' } },
    })).toBe('sub_new');
    expect(subscriptionIdFromInvoice({ subscription: { id: 'sub_expanded' } })).toBe('sub_expanded');
    expect(subscriptionIdFromInvoice({ parent: null })).toBeNull();
  });

  it('reads the period end from the subscription or its first item', () => {
    expect(periodEndDate({ current_period_end: PERIOD_END_TS })).toBe(PERIOD_END_DATE);
    expect(periodEndDate({ items: { data: [{ current_period_end: PERIOD_END_TS }] } })).toBe(PERIOD_END_DATE);
    expect(periodEndDate({})).toBeNull();
  });

  it('describes cards and non-card payment methods', () => {
    expect(describePaymentMethod({ type: 'card', card: { brand: 'visa', last4: '4242', exp_month: 1, exp_year: 2030 } }))
      .toEqual({ type: 'card', brand: 'visa', last4: '4242', expiryMonth: 1, expiryYear: 2030 });
    expect(describePaymentMethod({ type: 'link', link: { email: 'x@example.com' } }))
      .toEqual({ type: 'link', brand: null, last4: null, expiryMonth: null, expiryYear: null });
  });
});

// ── Subscribing ───────────────────────────────────────────────────────────────

describe('POST /api/v1/memberships (Stripe configured)', () => {
  const subscribe = body => request(app)
    .post('/api/v1/memberships')
    .set('Authorization', clientBearer())
    .send({ planId: PLAN_ID, ...body });

  it('creates the subscription with error_if_incomplete and grants credits', async () => {
    const res = await subscribe({ stripePaymentMethodId: 'pm_123' });

    expect(res.status).toBe(201);
    expect(mockStripe.subscriptions.create).toHaveBeenCalledWith(expect.objectContaining({
      items: [{ price: 'price_existing' }],
      payment_behavior: 'error_if_incomplete',
    }));
    expect(membershipRepo.createMembership).toHaveBeenCalledWith(expect.objectContaining({
      stripeSubscriptionId: 'sub_new',
      creditsRemaining: 2,
      currentPeriodEnd: PERIOD_END_DATE,
    }));
  });

  it('refuses to grant a membership without a payment method', async () => {
    const res = await subscribe({});

    expect(res.status).toBe(422);
    expect(membershipRepo.createMembership).not.toHaveBeenCalled();
  });

  it('returns 402 and creates nothing when the first payment fails', async () => {
    mockStripe.subscriptions.create.mockRejectedValueOnce(cardError('card_declined', 'Your card was declined.'));

    const res = await subscribe({ stripePaymentMethodId: 'pm_123' });

    expect(res.status).toBe(402);
    expect(res.body.error.message).toMatch(/declined/);
    expect(membershipRepo.createMembership).not.toHaveBeenCalled();
  });

  it('creates the Stripe product and price when the plan has none', async () => {
    membershipRepo.findPlanById.mockResolvedValue({ ...PLAN, stripe_price_id: null, stripe_product_id: null });

    const res = await subscribe({ stripePaymentMethodId: 'pm_123' });

    expect(res.status).toBe(201);
    expect(mockStripe.prices.create).toHaveBeenCalledWith(expect.objectContaining({
      product: 'prod_new', unit_amount: 20000, recurring: { interval: 'month' },
    }));
    expect(membershipRepo.updatePlan).toHaveBeenCalledWith(PLAN_ID, { stripePriceId: 'price_new', stripeProductId: 'prod_new' });
    expect(mockStripe.subscriptions.create).toHaveBeenCalledWith(expect.objectContaining({
      items: [{ price: 'price_new' }],
    }));
  });

  it('blocks a second membership while one is past due', async () => {
    membershipRepo.findCurrentMembershipByClient.mockResolvedValue({ ...MEMBERSHIP, status: 'past_due' });

    const res = await subscribe({ stripePaymentMethodId: 'pm_123' });

    expect(res.status).toBe(409);
    expect(mockStripe.subscriptions.create).not.toHaveBeenCalled();
  });
});

// ── Cancelling ────────────────────────────────────────────────────────────────

describe('POST /api/v1/memberships/:id/cancel (Stripe configured)', () => {
  const cancel = () => request(app)
    .post(`/api/v1/memberships/${MEM_ID}/cancel`)
    .set('Authorization', clientBearer());

  it('cancels at period end and keeps the membership active', async () => {
    const res = await cancel();

    expect(res.status).toBe(200);
    expect(mockStripe.subscriptions.update).toHaveBeenCalledWith('sub_123', { cancel_at_period_end: true });
    expect(mockStripe.subscriptions.cancel).not.toHaveBeenCalled();
    expect(membershipRepo.updateMembership).toHaveBeenCalledWith(MEM_ID, {
      cancelAtPeriodEnd: true,
      currentPeriodEnd: PERIOD_END_DATE,
      endDate: PERIOD_END_DATE,
    });
  });

  it('rejects a second cancel request', async () => {
    membershipRepo.findMembershipById.mockResolvedValue({ ...MEMBERSHIP, cancel_at_period_end: true });

    const res = await cancel();

    expect(res.status).toBe(400);
    expect(mockStripe.subscriptions.update).not.toHaveBeenCalled();
  });

  it('ends a past-due membership immediately', async () => {
    membershipRepo.findMembershipById.mockResolvedValue({ ...MEMBERSHIP, status: 'past_due' });

    const res = await cancel();

    expect(res.status).toBe(200);
    expect(mockStripe.subscriptions.cancel).toHaveBeenCalledWith('sub_123');
    expect(membershipRepo.updateMembership).toHaveBeenCalledWith(MEM_ID, expect.objectContaining({ status: 'cancelled' }));
  });
});

// ── Webhooks ──────────────────────────────────────────────────────────────────

describe('membership webhooks', () => {
  it('renews credits from a new-style invoice (subscription under parent)', async () => {
    const res = await postWebhook({
      type: 'invoice.payment_succeeded',
      data: { object: {
        id: 'in_1', billing_reason: 'subscription_cycle', subscription: null,
        parent: { subscription_details: { subscription: 'sub_123' } },
      } },
    });

    expect(res.status).toBe(200);
    expect(membershipRepo.findMembershipByStripeSubscriptionId).toHaveBeenCalledWith('sub_123');
    expect(membershipRepo.updateMembership).toHaveBeenCalledWith(MEM_ID, { status: 'active', creditsRemaining: 2 });
    expect(membershipRepo.addCreditTransaction).toHaveBeenCalledWith(expect.objectContaining({ type: 'grant', amount: 2 }));
  });

  it('does not double-grant credits for the first invoice', async () => {
    await postWebhook({
      type: 'invoice.payment_succeeded',
      data: { object: { id: 'in_1', billing_reason: 'subscription_create', subscription: 'sub_123' } },
    });

    expect(membershipRepo.updateMembership).not.toHaveBeenCalled();
    expect(membershipRepo.addCreditTransaction).not.toHaveBeenCalled();
  });

  it('reactivates a past-due membership once a retry succeeds', async () => {
    membershipRepo.findMembershipByStripeSubscriptionId.mockResolvedValue({ ...MEMBERSHIP, status: 'past_due' });

    await postWebhook({
      type: 'invoice.payment_succeeded',
      data: { object: { id: 'in_2', billing_reason: 'subscription_cycle', subscription: 'sub_123' } },
    });

    expect(membershipRepo.updateMembership).toHaveBeenCalledWith(MEM_ID, { status: 'active', creditsRemaining: 2 });
  });

  it('marks the membership past due when a renewal fails', async () => {
    await postWebhook({
      type: 'invoice.payment_failed',
      data: { object: { id: 'in_3', subscription: 'sub_123' } },
    });

    expect(membershipRepo.updateMembership).toHaveBeenCalledWith(MEM_ID, { status: 'past_due' });
  });

  it('syncs a scheduled cancellation from subscription.updated', async () => {
    await postWebhook({
      type: 'customer.subscription.updated',
      data: { object: { id: 'sub_123', status: 'active', cancel_at_period_end: true, current_period_end: PERIOD_END_TS } },
    });

    expect(membershipRepo.updateMembership).toHaveBeenCalledWith(MEM_ID, {
      cancelAtPeriodEnd: true,
      currentPeriodEnd: PERIOD_END_DATE,
      endDate: PERIOD_END_DATE,
    });
  });

  it('marks the membership past due from subscription.updated', async () => {
    await postWebhook({
      type: 'customer.subscription.updated',
      data: { object: { id: 'sub_123', status: 'unpaid', cancel_at_period_end: false, current_period_end: PERIOD_END_TS } },
    });

    expect(membershipRepo.updateMembership).toHaveBeenCalledWith(MEM_ID, expect.objectContaining({ status: 'past_due' }));
  });

  it('ignores subscription.updated for a cancelled membership', async () => {
    membershipRepo.findMembershipByStripeSubscriptionId.mockResolvedValue({ ...MEMBERSHIP, status: 'cancelled' });

    await postWebhook({
      type: 'customer.subscription.updated',
      data: { object: { id: 'sub_123', status: 'active', cancel_at_period_end: false } },
    });

    expect(membershipRepo.updateMembership).not.toHaveBeenCalled();
  });

  it('keeps a no-show appointment as no_show when its charge succeeds', async () => {
    paymentRepo.findPaymentByStripeIntentId.mockResolvedValue({ id: 'pay-1', appointment_id: APPT_ID });

    await postWebhook({
      type: 'payment_intent.succeeded',
      data: { object: { id: 'pi_123', metadata: { appointmentId: APPT_ID, reason: 'no_show' } } },
    });

    expect(paymentRepo.updatePaymentStatus).toHaveBeenCalledWith('pay-1', 'succeeded', 'pi_123');
    expect(appointmentRepo.updateStatus).not.toHaveBeenCalled();
  });
});

// ── No-show charges ───────────────────────────────────────────────────────────

describe('PaymentService.chargeNoShow', () => {
  const svc = () => new PaymentService({});

  it('charges the saved card off-session', async () => {
    const { payment } = await svc().chargeNoShow(APPT_ID, 5000);

    expect(mockStripe.paymentIntents.create).toHaveBeenCalledWith(expect.objectContaining({
      amount: 5000, payment_method: 'pm_123', off_session: true, confirm: true,
    }));
    expect(payment.status).toBe('succeeded');
  });

  it('turns a decline into a 402 and records the failed attempt', async () => {
    mockStripe.paymentIntents.create.mockRejectedValueOnce(cardError('card_declined', 'Your card was declined.'));

    await expect(svc().chargeNoShow(APPT_ID, 5000)).rejects.toMatchObject({
      statusCode: 402, code: 'PAYMENT_FAILED', message: expect.stringMatching(/declined/),
    });
    expect(paymentRepo.createPayment).toHaveBeenCalledWith(expect.objectContaining({
      status: 'failed', stripePaymentIntentId: 'pi_failed',
    }));
  });

  it('explains when the bank requires the client to authenticate', async () => {
    mockStripe.paymentIntents.create.mockRejectedValueOnce(
      cardError('authentication_required', 'This payment requires authentication.')
    );

    await expect(svc().chargeNoShow(APPT_ID, 5000)).rejects.toMatchObject({
      statusCode: 402, message: expect.stringMatching(/approve this charge/),
    });
  });

  it('refuses to charge an appointment twice', async () => {
    paymentRepo.findPaymentsByAppointmentId.mockResolvedValue([{ status: 'succeeded' }]);

    await expect(svc().chargeNoShow(APPT_ID, 5000)).rejects.toMatchObject({ statusCode: 409 });
    expect(mockStripe.paymentIntents.create).not.toHaveBeenCalled();
  });

  it('rethrows errors that are not card errors', async () => {
    mockStripe.paymentIntents.create.mockRejectedValueOnce(Object.assign(new Error('boom'), { type: 'StripeAPIError' }));

    await expect(svc().chargeNoShow(APPT_ID, 5000)).rejects.toThrow('boom');
    expect(paymentRepo.createPayment).not.toHaveBeenCalled();
  });
});

// ── Saving payment methods ────────────────────────────────────────────────────

describe('saving payment methods', () => {
  it('offers card and Link on SetupIntents, for off-session use', async () => {
    mockStripe.setupIntents.create.mockResolvedValue({ client_secret: 'seti_secret' });

    const res = await request(app)
      .post('/api/v1/payments/setup-intent')
      .set('Authorization', clientBearer());

    expect(res.status).toBe(200);
    expect(mockStripe.setupIntents.create).toHaveBeenCalledWith(expect.objectContaining({
      payment_method_types: ['card', 'link'],
      usage: 'off_session',
    }));
  });

  it('stores a Link payment method without card details', async () => {
    mockStripe.paymentMethods.retrieve.mockResolvedValue({ id: 'pm_link', type: 'link', link: { email: 'c@example.com' } });

    const res = await request(app)
      .post('/api/v1/payments/methods')
      .set('Authorization', clientBearer())
      .send({ stripePaymentMethodId: 'pm_link' });

    expect(res.status).toBe(201);
    expect(paymentRepo.createPaymentMethod).toHaveBeenCalledWith(expect.objectContaining({
      stripePaymentMethodId: 'pm_link', type: 'link', brand: null, last4: null,
    }));
  });
});

import Stripe from 'stripe';
import {
  STRIPE_API_VERSION,
  SAVED_PAYMENT_METHOD_TYPES,
  subscriptionIdFromInvoice,
  periodEndDate,
  describePaymentMethod,
} from './stripeHelpers.js';
import { config } from '../config/index.js';
import { PaymentRepository } from '../repositories/paymentRepository.js';
import { UserRepository } from '../repositories/userRepository.js';
import { AppointmentRepository } from '../repositories/appointmentRepository.js';
import { MembershipRepository } from '../repositories/membershipRepository.js';
import { GiftCardService } from './giftCardService.js';
import { AppError } from '../middleware/errorHandler.js';
import { logger } from '../logging/logger.js';

function getStripe() {
  if (!config.stripe.secretKey) {
    throw new AppError('Payment processing is not configured', 503, 'STRIPE_NOT_CONFIGURED');
  }
  return new Stripe(config.stripe.secretKey, { apiVersion: STRIPE_API_VERSION });
}

export class PaymentService {
  constructor(pool) {
    this.pool = pool;
    this.payments = new PaymentRepository(pool);
    this.users = new UserRepository(pool);
    this.appointments = new AppointmentRepository(pool);
    this.memberships = new MembershipRepository(pool);
  }

  async ensureStripeCustomer(userId) {
    const user = await this.users.findById(userId);
    if (!user) throw new AppError('User not found', 404, 'NOT_FOUND');
    if (user.stripe_customer_id) return user.stripe_customer_id;

    const stripe = getStripe();
    const customer = await stripe.customers.create({
      email: user.email,
      name: `${user.first_name} ${user.last_name}`,
      metadata: { userId },
    });

    await this.users.updateStripeCustomerId(userId, customer.id);
    return customer.id;
  }

  // Creates a Stripe customer for a guest using their name and email.
  async createGuestStripeCustomer({ guestEmail, guestName }) {
    const stripe = getStripe();
    const customer = await stripe.customers.create({
      email: guestEmail,
      name: guestName,
      metadata: { guest: 'true' },
    });
    return customer.id;
  }

  async createSetupIntent(userId) {
    const customerId = await this.ensureStripeCustomer(userId);
    const stripe = getStripe();
    const intent = await stripe.setupIntents.create({
      customer: customerId,
      payment_method_types: SAVED_PAYMENT_METHOD_TYPES,
      usage: 'off_session',
    });
    return { clientSecret: intent.client_secret };
  }

  // Creates a SetupIntent for an appointment booking. For registered clients the
  // intent is attached to their existing Stripe customer. For guests a new
  // Stripe customer is created and the customer ID is stored on the appointment.
  async createBookingSetupIntent({ appointmentId, userId, guestEmail, guestName }) {
    const stripe = getStripe();

    let customerId;
    let stripeCustomerIdForGuest = null;

    if (userId) {
      customerId = await this.ensureStripeCustomer(userId);
    } else {
      customerId = await this.createGuestStripeCustomer({ guestEmail, guestName });
      stripeCustomerIdForGuest = customerId;
    }

    const intent = await stripe.setupIntents.create({
      customer: customerId,
      payment_method_types: SAVED_PAYMENT_METHOD_TYPES,
      usage: 'off_session',
      metadata: { appointmentId: appointmentId ?? '' },
    });

    if (stripeCustomerIdForGuest) {
      await this.appointments.updateStripeCustomerId(appointmentId, stripeCustomerIdForGuest);
    }

    return { clientSecret: intent.client_secret, stripeCustomerId: customerId };
  }

  async addPaymentMethod(userId, stripePaymentMethodId) {
    const customerId = await this.ensureStripeCustomer(userId);
    const stripe = getStripe();

    await stripe.paymentMethods.attach(stripePaymentMethodId, { customer: customerId });

    const pm = await stripe.paymentMethods.retrieve(stripePaymentMethodId);

    const existing = await this.payments.findPaymentMethodsByClient(userId);
    const isDefault = existing.length === 0;

    const saved = await this.payments.createPaymentMethod({
      clientId: userId,
      stripePaymentMethodId,
      ...describePaymentMethod(pm),
      isDefault,
    });

    if (isDefault) {
      await stripe.customers.update(customerId, {
        invoice_settings: { default_payment_method: stripePaymentMethodId },
      });
    }

    return saved;
  }

  async listPaymentMethods(userId) {
    return this.payments.findPaymentMethodsByClient(userId);
  }

  async removePaymentMethod(userId, paymentMethodId) {
    const pm = await this.payments.findPaymentMethodById(paymentMethodId);
    if (!pm || pm.client_id !== userId) {
      throw new AppError('Payment method not found', 404, 'NOT_FOUND');
    }

    const stripe = getStripe();
    await stripe.paymentMethods.detach(pm.stripe_payment_method_id);
    await this.payments.deletePaymentMethod(paymentMethodId);

    if (pm.is_default) {
      const remaining = await this.payments.findPaymentMethodsByClient(userId);
      if (remaining.length > 0) {
        await this.payments.setDefault(remaining[0].id, userId);
        const customerId = await this.ensureStripeCustomer(userId);
        await stripe.customers.update(customerId, {
          invoice_settings: { default_payment_method: remaining[0].stripe_payment_method_id },
        });
      }
    }
  }

  async setDefaultPaymentMethod(userId, paymentMethodId) {
    const pm = await this.payments.findPaymentMethodById(paymentMethodId);
    if (!pm || pm.client_id !== userId) {
      throw new AppError('Payment method not found', 404, 'NOT_FOUND');
    }

    await this.payments.setDefault(paymentMethodId, userId);

    const customerId = await this.ensureStripeCustomer(userId);
    const stripe = getStripe();
    await stripe.customers.update(customerId, {
      invoice_settings: { default_payment_method: pm.stripe_payment_method_id },
    });
  }

  // Creates a payment intent for a direct/manual charge (not used in the
  // standard booking flow, which uses SetupIntents instead).
  async createPaymentIntent(userId, { amountCents, currency, paymentMethodId, appointmentId }) {
    const customerId = await this.ensureStripeCustomer(userId);

    let stripePaymentMethodId;
    if (paymentMethodId) {
      const pm = await this.payments.findPaymentMethodById(paymentMethodId);
      if (!pm || pm.client_id !== userId) {
        throw new AppError('Payment method not found', 404, 'NOT_FOUND');
      }
      stripePaymentMethodId = pm.stripe_payment_method_id;
    }

    const stripe = getStripe();
    const intent = await stripe.paymentIntents.create({
      amount: amountCents,
      currency: currency ?? 'usd',
      customer: customerId,
      ...(stripePaymentMethodId && { payment_method: stripePaymentMethodId }),
      metadata: { userId, appointmentId: appointmentId ?? '' },
    });

    const payment = await this.payments.createPayment({
      clientId: userId,
      appointmentId: appointmentId ?? null,
      amountCents,
      currency: (currency ?? 'usd').toUpperCase(),
      status: 'pending',
      stripePaymentIntentId: intent.id,
      source: 'stripe',
    });

    return { clientSecret: intent.client_secret, paymentId: payment.id };
  }

  // Charges the card on file for a no-show appointment. The payment method and
  // Stripe customer are resolved from the appointment record.
  async chargeNoShow(appointmentId, amountCents) {
    const appt = await this.appointments.findById(appointmentId);
    if (!appt) throw new AppError('Appointment not found', 404, 'NOT_FOUND');

    if (appt.status !== 'no_show') {
      throw new AppError('Only no-show appointments can be charged this way', 400, 'BAD_REQUEST');
    }

    if (!appt.stripe_payment_method_id) {
      throw new AppError('No payment method on file for this appointment', 400, 'NO_PAYMENT_METHOD');
    }

    let customerId;
    if (appt.client_id) {
      customerId = await this.ensureStripeCustomer(appt.client_id);
    } else {
      customerId = appt.stripe_customer_id;
    }

    if (!customerId) {
      throw new AppError('No Stripe customer found for this appointment', 400, 'NO_PAYMENT_METHOD');
    }

    const existing = await this.payments.findPaymentsByAppointmentId(appointmentId);
    if (existing.some(p => p.status === 'succeeded')) {
      throw new AppError('This appointment has already been charged', 409, 'CONFLICT');
    }

    const stripe = getStripe();
    let intent;
    try {
      intent = await stripe.paymentIntents.create({
        amount: amountCents,
        currency: 'usd',
        customer: customerId,
        payment_method: appt.stripe_payment_method_id,
        confirm: true,
        off_session: true,
        metadata: { appointmentId, reason: 'no_show' },
      });
    } catch (err) {
      // An off-session charge that is declined, or that the bank wants the
      // client to authenticate, throws rather than returning an intent.
      if (err.type !== 'StripeCardError') throw err;
      await this.payments.createPayment({
        clientId: appt.client_id ?? null,
        appointmentId,
        amountCents,
        currency: 'USD',
        status: 'failed',
        stripePaymentIntentId: err.raw?.payment_intent?.id ?? null,
        source: 'stripe',
      });
      const reason = err.code === 'authentication_required'
        ? "The client's bank requires them to approve this charge, so it can't be made automatically. Collect payment from the client directly."
        : `The card was declined: ${err.message}`;
      throw new AppError(reason, 402, 'PAYMENT_FAILED');
    }

    const payment = await this.payments.createPayment({
      clientId: appt.client_id ?? null,
      appointmentId,
      amountCents,
      currency: 'USD',
      status: intent.status === 'succeeded' ? 'succeeded' : 'pending',
      stripePaymentIntentId: intent.id,
      source: 'stripe',
    });

    return { payment, stripeIntent: intent };
  }

  // Records a payment collected in-person (cash, card terminal, check, etc.)
  async recordInPersonPayment({ appointmentId, amountCents, method }) {
    const appt = await this.appointments.findById(appointmentId);
    if (!appt) throw new AppError('Appointment not found', 404, 'NOT_FOUND');

    if (appt.status !== 'completed') {
      throw new AppError('In-person payments can only be recorded for completed appointments', 400, 'BAD_REQUEST');
    }

    const existing = await this.payments.findPaymentsByAppointmentId(appointmentId);
    if (existing.some(p => p.status === 'succeeded')) {
      throw new AppError('A payment has already been recorded for this appointment', 409, 'CONFLICT');
    }

    const payment = await this.payments.createPayment({
      clientId: appt.client_id ?? null,
      appointmentId,
      amountCents,
      currency: 'USD',
      status: 'succeeded',
      stripePaymentIntentId: null,
      source: 'in_person',
      inPersonMethod: method ?? 'cash',
    });

    return payment;
  }

  async handleWebhook(rawBody, signature) {
    if (!config.stripe.webhookSecret) {
      throw new AppError('Webhook secret is not configured', 503, 'STRIPE_NOT_CONFIGURED');
    }
    const stripe = getStripe();

    let event;
    try {
      event = stripe.webhooks.constructEvent(rawBody, signature, config.stripe.webhookSecret);
    } catch {
      throw new AppError('Webhook signature verification failed', 400, 'WEBHOOK_INVALID');
    }

    switch (event.type) {
      case 'payment_intent.succeeded': {
        const intent = event.data.object;
        const payment = await this.payments.findPaymentByStripeIntentId(intent.id);
        // A no-show fee is charged after the fact; the appointment must stay no_show.
        const confirmsAppointment = intent.metadata?.reason !== 'no_show';
        if (payment) {
          await this.payments.updatePaymentStatus(payment.id, 'succeeded', intent.id);
          if (payment.appointment_id && confirmsAppointment) {
            await this.appointments.updateStatus(payment.appointment_id, 'confirmed');
          }
        } else if (intent.metadata?.appointmentId && confirmsAppointment) {
          // No payment record yet (e.g. in-person terminal charge): confirm via metadata.
          await this.appointments.updateStatus(intent.metadata.appointmentId, 'confirmed');
        }
        break;
      }
      case 'payment_intent.payment_failed': {
        const intent = event.data.object;
        const payment = await this.payments.findPaymentByStripeIntentId(intent.id);
        if (payment) await this.payments.updatePaymentStatus(payment.id, 'failed', intent.id);
        break;
      }
      case 'invoice.payment_succeeded': {
        const invoice = event.data.object;
        // The first invoice is paid synchronously when the membership is
        // created, and its credits are granted there.
        if (invoice.billing_reason === 'subscription_create') break;
        const subscriptionId = subscriptionIdFromInvoice(invoice);
        if (!subscriptionId) break;
        const membership = await this.memberships.findMembershipByStripeSubscriptionId(subscriptionId);
        if (membership && ['active', 'past_due'].includes(membership.status)) {
          await this.memberships.updateMembership(membership.id, {
            status: 'active',
            creditsRemaining: membership.credits_per_month,
          });
          await this.memberships.addCreditTransaction({
            membershipId: membership.id,
            type: 'grant',
            amount: membership.credits_per_month,
            notes: `Monthly renewal — invoice ${invoice.id}`,
          });
        }
        break;
      }
      case 'invoice.payment_failed': {
        const invoice = event.data.object;
        const subscriptionId = subscriptionIdFromInvoice(invoice);
        if (!subscriptionId) break;
        const membership = await this.memberships.findMembershipByStripeSubscriptionId(subscriptionId);
        if (membership && membership.status === 'active') {
          // Stripe keeps retrying (Smart Retries) and emails the client. Credits
          // are frozen until a retry succeeds and invoice.payment_succeeded fires.
          await this.memberships.updateMembership(membership.id, { status: 'past_due' });
          logger.warn('membership_payment_failed', { membershipId: membership.id, invoiceId: invoice.id });
        }
        break;
      }
      case 'customer.subscription.updated': {
        const sub = event.data.object;
        const membership = await this.memberships.findMembershipByStripeSubscriptionId(sub.id);
        if (!membership || !['active', 'past_due'].includes(membership.status)) break;
        const updates = {
          cancelAtPeriodEnd: !!sub.cancel_at_period_end,
          currentPeriodEnd: periodEndDate(sub),
          endDate: sub.cancel_at_period_end ? periodEndDate(sub) : null,
        };
        // Moving back to 'active' is left to invoice.payment_succeeded, which
        // also restores the month's credits.
        if (['past_due', 'unpaid'].includes(sub.status)) updates.status = 'past_due';
        await this.memberships.updateMembership(membership.id, updates);
        break;
      }
      case 'customer.subscription.deleted': {
        const sub = event.data.object;
        const membership = await this.memberships.findMembershipByStripeSubscriptionId(sub.id);
        if (membership && membership.status !== 'cancelled') {
          const today = new Date().toISOString().split('T')[0];
          await this.memberships.updateMembership(membership.id, {
            status: 'cancelled',
            endDate: today,
            cancelAtPeriodEnd: false,
          });
        }
        break;
      }
      case 'checkout.session.completed': {
        const session = event.data.object;
        if (session.payment_status === 'paid') {
          const giftCardSvc = new GiftCardService(this.pool);
          await giftCardSvc.handleCheckoutCompleted(session);
        }
        break;
      }
    }

    return { received: true };
  }
}

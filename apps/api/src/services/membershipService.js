import Stripe from 'stripe';
import { STRIPE_API_VERSION, periodEndDate } from './stripeHelpers.js';
import { config } from '../config/index.js';
import { MembershipRepository } from '../repositories/membershipRepository.js';
import { UserRepository } from '../repositories/userRepository.js';
import { AppError } from '../middleware/errorHandler.js';

function getStripe() {
  if (!config.stripe.secretKey) return null;
  return new Stripe(config.stripe.secretKey, { apiVersion: STRIPE_API_VERSION });
}

export class MembershipService {
  constructor(pool) {
    this.memberships = new MembershipRepository(pool);
    this.users = new UserRepository(pool);
  }

  async listPlans() {
    return this.memberships.findActivePlans();
  }

  async getPlan(id) {
    const plan = await this.memberships.findPlanById(id);
    if (!plan) throw new AppError('Plan not found', 404, 'NOT_FOUND');
    return plan;
  }

  async createPlan({ name, description, priceMonthlyCents, creditsPerMonth }) {
    let stripePriceId = null;
    let stripeProductId = null;

    const stripe = getStripe();
    if (stripe) {
      const product = await stripe.products.create({
        name,
        ...(description && { description }),
        metadata: { type: 'membership_plan' },
      });
      stripeProductId = product.id;

      const price = await stripe.prices.create({
        product: product.id,
        unit_amount: priceMonthlyCents,
        currency: 'usd',
        recurring: { interval: 'month' },
      });
      stripePriceId = price.id;
    }

    return this.memberships.createPlan({ name, description, priceMonthlyCents, creditsPerMonth, stripePriceId, stripeProductId });
  }

  async updatePlan(id, data) {
    const plan = await this.memberships.findPlanById(id);
    if (!plan) throw new AppError('Plan not found', 404, 'NOT_FOUND');

    const stripe = getStripe();
    let stripePriceId;
    let stripeProductId;

    if (stripe) {
      // Sync product name/description if changed
      if (plan.stripe_product_id && (data.name !== undefined || data.description !== undefined)) {
        await stripe.products.update(plan.stripe_product_id, {
          ...(data.name !== undefined && { name: data.name }),
          ...(data.description !== undefined && { description: data.description }),
        });
      }

      // If price changed, create a new price and archive the old one
      const priceChanged = data.priceMonthlyCents !== undefined &&
        data.priceMonthlyCents !== plan.price_monthly_cents;

      if (priceChanged) {
        let productId = plan.stripe_product_id;

        if (!productId && plan.stripe_price_id) {
          const existing = await stripe.prices.retrieve(plan.stripe_price_id);
          productId = typeof existing.product === 'string' ? existing.product : existing.product.id;
        }

        if (!productId) {
          const product = await stripe.products.create({
            name: data.name ?? plan.name,
            metadata: { type: 'membership_plan' },
          });
          productId = product.id;
        }

        const newPrice = await stripe.prices.create({
          product: productId,
          unit_amount: data.priceMonthlyCents,
          currency: 'usd',
          recurring: { interval: 'month' },
        });
        stripePriceId = newPrice.id;

        if (plan.stripe_price_id) {
          await stripe.prices.update(plan.stripe_price_id, { active: false });
        }

        if (!plan.stripe_product_id && productId) {
          stripeProductId = productId;
        }
      }
    }

    return this.memberships.updatePlan(id, {
      name: data.name,
      description: data.description,
      priceMonthlyCents: data.priceMonthlyCents,
      creditsPerMonth: data.creditsPerMonth,
      isActive: data.isActive,
      stripePriceId,
      stripeProductId,
    });
  }

  // The plan's Stripe price, creating the product and price first if the plan
  // has none yet (a fresh database, or plans seeded without Stripe IDs).
  async ensurePlanPrice(stripe, plan) {
    if (plan.stripe_price_id) return plan.stripe_price_id;

    let productId = plan.stripe_product_id;
    if (!productId) {
      const product = await stripe.products.create({
        name: plan.name,
        ...(plan.description && { description: plan.description }),
        metadata: { type: 'membership_plan' },
      });
      productId = product.id;
    }
    const price = await stripe.prices.create({
      product: productId,
      unit_amount: plan.price_monthly_cents,
      currency: 'usd',
      recurring: { interval: 'month' },
    });
    await this.memberships.updatePlan(plan.id, { stripePriceId: price.id, stripeProductId: productId });
    return price.id;
  }

  async subscribe(userId, { planId, stripePaymentMethodId }) {
    const plan = await this.memberships.findPlanById(planId);
    if (!plan || !plan.is_active) {
      throw new AppError('Plan not found or unavailable', 404, 'NOT_FOUND');
    }

    const existing = await this.memberships.findCurrentMembershipByClient(userId);
    if (existing) {
      throw new AppError('Client already has an active membership', 409, 'CONFLICT');
    }

    const today = new Date().toISOString().split('T')[0];
    let stripeSubscriptionId = null;
    let currentPeriodEnd = null;

    const stripe = getStripe();
    if (stripe) {
      // With payments configured, a membership is never granted without one.
      if (!stripePaymentMethodId) {
        throw new AppError('A payment method is required', 422, 'PAYMENT_METHOD_REQUIRED');
      }
      const priceId = await this.ensurePlanPrice(stripe, plan);
      const user = await this.users.findById(userId);
      let customerId = user.stripe_customer_id;

      if (!customerId) {
        const customer = await stripe.customers.create({
          email: user.email,
          name: `${user.first_name} ${user.last_name}`,
          metadata: { userId },
        });
        customerId = customer.id;
        await this.users.updateStripeCustomerId(userId, customerId);
      }

      try {
        await stripe.paymentMethods.attach(stripePaymentMethodId, { customer: customerId });
      } catch { /* already attached */ }

      await stripe.customers.update(customerId, {
        invoice_settings: { default_payment_method: stripePaymentMethodId },
      });

      // error_if_incomplete: if the first month's payment fails or needs the
      // client to authenticate, Stripe throws and creates no subscription, so
      // credits are only ever granted against a paid invoice.
      let sub;
      try {
        sub = await stripe.subscriptions.create({
          customer: customerId,
          items: [{ price: priceId }],
          default_payment_method: stripePaymentMethodId,
          payment_behavior: 'error_if_incomplete',
        });
      } catch (err) {
        if (err.type === 'StripeCardError') {
          throw new AppError(`Your payment could not be completed: ${err.message}`, 402, 'PAYMENT_FAILED');
        }
        throw err;
      }
      stripeSubscriptionId = sub.id;
      currentPeriodEnd = periodEndDate(sub);
    }

    const membership = await this.memberships.createMembership({
      clientId: userId,
      planId,
      startDate: today,
      stripeSubscriptionId,
      creditsRemaining: plan.credits_per_month,
      currentPeriodEnd,
    });

    return {
      ...membership,
      plan_name: plan.name,
      price_monthly_cents: plan.price_monthly_cents,
      credits_per_month: plan.credits_per_month,
    };
  }

  async listMemberships(userId) {
    return this.memberships.findMembershipsByClient(userId);
  }

  async getMembership(id) {
    const membership = await this.memberships.findMembershipById(id);
    if (!membership) throw new AppError('Membership not found', 404, 'NOT_FOUND');
    return membership;
  }

  async cancelMembership(membershipId, userId, isOwner) {
    const membership = await this.memberships.findMembershipById(membershipId);
    if (!membership) throw new AppError('Membership not found', 404, 'NOT_FOUND');

    if (!isOwner && membership.client_id !== userId) {
      throw new AppError('Forbidden', 403, 'FORBIDDEN');
    }

    if (!['active', 'past_due'].includes(membership.status)) {
      throw new AppError('Membership is not active', 400, 'INVALID_STATUS');
    }

    const stripe = membership.stripe_subscription_id ? getStripe() : null;
    if (stripe && membership.status === 'past_due') {
      // The current month was never paid for, so there is nothing to keep:
      // end it now, which also stops Stripe retrying the failed invoice.
      await stripe.subscriptions.cancel(membership.stripe_subscription_id);
    } else if (stripe) {
      // The client has paid for the current month, so they keep it. The
      // membership stays active until Stripe ends the subscription and the
      // customer.subscription.deleted webhook marks it cancelled.
      if (membership.cancel_at_period_end) {
        throw new AppError('This membership is already set to cancel', 400, 'INVALID_STATUS');
      }
      const sub = await stripe.subscriptions.update(membership.stripe_subscription_id, {
        cancel_at_period_end: true,
      });
      const periodEnd = periodEndDate(sub);
      return this.memberships.updateMembership(membershipId, {
        cancelAtPeriodEnd: true,
        currentPeriodEnd: periodEnd,
        endDate: periodEnd,
      });
    }

    const today = new Date().toISOString().split('T')[0];
    return this.memberships.updateMembership(membershipId, {
      status: 'cancelled',
      endDate: today,
    });
  }

  async pauseMembership(membershipId) {
    const membership = await this.memberships.findMembershipById(membershipId);
    if (!membership) throw new AppError('Membership not found', 404, 'NOT_FOUND');

    if (membership.status !== 'active') {
      throw new AppError('Membership is not active', 400, 'INVALID_STATUS');
    }

    return this.memberships.updateMembership(membershipId, { status: 'paused' });
  }

  async getMyStatus(userId) {
    const membership = await this.memberships.findActiveMembershipByClient(userId);
    if (!membership) return { active: false };
    return {
      active: true,
      membershipId: membership.id,
      planName: membership.plan_name,
      creditsRemaining: membership.credits_remaining,
      creditsPerMonth: membership.credits_per_month,
    };
  }

  async consumeCredit(membershipId, appointmentId) {
    const remaining = await this.memberships.consumeCredit(membershipId, appointmentId);
    if (remaining === null) {
      throw new AppError('No membership credits remaining', 402, 'NO_CREDITS');
    }
    return remaining;
  }
}

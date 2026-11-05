import { useEffect, useState } from 'react';
import { Elements, PaymentElement, useStripe, useElements } from '@stripe/react-stripe-js';
import { useAuth } from '../context/AuthContext.jsx';
import { useMembership } from '../context/MembershipContext.jsx';
import { useAsync } from '../hooks/useAsync.js';
import { useList } from '../hooks/useList.js';
import PageState from '../components/PageState.jsx';
import StatusBadge from '../components/StatusBadge.jsx';
import MembershipModal from '../components/MembershipModal.jsx';
import NotificationPrefsSection from '../components/NotificationPrefsSection.jsx';
import { userService } from '../services/userService.js';
import { paymentService } from '../services/paymentService.js';
import {
  getStripePromise, stripePublishableKey, SETUP_ELEMENTS_OPTIONS, confirmNewPaymentMethod,
} from '../services/stripe.js';
import { paymentMethodParts } from '../utils/paymentMethods.js';

const ALL_SECTIONS = [
  { key: 'profile',       label: 'Profile',          clientOnly: false },
  { key: 'security',      label: 'Security',          clientOnly: false },
  { key: 'notifications', label: 'Notifications',     clientOnly: false },
  { key: 'membership',    label: 'Membership',        clientOnly: true  },
  { key: 'payment',       label: 'Payment Methods',   clientOnly: true  },
];

// ── Add card form (must be inside <Elements>) ─────────────────────────────────

function AddCardForm({ onSuccess, onCancel }) {
  const stripe = useStripe();
  const elements = useElements();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  async function handleSubmit(e) {
    e.preventDefault();
    if (!stripe || !elements) return;
    setLoading(true);
    setError('');
    try {
      const stripePaymentMethodId = await confirmNewPaymentMethod(stripe, elements, async () => {
        const { data } = await paymentService.createSetupIntent();
        return data.clientSecret;
      });
      await paymentService.addPaymentMethod(stripePaymentMethodId);
      onSuccess();
    } catch (err) {
      setError(err.message || 'Failed to add payment method.');
    } finally {
      setLoading(false);
    }
  }

  return (
    <form className="settings-add-card" onSubmit={handleSubmit}>
      <div className="settings-card-element">
        <PaymentElement />
      </div>
      {error && <p className="settings-error" role="alert">{error}</p>}
      <div className="settings-row settings-row--gap">
        <button type="submit" className="btn btn--primary btn--sm" disabled={loading || !stripe}>
          {loading ? 'Saving…' : 'Save'}
        </button>
        <button type="button" className="btn btn--ghost btn--sm" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}

// ── Profile section ───────────────────────────────────────────────────────────

function ProfileSection({ user, onSaved }) {
  const [form, setForm] = useState({
    firstName:    user?.first_name    ?? '',
    lastName:     user?.last_name     ?? '',
    phone:        user?.phone         ?? '',
    addressLine1: user?.address_line1 ?? '',
    addressLine2: user?.address_line2 ?? '',
    city:         user?.city          ?? '',
    state:        user?.state         ?? '',
    zip:          user?.zip           ?? '',
  });
  const [saving, setSaving]   = useState(false);
  const [success, setSuccess] = useState(false);
  const [error, setError]     = useState('');

  async function handleSubmit(e) {
    e.preventDefault();
    setSaving(true);
    setError('');
    setSuccess(false);
    try {
      await userService.updateMe(form);
      await onSaved();
      setSuccess(true);
    } catch (err) {
      setError(err.message || 'Failed to update profile.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="settings-section">
      <h2 className="settings-section__title">Profile</h2>
      <form className="settings-form" onSubmit={handleSubmit}>
        <div className="settings-fields settings-fields--two-col">
          <label className="settings-label">
            First name
            <input className="settings-input" value={form.firstName} required
              onChange={e => setForm(f => ({ ...f, firstName: e.target.value }))} />
          </label>
          <label className="settings-label">
            Last name
            <input className="settings-input" value={form.lastName} required
              onChange={e => setForm(f => ({ ...f, lastName: e.target.value }))} />
          </label>
        </div>
        <label className="settings-label">
          Email <span className="settings-muted">(cannot be changed)</span>
          <input className="settings-input" value={user?.email ?? ''} disabled />
        </label>
        <label className="settings-label">
          Phone
          <input className="settings-input" type="tel" value={form.phone} placeholder="Optional"
            onChange={e => setForm(f => ({ ...f, phone: e.target.value }))} />
        </label>

        <div className="settings-divider">Service Address</div>
        <p className="settings-muted settings-muted--sm">
          Required for travel massage appointments. Must be within our service area.
        </p>

        <label className="settings-label">
          Street address
          <input className="settings-input" value={form.addressLine1} placeholder="123 Main St"
            autoComplete="address-line1"
            onChange={e => setForm(f => ({ ...f, addressLine1: e.target.value }))} />
        </label>
        <label className="settings-label">
          Apt, suite, etc. <span className="settings-muted">(optional)</span>
          <input className="settings-input" value={form.addressLine2} placeholder="Apt 4B"
            autoComplete="address-line2"
            onChange={e => setForm(f => ({ ...f, addressLine2: e.target.value }))} />
        </label>
        <div className="settings-fields settings-fields--three-col">
          <label className="settings-label settings-label--grow">
            City
            <input className="settings-input" value={form.city}
              autoComplete="address-level2"
              onChange={e => setForm(f => ({ ...f, city: e.target.value }))} />
          </label>
          <label className="settings-label settings-label--state">
            State
            <input className="settings-input" value={form.state} maxLength={2} placeholder="MA"
              autoComplete="address-level1"
              onChange={e => setForm(f => ({ ...f, state: e.target.value.toUpperCase() }))} />
          </label>
          <label className="settings-label settings-label--zip">
            ZIP
            <input className="settings-input" value={form.zip} maxLength={10} inputMode="numeric"
              autoComplete="postal-code"
              onChange={e => setForm(f => ({ ...f, zip: e.target.value }))} />
          </label>
        </div>

        {error   && <p className="settings-error" role="alert">{error}</p>}
        {success && <p className="settings-success" role="status">Profile updated.</p>}
        <div>
          <button type="submit" className="btn btn--primary" disabled={saving}>
            {saving ? 'Saving…' : 'Save Changes'}
          </button>
        </div>
      </form>
    </section>
  );
}

// ── Security section ──────────────────────────────────────────────────────────

function SecuritySection() {
  const [form, setForm]       = useState({ currentPassword: '', newPassword: '', confirmPassword: '' });
  const [saving, setSaving]   = useState(false);
  const [success, setSuccess] = useState(false);
  const [error, setError]     = useState('');

  async function handleSubmit(e) {
    e.preventDefault();
    if (form.newPassword !== form.confirmPassword) { setError('New passwords do not match.'); return; }
    setSaving(true);
    setError('');
    setSuccess(false);
    try {
      await userService.changePassword({ currentPassword: form.currentPassword, newPassword: form.newPassword });
      setForm({ currentPassword: '', newPassword: '', confirmPassword: '' });
      setSuccess(true);
    } catch (err) {
      setError(err.message || 'Failed to change password.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="settings-section">
      <h2 className="settings-section__title">Change Password</h2>
      <form className="settings-form" onSubmit={handleSubmit}>
        <label className="settings-label">
          Current password
          <input className="settings-input" type="password" value={form.currentPassword} required
            onChange={e => setForm(f => ({ ...f, currentPassword: e.target.value }))} />
        </label>
        <label className="settings-label">
          New password
          <input className="settings-input" type="password" value={form.newPassword} required minLength={8}
            onChange={e => setForm(f => ({ ...f, newPassword: e.target.value }))} />
        </label>
        <label className="settings-label">
          Confirm new password
          <input className="settings-input" type="password" value={form.confirmPassword} required
            onChange={e => setForm(f => ({ ...f, confirmPassword: e.target.value }))} />
        </label>
        {error   && <p className="settings-error" role="alert">{error}</p>}
        {success && <p className="settings-success" role="status">Password updated successfully.</p>}
        <div>
          <button type="submit" className="btn btn--primary" disabled={saving}>
            {saving ? 'Updating…' : 'Update Password'}
          </button>
        </div>
      </form>
    </section>
  );
}

// ── Membership section ────────────────────────────────────────────────────────

// DATE columns arrive as UTC midnight; format in UTC or they shift a day west.
function formatUtcDate(value) {
  return new Date(value).toLocaleDateString(undefined, { timeZone: 'UTC', month: 'long', day: 'numeric', year: 'numeric' });
}

function MembershipSection() {
  const { currentMembership: activeMembership, loading, error, cancel } = useMembership();
  const [showModal, setShowModal]   = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [cancelError, setCancelError] = useState('');

  async function handleCancel() {
    if (!activeMembership) return;
    const message = activeMembership.status === 'past_due'
      ? 'Cancel your membership? It will end immediately and your remaining credits will be forfeited.'
      : 'Cancel your membership? You will retain access until the end of the current billing period.';
    if (!window.confirm(message)) return;
    setCancelling(true);
    setCancelError('');
    try {
      await cancel(activeMembership.id);
    } catch (err) {
      setCancelError(err.message || 'Failed to cancel membership.');
    } finally {
      setCancelling(false);
    }
  }

  return (
    <section className="settings-section">
      <div className="settings-section__header">
        <h2 className="settings-section__title">Membership</h2>
        {!activeMembership && !loading && (
          <button className="btn btn--outline btn--sm" onClick={() => setShowModal(true)}>View Plans</button>
        )}
      </div>

      <PageState loading={loading} error={error || cancelError} />

      {!loading && !activeMembership && (
        <div className="settings-empty">
          <p>You don&apos;t have an active membership.</p>
          <button className="btn btn--primary" onClick={() => setShowModal(true)}>Choose a Plan</button>
        </div>
      )}

      {activeMembership && (
        <div className="membership-status">
          <div className="membership-status__plan">
            <span className="membership-status__name">{activeMembership.plan_name}</span>
            <StatusBadge status={activeMembership.status} />
          </div>
          <dl className="membership-status__details">
            <div>
              <dt>Price</dt>
              <dd>${Math.round(activeMembership.price_monthly_cents / 100)}/month</dd>
            </div>
            <div>
              <dt>Credits remaining</dt>
              <dd>{activeMembership.credits_remaining}</dd>
            </div>
            <div>
              <dt>Member since</dt>
              <dd>{new Date(activeMembership.start_date).toLocaleDateString()}</dd>
            </div>
            {activeMembership.current_period_end && !activeMembership.cancel_at_period_end && activeMembership.status === 'active' && (
              <div>
                <dt>Renews on</dt>
                <dd>{formatUtcDate(activeMembership.current_period_end)}</dd>
              </div>
            )}
          </dl>
          {activeMembership.status === 'past_due' && (
            <p className="settings-error" role="alert">
              Your last membership payment didn&apos;t go through. We&apos;ll retry it automatically — check
              the email from us for a link to update your payment details. Your credits can be used again
              once the payment succeeds.
            </p>
          )}
          {activeMembership.cancel_at_period_end && (
            <p className="settings-muted">
              Your membership is cancelled and ends on {formatUtcDate(activeMembership.end_date ?? activeMembership.current_period_end)}.
              You can keep using your remaining credits until then.
            </p>
          )}
          {['active', 'past_due'].includes(activeMembership.status) && !activeMembership.cancel_at_period_end && (
            <button
              className="btn btn--ghost btn--sm"
              style={{ color: 'var(--color-error, #dc2626)' }}
              onClick={handleCancel}
              disabled={cancelling}
            >
              {cancelling ? 'Cancelling…' : 'Cancel Membership'}
            </button>
          )}
        </div>
      )}

      {showModal && (
        <MembershipModal
          activeMembership={activeMembership}
          onSuccess={() => setShowModal(false)}
          onClose={() => setShowModal(false)}
        />
      )}
    </section>
  );
}

// ── Payment methods section ───────────────────────────────────────────────────

function PaymentMethodsSection() {
  const { user } = useAuth();
  const stripePromise = getStripePromise();

  const { data: loadedMethods, loading, error: loadError, reload } = useAsync(
    () => paymentService.listPaymentMethods().then(r => r.data.methods),
    [user?.id],
    { skip: !user }
  );

  const { items: methods, reset, removeById, updateById } = useList([]);
  useEffect(() => { if (loadedMethods) reset(loadedMethods); }, [loadedMethods, reset]);

  const [showAddCard, setShowAddCard]     = useState(false);
  const [removing, setRemoving]           = useState(null);
  const [settingDefault, setSettingDefault] = useState(null);
  const [mutationError, setMutationError] = useState('');

  async function handleRemove(id) {
    if (!window.confirm('Remove this card?')) return;
    setRemoving(id);
    setMutationError('');
    try {
      await paymentService.removePaymentMethod(id);
      removeById(id);
    } catch (err) {
      setMutationError(err.message || 'Failed to remove card.');
      reload();
    } finally {
      setRemoving(null);
    }
  }

  async function handleSetDefault(id) {
    setSettingDefault(id);
    setMutationError('');
    try {
      await paymentService.setDefault(id);
      updateById(id, { is_default: true });
      // Clear default flag on all other cards.
      methods.forEach(m => { if (m.id !== id && m.is_default) updateById(m.id, { is_default: false }); });
    } catch (err) {
      setMutationError(err.message || 'Failed to update default.');
      reload();
    } finally {
      setSettingDefault(null);
    }
  }

  return (
    <section className="settings-section">
      <div className="settings-section__header">
        <h2 className="settings-section__title">Payment Methods</h2>
        {stripePublishableKey && !showAddCard && (
          <button className="btn btn--outline btn--sm" onClick={() => setShowAddCard(true)}>+ Add Payment Method</button>
        )}
      </div>

      {!stripePublishableKey && (
        <p className="settings-muted">
          Payment processing is not configured. Set <code>VITE_STRIPE_PUBLISHABLE_KEY</code> to enable card management.
        </p>
      )}

      <PageState loading={loading} error={loadError || mutationError} />

      {!loading && methods.length === 0 && stripePublishableKey && !showAddCard && (
        <p className="settings-empty">No payment methods saved.</p>
      )}

      {methods.map(pm => {
        const { name, number, expiry } = paymentMethodParts(pm);
        return (
        <div key={pm.id} className={`payment-card${pm.is_default ? ' payment-card--default' : ''}`}>
          <div className="payment-card__info">
            <span className="payment-card__brand">💳 {name}</span>
            {number && <span className="payment-card__number">{number}</span>}
            {expiry && <span className="payment-card__expiry">{expiry}</span>}
            {pm.is_default && <span className="settings-badge settings-badge--active">Default</span>}
          </div>
          <div className="payment-card__actions">
            {!pm.is_default && (
              <button className="btn btn--ghost btn--sm" onClick={() => handleSetDefault(pm.id)}
                disabled={settingDefault === pm.id}>
                {settingDefault === pm.id ? '…' : 'Set Default'}
              </button>
            )}
            <button className="btn btn--ghost btn--sm btn--danger-text" onClick={() => handleRemove(pm.id)}
              disabled={removing === pm.id}>
              {removing === pm.id ? '…' : 'Remove'}
            </button>
          </div>
        </div>
        );
      })}

      {showAddCard && stripePublishableKey && stripePromise && (
        <Elements stripe={stripePromise} options={SETUP_ELEMENTS_OPTIONS}>
          <AddCardForm onSuccess={() => { setShowAddCard(false); reload(); }} onCancel={() => setShowAddCard(false)} />
        </Elements>
      )}
    </section>
  );
}

// ── Root settings page ────────────────────────────────────────────────────────

export default function SettingsPage() {
  const { user, refreshUser } = useAuth();
  const [section, setSection] = useState('profile');

  const isClient = user?.roles?.includes('client');
  const sections = ALL_SECTIONS.filter(s => !s.clientOnly || isClient);

  return (
    <div className="settings-page">
      <nav className="settings-nav" aria-label="Account settings">
        <p className="settings-nav__heading" aria-hidden="true">Account</p>
        <ul className="settings-nav__list">
          {sections.map(s => (
            <li key={s.key}>
              <button
                className={`settings-nav__link${section === s.key ? ' settings-nav__link--active' : ''}`}
                onClick={() => setSection(s.key)}
                aria-current={section === s.key ? 'true' : undefined}
              >
                {s.label}
              </button>
            </li>
          ))}
        </ul>
      </nav>

      <div className="settings-content">
        {section === 'profile'       && <ProfileSection user={user} onSaved={refreshUser} />}
        {section === 'security'      && <SecuritySection />}
        {section === 'notifications' && (
          <section className="settings-section">
            <h2 className="settings-section__title">Notifications</h2>
            <NotificationPrefsSection />
          </section>
        )}
        {section === 'membership'    && <MembershipSection />}
        {section === 'payment'       && <PaymentMethodsSection />}
      </div>
    </div>
  );
}

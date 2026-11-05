const BRAND_NAMES = { visa: 'Visa', mastercard: 'Mastercard', amex: 'Amex', discover: 'Discover' };
const TYPE_NAMES = { link: 'Link' };

// Display pieces for a saved payment method row from GET /payments/methods.
// Cards have a brand, last four digits and expiry; other types (Link) have
// only a name, so number and expiry are null and should not be rendered.
export function paymentMethodParts(pm) {
  if (pm.type && pm.type !== 'card') {
    return { name: TYPE_NAMES[pm.type] ?? pm.type, number: null, expiry: null };
  }
  return {
    name: BRAND_NAMES[pm.brand] ?? 'Card',
    number: pm.last4 ? `•••• ${pm.last4}` : null,
    expiry: pm.expiry_month && pm.expiry_year
      ? `${String(pm.expiry_month).padStart(2, '0')}/${pm.expiry_year}`
      : null,
  };
}

import { paymentMethodParts } from '../../utils/paymentMethods.js';

describe('paymentMethodParts', () => {
  it('formats a card', () => {
    expect(paymentMethodParts({ type: 'card', brand: 'visa', last4: '4242', expiry_month: 3, expiry_year: 2030 }))
      .toEqual({ name: 'Visa', number: '•••• 4242', expiry: '03/2030' });
  });

  it('treats rows saved before the type column existed as cards', () => {
    expect(paymentMethodParts({ brand: 'amex', last4: '0005', expiry_month: 12, expiry_year: 2029 }))
      .toEqual({ name: 'Amex', number: '•••• 0005', expiry: '12/2029' });
  });

  it('falls back to "Card" for an unknown brand', () => {
    expect(paymentMethodParts({ type: 'card', brand: 'jcb', last4: '0000', expiry_month: 1, expiry_year: 2031 }).name)
      .toBe('Card');
  });

  it('shows Link with no number or expiry', () => {
    expect(paymentMethodParts({ type: 'link', brand: null, last4: null, expiry_month: null, expiry_year: null }))
      .toEqual({ name: 'Link', number: null, expiry: null });
  });
});

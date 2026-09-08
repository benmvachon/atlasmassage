import { body, query } from 'express-validator';
export { validate } from './authValidators.js';

// Must stay in step with the contacts_source_valid CHECK in migration 057.
export const CONTACT_SOURCES = [
  'essay_pdf',
  'abandoned_booking',
  'footer',
  'out_of_area',
];

export const contactCaptureRules = [
  // normalizeEmail() matches registerRules, so an address captured as a lead
  // and the same address used to register normalize identically — otherwise
  // ContactService.linkUser would never match them up.
  body('email')
    .isEmail().withMessage('Must be a valid email address')
    .normalizeEmail(),
  body('firstName')
    .optional({ values: 'falsy' })
    .trim().isLength({ max: 100 }).withMessage('First name is too long'),
  body('source')
    .isIn(CONTACT_SOURCES).withMessage('Unrecognized capture source'),
  body('sourceDetail')
    .optional({ values: 'falsy' })
    .trim().isLength({ max: 200 }).withMessage('Source detail is too long'),
  // Consent is always explicit — never defaulted to true server-side. A capture
  // surface where submitting *is* the opt-in still sends consent: true.
  body('consent')
    .isBoolean().withMessage('consent must be a boolean'),
  body('utmSource')
    .optional({ values: 'falsy' }).trim().isLength({ max: 100 }),
  body('utmMedium')
    .optional({ values: 'falsy' }).trim().isLength({ max: 100 }),
  body('utmCampaign')
    .optional({ values: 'falsy' }).trim().isLength({ max: 100 }),
];

// The unsubscribe token is the only credential on an unauthenticated endpoint,
// so its shape is checked before it reaches a query.
export const unsubscribeRules = [
  query('token')
    .isLength({ min: 64, max: 64 }).withMessage('Invalid unsubscribe token')
    .isHexadecimal().withMessage('Invalid unsubscribe token'),
];

export const contactListRules = [
  query('source')
    .optional({ values: 'falsy' })
    .isIn(CONTACT_SOURCES).withMessage('Unrecognized capture source'),
  query('search')
    .optional({ values: 'falsy' })
    .trim().isLength({ max: 200 }).withMessage('Search term is too long'),
  query('limit')
    .optional({ values: 'falsy' })
    .isInt({ min: 1, max: 200 }).withMessage('limit must be between 1 and 200'),
  query('offset')
    .optional({ values: 'falsy' })
    .isInt({ min: 0 }).withMessage('offset must be zero or greater'),
];

import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import {
  captureContact,
  unsubscribeViaGet,
  unsubscribeViaPost,
} from '../controllers/contactController.js';
import {
  contactCaptureRules,
  unsubscribeRules,
  validate,
} from '../validators/contactValidators.js';
import { config } from '../config/index.js';

// Public CRM surface: lead capture and unsubscribe. Both are unauthenticated —
// see docs/adr/ADR-0015-crm-contacts.md.
const router = Router();

// Capture is an unauthenticated write that triggers an outbound email, which
// makes it the most abusable endpoint on the API: left open it is a way to mail
// arbitrary addresses from the Atlas domain. The global limiter (100 per 15
// minutes across all of /api) is far too loose for that, so capture gets its
// own. Skipped outside production for the same reason the global one is: the
// limiter is per-process and counts across a whole run, so it would otherwise
// start rejecting requests partway through the E2E and integration suites.
const captureLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  skip: () => config.env === 'development' || config.env === 'test',
});

router.post('/', captureLimiter, contactCaptureRules, validate, captureContact);

router.get('/unsubscribe', unsubscribeRules, validate, unsubscribeViaGet);
router.post('/unsubscribe', unsubscribeRules, validate, unsubscribeViaPost);

export default router;

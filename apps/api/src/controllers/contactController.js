import { getPool } from '../database/pool.js';
import { ContactRepository } from '../repositories/contactRepository.js';
import { ContactService } from '../services/contactService.js';
import { config } from '../config/index.js';
import { logger } from '../logging/logger.js';

function repo() {
  return new ContactRepository(getPool());
}

function service() {
  return new ContactService(getPool());
}

// ── Public capture ────────────────────────────────────────────────────────────

// Always answers 202 with the same shape, whether the address was new, already
// known, or suppressed. A public endpoint that reported "already subscribed"
// would let anyone test whether a given person is on the list.
export async function captureContact(req, res, next) {
  try {
    const {
      email, firstName, source, sourceDetail,
      consent, utmSource, utmMedium, utmCampaign,
    } = req.body;

    const { delivered } = await service().capture({
      email,
      firstName,
      source,
      sourceDetail,
      utmSource,
      utmMedium,
      utmCampaign,
      consented: consent === true,
      // Recorded as CAN-SPAM evidence of where the opt-in came from. Express is
      // behind nginx in production, so this is the proxied client address.
      consentIp: req.ip,
    });

    res.status(202).json({ success: true, data: { delivered } });
  } catch (err) {
    next(err);
  }
}

// ── Unsubscribe ───────────────────────────────────────────────────────────────

// Unauthenticated by design: the token in the link is the only credential, and
// requiring a login to unsubscribe is exactly what CAN-SPAM forbids.
//
// Both verbs are supported. GET is the footer link a person clicks, and
// redirects to a confirmation page. POST is RFC 8058 one-click, which mailbox
// providers issue on the reader's behalf and which must not redirect.
async function applyUnsubscribe(token) {
  const contact = await service().unsubscribe(token);
  if (!contact) {
    // An unknown token is not reported as an error. It is almost always an
    // expired or truncated link, and the honest outcome for the reader is the
    // same either way: they are not on the list.
    logger.info('unsubscribe_unknown_token');
  }
  return contact;
}

export async function unsubscribeViaGet(req, res, next) {
  try {
    await applyUnsubscribe(req.query.token);
    res.redirect(`${config.app.url}/unsubscribed`);
  } catch (err) {
    next(err);
  }
}

export async function unsubscribeViaPost(req, res, next) {
  try {
    await applyUnsubscribe(req.query.token);
    res.status(204).end();
  } catch (err) {
    next(err);
  }
}

// ── Owner dashboard ───────────────────────────────────────────────────────────

function listFilters(query) {
  return {
    source: query.source || null,
    search: query.search || null,
  };
}

export async function listContacts(req, res, next) {
  try {
    const filters = listFilters(req.query);
    const limit = Number(req.query.limit) || 50;
    const offset = Number(req.query.offset) || 0;

    const [contacts, total] = await Promise.all([
      repo().list({ ...filters, limit, offset }),
      repo().count(filters),
    ]);

    res.json({ success: true, data: { contacts, total, limit, offset } });
  } catch (err) {
    next(err);
  }
}

export async function contactStats(_req, res, next) {
  try {
    const bySource = await repo().countsBySource();
    res.json({ success: true, data: { bySource } });
  } catch (err) {
    next(err);
  }
}

// A value is quoted whenever it contains a delimiter, quote, or newline, and
// embedded quotes are doubled — the minimum required to survive Excel.
function csvCell(value) {
  if (value === null || value === undefined) return '';
  const text = value instanceof Date ? value.toISOString() : String(value);
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

const EXPORT_COLUMNS = [
  ['email', 'Email'],
  ['first_name', 'First name'],
  ['source', 'Source'],
  ['source_detail', 'Source detail'],
  ['utm_source', 'UTM source'],
  ['utm_medium', 'UTM medium'],
  ['utm_campaign', 'UTM campaign'],
  ['consented_at', 'Consented at'],
  ['unsubscribed_at', 'Unsubscribed at'],
  ['bounced_at', 'Bounced at'],
  ['created_at', 'Captured at'],
];

export async function exportContacts(req, res, next) {
  try {
    const rows = await repo().findAllForExport(listFilters(req.query));

    const lines = [
      EXPORT_COLUMNS.map(([, header]) => csvCell(header)).join(','),
      ...rows.map(row => EXPORT_COLUMNS.map(([key]) => csvCell(row[key])).join(',')),
    ];

    const stamp = new Date().toISOString().slice(0, 10);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="atlas-contacts-${stamp}.csv"`);
    res.send(lines.join('\n'));
  } catch (err) {
    next(err);
  }
}

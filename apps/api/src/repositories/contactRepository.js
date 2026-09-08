import crypto from 'crypto';

// Everything the owner dashboard and the sequence engine read. consent_ip is
// held back — it is retained as CAN-SPAM evidence, not as a display field.
const PUBLIC_COLUMNS = `
  id, email, first_name, user_id, source, source_detail,
  utm_source, utm_medium, utm_campaign,
  consented_at, unsubscribe_token, unsubscribed_at, bounced_at,
  created_at, updated_at`;

// What the owner dashboard reads. Identical to PUBLIC_COLUMNS minus
// unsubscribe_token: that token is a bearer credential — anyone holding it can
// unsubscribe the contact without authenticating — and the dashboard has no use
// for it, so it should not be sitting in a browser's memory or network log.
const DASHBOARD_COLUMNS = `
  id, email, first_name, user_id, source, source_detail,
  utm_source, utm_medium, utm_campaign,
  consented_at, unsubscribed_at, bounced_at,
  created_at, updated_at`;

// A contact may be mailed only with an explicit opt-in on record, no
// unsubscribe, and no hard bounce. Kept as one expression so the worker, the
// dashboard counts, and the export cannot drift apart on what "mailable" means.
// `alias` is the table alias at the call site — no interpolated user input.
export function mailableSql(alias = 'contacts') {
  return `${alias}.consented_at IS NOT NULL
      AND ${alias}.unsubscribed_at IS NULL
      AND ${alias}.bounced_at IS NULL`;
}

function newUnsubscribeToken() {
  return crypto.randomBytes(32).toString('hex');
}

export class ContactRepository {
  constructor(pool) {
    this.pool = pool;
  }

  // Capture is idempotent by email: someone who downloads two essay PDFs is one
  // contact, not two. The original source is kept — it records how we first
  // earned the address — but a re-submission refreshes the name and attribution
  // if the earlier capture had none.
  //
  // A previously unsubscribed contact is NOT silently resubscribed. Clearing
  // unsubscribed_at here would let a form fill undo an opt-out, which is the
  // exact thing CAN-SPAM forbids; the owner has to be asked explicitly.
  // `consented` records whether this particular submission carried an explicit
  // marketing opt-in. Consent only ever moves forward: a later capture can
  // grant it to a contact who had none, but a capture without it cannot revoke
  // consent already given — that is what the unsubscribe flow is for.
  async capture({
    email, firstName, source, sourceDetail,
    utmSource, utmMedium, utmCampaign, consented, consentIp,
  }) {
    const { rows } = await this.pool.query(
      `INSERT INTO contacts (
         email, first_name, source, source_detail,
         utm_source, utm_medium, utm_campaign,
         consented_at, consent_ip, unsubscribe_token
       )
       VALUES (
         LOWER($1), $2, $3, $4, $5, $6, $7,
         CASE WHEN $8 THEN NOW() ELSE NULL END, $9, $10
       )
       ON CONFLICT (email) DO UPDATE SET
         first_name    = COALESCE(NULLIF(EXCLUDED.first_name, ''), contacts.first_name),
         source_detail = COALESCE(NULLIF(EXCLUDED.source_detail, ''), contacts.source_detail),
         utm_source    = COALESCE(contacts.utm_source, EXCLUDED.utm_source),
         utm_medium    = COALESCE(contacts.utm_medium, EXCLUDED.utm_medium),
         utm_campaign  = COALESCE(contacts.utm_campaign, EXCLUDED.utm_campaign),
         consented_at  = COALESCE(contacts.consented_at, EXCLUDED.consented_at),
         consent_ip    = COALESCE(contacts.consent_ip, EXCLUDED.consent_ip),
         updated_at    = NOW()
       RETURNING ${PUBLIC_COLUMNS}, (xmax = 0) AS is_new`,
      [
        email, firstName ?? '', source, sourceDetail ?? '',
        utmSource ?? null, utmMedium ?? null, utmCampaign ?? null,
        Boolean(consented), consentIp ?? null, newUnsubscribeToken(),
      ]
    );
    return rows[0];
  }

  async findByEmail(email) {
    const { rows } = await this.pool.query(
      `SELECT ${PUBLIC_COLUMNS} FROM contacts WHERE email = LOWER($1)`,
      [email]
    );
    return rows[0] ?? null;
  }

  async findById(id) {
    const { rows } = await this.pool.query(
      `SELECT ${PUBLIC_COLUMNS} FROM contacts WHERE id = $1`,
      [id]
    );
    return rows[0] ?? null;
  }

  // Unsubscribe is unauthenticated and identified only by the token, so the
  // lookup and the write are one statement — no read-then-write window, and no
  // way to enumerate contacts by guessing ids.
  async unsubscribeByToken(token) {
    const { rows } = await this.pool.query(
      `UPDATE contacts
       SET unsubscribed_at = COALESCE(unsubscribed_at, NOW()), updated_at = NOW()
       WHERE unsubscribe_token = $1
       RETURNING ${PUBLIC_COLUMNS}`,
      [token]
    );
    return rows[0] ?? null;
  }

  async markBounced(email) {
    const { rows } = await this.pool.query(
      `UPDATE contacts
       SET bounced_at = COALESCE(bounced_at, NOW()), updated_at = NOW()
       WHERE email = LOWER($1)
       RETURNING ${PUBLIC_COLUMNS}`,
      [email]
    );
    return rows[0] ?? null;
  }

  // Called when a lead registers, so the dashboard can show that a captured
  // address converted into an account.
  async linkUser(email, userId) {
    const { rows } = await this.pool.query(
      `UPDATE contacts
       SET user_id = $2, updated_at = NOW()
       WHERE email = LOWER($1) AND user_id IS NULL
       RETURNING ${PUBLIC_COLUMNS}`,
      [email, userId]
    );
    return rows[0] ?? null;
  }

  // Sequence exit check. A contact counts as booked whether they booked as a
  // guest under the captured address or as the linked account.
  async hasBookedSince(contactId, since) {
    const { rows } = await this.pool.query(
      `SELECT EXISTS (
         SELECT 1
         FROM appointments a
         JOIN contacts c ON c.id = $1
         WHERE a.created_at >= $2
           AND a.status <> 'cancelled'
           AND (
             LOWER(a.guest_email) = c.email
             OR (c.user_id IS NOT NULL AND a.client_id = c.user_id)
           )
       ) AS booked`,
      [contactId, since]
    );
    return rows[0].booked;
  }

  // ── Owner dashboard ─────────────────────────────────────────────────────────

  // `search` matches email or name; `source` filters to one capture surface.
  // Both are optional, and the SQL is built so a null filter is a no-op rather
  // than a separate query.
  async list({ source = null, search = null, limit = 50, offset = 0 } = {}) {
    const { rows } = await this.pool.query(
      `SELECT ${DASHBOARD_COLUMNS}
       FROM contacts
       WHERE ($1::VARCHAR IS NULL OR source = $1)
         AND ($2::VARCHAR IS NULL OR email ILIKE '%' || $2 || '%'
                                  OR first_name ILIKE '%' || $2 || '%')
       ORDER BY created_at DESC
       LIMIT $3 OFFSET $4`,
      [source, search, limit, offset]
    );
    return rows;
  }

  async count({ source = null, search = null } = {}) {
    const { rows } = await this.pool.query(
      `SELECT COUNT(*)::INT AS total
       FROM contacts
       WHERE ($1::VARCHAR IS NULL OR source = $1)
         AND ($2::VARCHAR IS NULL OR email ILIKE '%' || $2 || '%'
                                  OR first_name ILIKE '%' || $2 || '%')`,
      [source, search]
    );
    return rows[0].total;
  }

  // Export streams every matching row — the dashboard's page size does not
  // apply, because the point of the export is the whole list.
  async findAllForExport({ source = null, search = null } = {}) {
    const { rows } = await this.pool.query(
      `SELECT email, first_name, source, source_detail,
              utm_source, utm_medium, utm_campaign,
              consented_at, unsubscribed_at, bounced_at, created_at
       FROM contacts
       WHERE ($1::VARCHAR IS NULL OR source = $1)
         AND ($2::VARCHAR IS NULL OR email ILIKE '%' || $2 || '%'
                                  OR first_name ILIKE '%' || $2 || '%')
       ORDER BY created_at DESC`,
      [source, search]
    );
    return rows;
  }

  async countsBySource() {
    const { rows } = await this.pool.query(
      `SELECT source,
              COUNT(*)::INT                                        AS total,
              COUNT(*) FILTER (WHERE unsubscribed_at IS NOT NULL)::INT AS unsubscribed,
              COUNT(*) FILTER (WHERE user_id IS NOT NULL)::INT     AS converted
       FROM contacts
       GROUP BY source
       ORDER BY total DESC`
    );
    return rows;
  }
}

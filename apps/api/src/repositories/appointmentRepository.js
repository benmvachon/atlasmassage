export class AppointmentRepository {
  constructor(pool) {
    this.pool = pool;
  }

  async getByDateRange(startDate, endDate, { excludeId = null } = {}) {
    const params = [startDate, endDate];
    const excludeClause = excludeId ? `AND id != $${params.push(excludeId)}` : '';
    const { rows } = await this.pool.query(
      `SELECT therapist_id, bed_id, scheduled_at, duration_minutes
       FROM appointments
       WHERE scheduled_at::date >= $1::date
         AND scheduled_at::date <= $2::date
         AND status NOT IN ('cancelled')
         ${excludeClause}
       ORDER BY scheduled_at`,
      params
    );
    return rows;
  }

  async findById(id) {
    const { rows } = await this.pool.query(
      'SELECT * FROM appointments WHERE id = $1',
      [id]
    );
    return rows[0] ?? null;
  }

  async findGuestAppointment(id, cancelToken) {
    const { rows } = await this.pool.query(
      `SELECT a.id, a.status, a.scheduled_at, a.guest_name, a.cancel_token,
              s.name AS service_name, s.duration_minutes,
              t.first_name AS therapist_first_name, t.last_name AS therapist_last_name
       FROM appointments a
       JOIN services s ON s.id = a.service_id
       JOIN users t    ON t.id = a.therapist_id
       WHERE a.id = $1 AND a.cancel_token = $2 AND a.client_id IS NULL`,
      [id, cancelToken]
    );
    return rows[0] ?? null;
  }

  async findServiceById(id) {
    const { rows } = await this.pool.query(
      'SELECT id, name, price_cents, duration_minutes, is_active FROM services WHERE id = $1',
      [id]
    );
    return rows[0] ?? null;
  }

  async updateStatus(id, status) {
    const { rows: [appt] } = await this.pool.query(
      `UPDATE appointments SET status = $1, updated_at = NOW() WHERE id = $2 RETURNING *`,
      [status, id]
    );
    return appt;
  }

  async setMembership(id, membershipId) {
    const { rows: [appt] } = await this.pool.query(
      `UPDATE appointments SET membership_id = $1, updated_at = NOW() WHERE id = $2 RETURNING *`,
      [membershipId, id]
    );
    return appt;
  }

  async listForOwner({ start, end, therapistId }) {
    const params = [start, end];
    const therapistClause = therapistId
      ? `AND a.therapist_id = $${params.push(therapistId)}`
      : '';

    const { rows: appointments } = await this.pool.query(
      `SELECT
         a.id, a.status, a.scheduled_at, a.duration_minutes, a.notes,
         a.guest_name, a.guest_email, a.guest_phone,
         a.stripe_payment_method_id,
         s.name AS service_name, s.price_cents,
         th.id AS therapist_id,
         th.first_name AS therapist_first_name,
         th.last_name  AS therapist_last_name,
         COALESCE(cl.first_name || ' ' || cl.last_name, a.guest_name) AS client_name,
         COALESCE(cl.email, a.guest_email) AS client_email,
         cl.phone AS client_phone,
         cs.signed_at AS consent_signed_at,
         mb.name AS bed_name,
         pay.id AS payment_id,
         pay.status AS payment_status,
         pay.amount_cents AS payment_amount_cents,
         pay.source AS payment_source,
         pay.in_person_method AS payment_in_person_method
       FROM appointments a
       JOIN services s    ON s.id = a.service_id
       JOIN users th      ON th.id = a.therapist_id
       LEFT JOIN users cl ON cl.id = a.client_id
       LEFT JOIN consent_signatures cs ON cs.id = a.consent_signature_id
       LEFT JOIN massage_beds mb ON mb.id = a.bed_id
       LEFT JOIN LATERAL (
         SELECT id, status, amount_cents, source, in_person_method
         FROM payments
         WHERE appointment_id = a.id AND status = 'succeeded'
         ORDER BY created_at DESC LIMIT 1
       ) pay ON TRUE
       WHERE a.scheduled_at::date >= $1::date
         AND a.scheduled_at::date <= $2::date
         ${therapistClause}
       ORDER BY a.scheduled_at`,
      params
    );

    const { rows: therapists } = await this.pool.query(
      `SELECT u.id, u.first_name, u.last_name
       FROM users u
       JOIN user_roles ur ON ur.user_id = u.id
       JOIN roles r        ON r.id = ur.role_id
       WHERE r.name = 'therapist' AND u.is_active = TRUE
       ORDER BY u.first_name, u.last_name`
    );

    return { appointments, therapists };
  }

  async listForTherapist({ therapistId, month, clientSearch, statusFilter }) {
    const params = [therapistId];
    const conditions = ['a.therapist_id = $1'];

    if (month) {
      // month is YYYY-MM
      const [y, m] = month.split('-');
      const start = `${y}-${m}-01`;
      const end = new Date(Number(y), Number(m), 0).toISOString().slice(0, 10);
      params.push(start, end);
      conditions.push(`a.scheduled_at::date >= $${params.length - 1}::date`);
      conditions.push(`a.scheduled_at::date <= $${params.length}::date`);
    }

    if (clientSearch) {
      params.push(`%${clientSearch}%`);
      const n = params.length;
      conditions.push(
        `(COALESCE(cl.first_name || ' ' || cl.last_name, a.guest_name) ILIKE $${n}
          OR COALESCE(cl.email, a.guest_email) ILIKE $${n})`
      );
    }

    const statusCondition = {
      future:             `a.status IN ('pending','confirmed') AND a.scheduled_at > NOW()`,
      past:               `(a.status IN ('completed','no_show') OR (a.status NOT IN ('cancelled') AND a.scheduled_at < NOW()))`,
      cancelled:          `a.status = 'cancelled'`,
      transfer_requested: `EXISTS (SELECT 1 FROM appointment_transfer_requests tr WHERE tr.appointment_id = a.id AND tr.status = 'pending')`,
    }[statusFilter];

    if (statusCondition) conditions.push(statusCondition);

    const { rows } = await this.pool.query(
      `SELECT
         a.id, a.status, a.scheduled_at, a.duration_minutes, a.notes,
         a.guest_name, a.guest_email, a.guest_phone,
         a.stripe_payment_method_id,
         s.name AS service_name, s.price_cents,
         COALESCE(cl.first_name || ' ' || cl.last_name, a.guest_name) AS client_name,
         COALESCE(cl.email, a.guest_email) AS client_email,
         COALESCE(cl.phone, a.guest_phone) AS client_phone,
         tr.id AS transfer_request_id,
         tr.status AS transfer_status,
         tr.reason AS transfer_reason,
         cs.signed_at AS consent_signed_at,
         EXISTS (SELECT 1 FROM soap_notes sn WHERE sn.appointment_id = a.id) AS has_soap_notes,
         mb.name AS bed_name,
         pay.id AS payment_id,
         pay.status AS payment_status,
         pay.amount_cents AS payment_amount_cents,
         pay.source AS payment_source,
         pay.in_person_method AS payment_in_person_method
       FROM appointments a
       JOIN services s ON s.id = a.service_id
       LEFT JOIN users cl ON cl.id = a.client_id
       LEFT JOIN appointment_transfer_requests tr
         ON tr.appointment_id = a.id AND tr.status = 'pending'
       LEFT JOIN consent_signatures cs ON cs.id = a.consent_signature_id
       LEFT JOIN massage_beds mb ON mb.id = a.bed_id
       LEFT JOIN LATERAL (
         SELECT id, status, amount_cents, source, in_person_method
         FROM payments
         WHERE appointment_id = a.id AND status = 'succeeded'
         ORDER BY created_at DESC LIMIT 1
       ) pay ON TRUE
       WHERE ${conditions.join(' AND ')}
       ORDER BY a.scheduled_at DESC`,
      params
    );
    return rows;
  }

  async getRevenueStats({ start, end }) {
    const [dailyRows, byServiceRows, byTherapistRows, summaryRows, membershipRows] = await Promise.all([
      this.pool.query(
        `SELECT
           DATE(p.created_at AT TIME ZONE 'UTC') AS day,
           COUNT(*)::int                         AS payment_count,
           SUM(p.amount_cents)::bigint           AS total_cents
         FROM payments p
         WHERE p.status = 'succeeded'
           AND p.created_at::date >= $1::date
           AND p.created_at::date <= $2::date
         GROUP BY 1
         ORDER BY 1`,
        [start, end]
      ),
      this.pool.query(
        `SELECT
           s.name               AS service_name,
           COUNT(a.id)::int     AS appointment_count,
           SUM(s.price_cents)::bigint AS total_cents
         FROM appointments a
         JOIN services s ON s.id = a.service_id
         WHERE a.status IN ('confirmed','completed')
           AND a.scheduled_at::date >= $1::date
           AND a.scheduled_at::date <= $2::date
         GROUP BY s.name
         ORDER BY total_cents DESC`,
        [start, end]
      ),
      this.pool.query(
        `SELECT
           th.first_name || ' ' || th.last_name AS therapist_name,
           COUNT(a.id)::int                      AS appointment_count,
           SUM(s.price_cents)::bigint            AS total_cents
         FROM appointments a
         JOIN services s ON s.id = a.service_id
         JOIN users th   ON th.id = a.therapist_id
         WHERE a.status IN ('confirmed','completed')
           AND a.scheduled_at::date >= $1::date
           AND a.scheduled_at::date <= $2::date
         GROUP BY th.id, th.first_name, th.last_name
         ORDER BY total_cents DESC`,
        [start, end]
      ),
      this.pool.query(
        `SELECT
           COUNT(*)::int            AS total_payments,
           SUM(amount_cents)::bigint AS total_cents,
           COUNT(*) FILTER (WHERE status = 'succeeded')::int AS succeeded_count,
           SUM(amount_cents) FILTER (WHERE status = 'succeeded')::bigint AS succeeded_cents,
           COUNT(*) FILTER (WHERE status = 'refunded')::int AS refunded_count,
           SUM(amount_cents) FILTER (WHERE status = 'refunded')::bigint AS refunded_cents
         FROM payments
         WHERE created_at::date >= $1::date
           AND created_at::date <= $2::date`,
        [start, end]
      ),
      this.pool.query(
        `SELECT
           mp.name                AS plan_name,
           COUNT(m.id)::int       AS active_count,
           SUM(mp.price_monthly_cents)::bigint AS monthly_cents
         FROM memberships m
         JOIN membership_plans mp ON mp.id = m.plan_id
         WHERE m.status = 'active'
         GROUP BY mp.name, mp.price_monthly_cents
         ORDER BY monthly_cents DESC`
      ),
    ]);

    return {
      daily:       dailyRows.rows,
      byService:   byServiceRows.rows,
      byTherapist: byTherapistRows.rows,
      summary:     summaryRows.rows[0],
      memberships: membershipRows.rows,
    };
  }

  async getSourceAttributionStats({ start, end, touch = 'first' }) {
    // Choose first-touch (origin) vs last-touch (converting visit) columns.
    const prefix = touch === 'last' ? 'last' : 'first';
    const sourceCol = `${prefix}_utm_source`;
    const mediumCol = `${prefix}_utm_medium`;
    const campaignCol = `${prefix}_utm_campaign`;

    const [bySourceRows, byCampaignRows, summaryRows] = await Promise.all([
      this.pool.query(
        `SELECT
           COALESCE(a.${sourceCol}, 'Direct / Organic') AS source,
           COUNT(a.id)::int           AS appointment_count,
           SUM(s.price_cents)::bigint AS total_cents
         FROM appointments a
         JOIN services s ON s.id = a.service_id
         WHERE a.status IN ('confirmed','completed')
           AND a.scheduled_at::date >= $1::date
           AND a.scheduled_at::date <= $2::date
         GROUP BY 1
         ORDER BY total_cents DESC NULLS LAST`,
        [start, end]
      ),
      this.pool.query(
        `SELECT
           COALESCE(a.${sourceCol}, 'Direct / Organic') AS source,
           a.${mediumCol}             AS medium,
           a.${campaignCol}           AS campaign,
           COUNT(a.id)::int           AS appointment_count,
           SUM(s.price_cents)::bigint AS total_cents
         FROM appointments a
         JOIN services s ON s.id = a.service_id
         WHERE a.status IN ('confirmed','completed')
           AND a.scheduled_at::date >= $1::date
           AND a.scheduled_at::date <= $2::date
         GROUP BY 1, 2, 3
         ORDER BY total_cents DESC NULLS LAST`,
        [start, end]
      ),
      this.pool.query(
        `SELECT
           COUNT(a.id)::int           AS appointment_count,
           SUM(s.price_cents)::bigint AS total_cents
         FROM appointments a
         JOIN services s ON s.id = a.service_id
         WHERE a.status IN ('confirmed','completed')
           AND a.scheduled_at::date >= $1::date
           AND a.scheduled_at::date <= $2::date`,
        [start, end]
      ),
    ]);

    return {
      touch: prefix,
      bySource:   bySourceRows.rows,
      byCampaign: byCampaignRows.rows,
      summary:    summaryRows.rows[0],
    };
  }

  // Daily buckets of attributed bookings, split by the selected touch's source, for the
  // time-series visualization. The frontend pivots {date, source} into a stacked series.
  async getAttributionTimeseries({ start, end, touch = 'first' }) {
    const prefix = touch === 'last' ? 'last' : 'first';
    const sourceCol = `${prefix}_utm_source`;

    const { rows } = await this.pool.query(
      `SELECT
         a.scheduled_at::date::text AS date,
         COALESCE(a.${sourceCol}, 'Direct / Organic') AS source,
         COUNT(a.id)::int               AS appointment_count,
         COALESCE(SUM(s.price_cents), 0)::bigint AS total_cents
       FROM appointments a
       JOIN services s ON s.id = a.service_id
       WHERE a.status IN ('confirmed','completed')
         AND a.scheduled_at::date >= $1::date
         AND a.scheduled_at::date <= $2::date
       GROUP BY 1, 2
       ORDER BY 1 ASC`,
      [start, end]
    );
    return { touch: prefix, series: rows };
  }

  // Keyset-paginated list of individual attributed appointments for the infinite-scroll
  // table. Ordered newest-first by (scheduled_at, id); the cursor is the last row seen.
  async listAttributedAppointments({
    start, end, touch = 'first', source, medium, campaign, status, limit = 25, cursor = null,
  }) {
    const prefix = touch === 'last' ? 'last' : 'first';
    const sourceCol = `${prefix}_utm_source`;
    const mediumCol = `${prefix}_utm_medium`;
    const campaignCol = `${prefix}_utm_campaign`;

    const params = [start, end];
    const where = [
      `a.scheduled_at::date >= $1::date`,
      `a.scheduled_at::date <= $2::date`,
    ];

    if (['confirmed', 'completed', 'cancelled', 'pending'].includes(status)) {
      where.push(`a.status = $${params.push(status)}`);
    } else {
      where.push(`a.status IN ('confirmed','completed')`);
    }

    // 'Direct / Organic' is the synthetic label for NULL source used across the dashboard.
    if (source) {
      where.push(source === 'Direct / Organic'
        ? `a.${sourceCol} IS NULL`
        : `a.${sourceCol} = $${params.push(source)}`);
    }
    if (medium) where.push(`a.${mediumCol} = $${params.push(medium)}`);
    if (campaign) where.push(`a.${campaignCol} = $${params.push(campaign)}`);

    if (cursor?.scheduledAt && cursor?.id) {
      const tsParam = params.push(cursor.scheduledAt);
      const idParam = params.push(cursor.id);
      where.push(`(a.scheduled_at, a.id) < ($${tsParam}::timestamptz, $${idParam}::uuid)`);
    }

    const lim = Math.min(Math.max(parseInt(limit, 10) || 25, 1), 100);
    const limParam = params.push(lim + 1); // fetch one extra row to detect a further page

    const { rows } = await this.pool.query(
      `SELECT
         a.id, a.scheduled_at, a.status, a.duration_minutes,
         s.name AS service_name, s.price_cents,
         COALESCE(cl.first_name || ' ' || cl.last_name, a.guest_name) AS client_name,
         COALESCE(cl.email, a.guest_email) AS client_email,
         th.first_name AS therapist_first_name,
         th.last_name  AS therapist_last_name,
         a.first_utm_source, a.first_utm_medium, a.first_utm_campaign,
         a.last_utm_source, a.last_utm_medium, a.last_utm_campaign
       FROM appointments a
       JOIN services s   ON s.id = a.service_id
       JOIN users th     ON th.id = a.therapist_id
       LEFT JOIN users cl ON cl.id = a.client_id
       WHERE ${where.join(' AND ')}
       ORDER BY a.scheduled_at DESC, a.id DESC
       LIMIT $${limParam}`,
      params
    );

    const hasMore = rows.length > lim;
    const page = hasMore ? rows.slice(0, lim) : rows;
    const last = page[page.length - 1];
    const nextCursor = hasMore && last
      ? {
          scheduledAt: last.scheduled_at instanceof Date
            ? last.scheduled_at.toISOString()
            : last.scheduled_at,
          id: last.id,
        }
      : null;

    return { rows: page, nextCursor };
  }

  async getDashboardStats() {
    const today = new Date().toISOString().slice(0, 10);
    const weekStart = new Date(Date.now() - 6 * 86400000).toISOString().slice(0, 10);
    const monthStart = new Date(new Date().getFullYear(), new Date().getMonth(), 1)
      .toISOString().slice(0, 10);

    const [todayAppts, weekRevenue, monthRevenue, activeMemberships, pendingAppts] = await Promise.all([
      this.pool.query(
        `SELECT COUNT(*)::int AS count FROM appointments
         WHERE scheduled_at::date = $1 AND status NOT IN ('cancelled')`,
        [today]
      ),
      this.pool.query(
        `SELECT COALESCE(SUM(amount_cents),0)::bigint AS cents FROM payments
         WHERE status = 'succeeded' AND created_at::date >= $1`,
        [weekStart]
      ),
      this.pool.query(
        `SELECT COALESCE(SUM(amount_cents),0)::bigint AS cents FROM payments
         WHERE status = 'succeeded' AND created_at::date >= $1`,
        [monthStart]
      ),
      this.pool.query(
        `SELECT COUNT(*)::int AS count FROM memberships WHERE status = 'active'`
      ),
      this.pool.query(
        `SELECT COUNT(*)::int AS count FROM appointments WHERE status = 'pending'`
      ),
    ]);

    return {
      today_appointments:   todayAppts.rows[0].count,
      week_revenue_cents:   weekRevenue.rows[0].cents,
      month_revenue_cents:  monthRevenue.rows[0].cents,
      active_memberships:   activeMemberships.rows[0].count,
      pending_appointments: pendingAppts.rows[0].count,
    };
  }

  async reschedule(id, { scheduledAt, therapistId, bedId }) {
    const params = [id, scheduledAt, therapistId, bedId ?? null];
    const { rows } = await this.pool.query(
      `UPDATE appointments
       SET scheduled_at = $2, therapist_id = $3, bed_id = $4, reminded_at = NULL, updated_at = NOW()
       WHERE id = $1
       RETURNING *`,
      params
    );
    return rows[0] ?? null;
  }

  // ── Google Calendar sync (ADR-0017) ────────────────────────────────────────
  // Selects only what the calendar event shows. Never add intake, notes, or
  // other clinical columns here — this row leaves our system.
  async findForCalendarSync(id) {
    const { rows } = await this.pool.query(
      `SELECT a.id, a.status, a.scheduled_at, a.duration_minutes,
              a.updated_at, a.calendar_synced_at,
              s.name AS service_name,
              th.first_name AS therapist_first_name,
              th.last_name  AS therapist_last_name,
              COALESCE(cl.first_name || ' ' || cl.last_name, a.guest_name) AS client_name,
              COALESCE(cl.phone, a.guest_phone) AS client_phone,
              CASE WHEN a.guest_address_line1 IS NOT NULL
                THEN concat_ws(', ', a.guest_address_line1, a.guest_address_line2, a.guest_city,
                               concat_ws(' ', a.guest_state, a.guest_zip))
                WHEN cl.address_line1 IS NOT NULL
                THEN concat_ws(', ', cl.address_line1, cl.address_line2, cl.city,
                               concat_ws(' ', cl.state, cl.zip))
              END AS location
       FROM appointments a
       JOIN services s    ON s.id = a.service_id
       JOIN users th      ON th.id = a.therapist_id
       LEFT JOIN users cl ON cl.id = a.client_id
       WHERE a.id = $1`,
      [id]
    );
    return rows[0] ?? null;
  }

  // Deliberately does not touch updated_at: `version` is the updated_at value
  // that was pushed, so a concurrent edit still leaves the row out of sync.
  async markCalendarSynced(id, version) {
    await this.pool.query(
      'UPDATE appointments SET calendar_synced_at = $2 WHERE id = $1',
      [id, version]
    );
  }

  async listCalendarUnsynced(limit = 100) {
    const { rows } = await this.pool.query(
      `SELECT id FROM appointments
       WHERE calendar_synced_at IS DISTINCT FROM updated_at
         AND scheduled_at >= NOW() - INTERVAL '1 day'
       ORDER BY scheduled_at
       LIMIT $1`,
      [limit]
    );
    return rows.map(r => r.id);
  }

  async updateStripePaymentMethodId(id, stripePaymentMethodId) {
    const { rows: [appt] } = await this.pool.query(
      `UPDATE appointments SET stripe_payment_method_id = $1, updated_at = NOW() WHERE id = $2 RETURNING *`,
      [stripePaymentMethodId, id]
    );
    return appt;
  }

  async updateStripeCustomerId(id, stripeCustomerId) {
    const { rows: [appt] } = await this.pool.query(
      `UPDATE appointments SET stripe_customer_id = $1, updated_at = NOW() WHERE id = $2 RETURNING *`,
      [stripeCustomerId, id]
    );
    return appt;
  }

  async create({
    clientId, therapistId, serviceId, bedId, scheduledAt, durationMinutes,
    notes, guestName, guestEmail, guestPhone,
    guestAddressLine1, guestAddressLine2, guestCity, guestState, guestZip,
    waiverSignature, consentSignatureId, healthRecordId,
    firstUtmSource, firstUtmMedium, firstUtmCampaign, lastUtmSource, lastUtmMedium, lastUtmCampaign,
  }) {
    const { rows } = await this.pool.query(
      `INSERT INTO appointments
         (client_id, therapist_id, service_id, bed_id, scheduled_at, duration_minutes,
          notes, guest_name, guest_email, guest_phone,
          guest_address_line1, guest_address_line2, guest_city, guest_state, guest_zip,
          waiver_signature, waiver_signed_at, consent_signature_id, health_record_id,
          first_utm_source, first_utm_medium, first_utm_campaign,
          last_utm_source, last_utm_medium, last_utm_campaign)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19,
               $20, $21, $22, $23, $24, $25)
       RETURNING *`,
      [clientId ?? null, therapistId, serviceId, bedId ?? null, scheduledAt, durationMinutes,
       notes ?? null, guestName ?? null, guestEmail ?? null, guestPhone ?? null,
       guestAddressLine1 ?? null, guestAddressLine2 ?? null, guestCity ?? null, guestState ?? null, guestZip ?? null,
       waiverSignature ?? null, waiverSignature ? new Date() : null, consentSignatureId ?? null, healthRecordId ?? null,
       firstUtmSource ?? null, firstUtmMedium ?? null, firstUtmCampaign ?? null,
       lastUtmSource ?? null, lastUtmMedium ?? null, lastUtmCampaign ?? null]
    );
    return rows[0];
  }
}

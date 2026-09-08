import { mailableSql } from './contactRepository.js';

const ENROLLMENT_COLUMNS = `
  id, contact_id, sequence_key, current_step, next_send_at,
  status, exit_reason, created_at, updated_at`;

export class SequenceRepository {
  constructor(pool) {
    this.pool = pool;
  }

  // Enrolling a contact who is already in this sequence is a no-op rather than
  // an error — capture endpoints call this unconditionally, and a repeat form
  // fill must not restart someone's sequence from step 0.
  async enroll({ contactId, sequenceKey, nextSendAt }) {
    const { rows } = await this.pool.query(
      `INSERT INTO sequence_enrollments (contact_id, sequence_key, next_send_at)
       VALUES ($1, $2, $3)
       ON CONFLICT (contact_id, sequence_key) DO NOTHING
       RETURNING ${ENROLLMENT_COLUMNS}`,
      [contactId, sequenceKey, nextSendAt]
    );
    return rows[0] ?? null;
  }

  async findById(id) {
    const { rows } = await this.pool.query(
      `SELECT ${ENROLLMENT_COLUMNS} FROM sequence_enrollments WHERE id = $1`,
      [id]
    );
    return rows[0] ?? null;
  }

  async findByContact(contactId) {
    const { rows } = await this.pool.query(
      `SELECT ${ENROLLMENT_COLUMNS}
       FROM sequence_enrollments
       WHERE contact_id = $1
       ORDER BY created_at ASC`,
      [contactId]
    );
    return rows;
  }

  // Due enrollments joined to the contact the step will be rendered for.
  // Un-mailable contacts are filtered out here rather than only at send time —
  // otherwise they would occupy the batch limit on every tick forever.
  async findDue({ now = new Date(), limit = 100 } = {}) {
    const { rows } = await this.pool.query(
      `SELECT e.id, e.contact_id, e.sequence_key, e.current_step, e.next_send_at,
              e.created_at AS enrolled_at,
              c.email, c.first_name, c.source, c.source_detail, c.unsubscribe_token
       FROM sequence_enrollments e
       JOIN contacts c ON c.id = e.contact_id
       WHERE e.status = 'active'
         AND e.next_send_at <= $1
         AND ${mailableSql('c')}
       ORDER BY e.next_send_at ASC
       LIMIT $2`,
      [now, limit]
    );
    return rows;
  }

  // Atomically reserves one step of one enrollment and advances it.
  //
  // The sequence_sends insert and the enrollment advance commit together,
  // *before* the caller attempts SMTP. That ordering is deliberate: a crash
  // after the commit loses one email, while the reverse ordering would re-send
  // it on the next tick. Losing a marketing email is the cheaper failure.
  //
  // Returns true only for the caller that won the row. A second worker holding
  // a stale current_step finds the row locked, then fails the expectedStep
  // guard, and declines to send.
  async claimStep(enrollmentId, stepKey, expectedStep, next) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      const { rows: locked } = await client.query(
        `SELECT id FROM sequence_enrollments
         WHERE id = $1 AND status = 'active' AND current_step = $2
         FOR UPDATE`,
        [enrollmentId, expectedStep]
      );
      if (locked.length === 0) {
        await client.query('ROLLBACK');
        return false;
      }

      const { rows: reserved } = await client.query(
        `INSERT INTO sequence_sends (enrollment_id, step_key)
         VALUES ($1, $2)
         ON CONFLICT (enrollment_id, step_key) DO NOTHING
         RETURNING enrollment_id`,
        [enrollmentId, stepKey]
      );
      if (reserved.length === 0) {
        await client.query('ROLLBACK');
        return false;
      }

      await client.query(
        `UPDATE sequence_enrollments
         SET current_step = $2, next_send_at = $3, status = $4, updated_at = NOW()
         WHERE id = $1`,
        [enrollmentId, next.step, next.sendAt, next.status]
      );

      await client.query('COMMIT');
      return true;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  // next_send_at is cleared to satisfy the CHECK constraint that only active
  // enrollments carry a scheduled send.
  async exit(enrollmentId, reason) {
    const { rows } = await this.pool.query(
      `UPDATE sequence_enrollments
       SET status = 'exited', exit_reason = $2, next_send_at = NULL, updated_at = NOW()
       WHERE id = $1 AND status = 'active'
       RETURNING ${ENROLLMENT_COLUMNS}`,
      [enrollmentId, reason]
    );
    return rows[0] ?? null;
  }

  // Used when something happens to the person rather than to one sequence —
  // they unsubscribed, hard bounced, or booked.
  async exitAllForContact(contactId, reason) {
    const { rows } = await this.pool.query(
      `UPDATE sequence_enrollments
       SET status = 'exited', exit_reason = $2, next_send_at = NULL, updated_at = NOW()
       WHERE contact_id = $1 AND status = 'active'
       RETURNING ${ENROLLMENT_COLUMNS}`,
      [contactId, reason]
    );
    return rows;
  }

  async findSends(enrollmentId) {
    const { rows } = await this.pool.query(
      `SELECT step_key, sent_at
       FROM sequence_sends
       WHERE enrollment_id = $1
       ORDER BY sent_at ASC`,
      [enrollmentId]
    );
    return rows;
  }
}

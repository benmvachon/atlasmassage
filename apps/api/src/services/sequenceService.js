import { ContactRepository } from '../repositories/contactRepository.js';
import { SequenceRepository } from '../repositories/sequenceRepository.js';
import { BusinessRepository } from '../repositories/businessRepository.js';
import { EssayRepository } from '../repositories/essayRepository.js';
import { SEQUENCES } from '../sequences/introV1.js';
import { renderMarketing, sendMarketing, unsubscribeUrl } from './marketingEmailService.js';
import { config } from '../config/index.js';
import { logger } from '../logging/logger.js';

export const DEFAULT_SEQUENCE = 'intro_v1';

// Marketing sends are held to daytime hours in the business's timezone.
const SEND_WINDOW_START_HOUR = 9;
const SEND_WINDOW_END_HOUR = 19;

// How many enrollments one tick will process. The worker runs hourly, so this
// caps a burst without needing a separate queue.
const BATCH_LIMIT = 100;

function addHours(date, hours) {
  return new Date(new Date(date).getTime() + hours * 60 * 60 * 1000);
}

// Reads the wall-clock hour in a named timezone. Intl does the DST arithmetic,
// which is why this never touches offsets directly.
function hourInTimezone(date, timeZone) {
  const formatted = new Intl.DateTimeFormat('en-US', {
    timeZone, hour: 'numeric', hour12: false,
  }).format(date);
  // Some ICU builds render midnight as "24".
  return Number(formatted) % 24;
}

// Walks forward an hour at a time until the local time is inside the send
// window. Stepping rather than computing an offset keeps this correct across a
// DST boundary, and the 48-iteration ceiling means a bad timezone string can
// never spin.
export function clampToSendWindow(date, timeZone = config.app.timezone) {
  let candidate = new Date(date);
  for (let i = 0; i < 48; i += 1) {
    const hour = hourInTimezone(candidate, timeZone);
    if (hour >= SEND_WINDOW_START_HOUR && hour < SEND_WINDOW_END_HOUR) return candidate;
    candidate = addHours(candidate, 1);
  }
  logger.warn('send_window_clamp_exhausted', { timeZone });
  return candidate;
}

export class SequenceService {
  constructor(pool) {
    this.pool = pool;
    this.contacts = new ContactRepository(pool);
    this.enrollments = new SequenceRepository(pool);
    this.business = new BusinessRepository(pool);
    this.essays = new EssayRepository(pool);
  }

  // Enrolling an already-enrolled contact returns null rather than restarting
  // them — see SequenceRepository.enroll.
  async enroll(contactId, sequenceKey = DEFAULT_SEQUENCE, now = new Date()) {
    const sequence = SEQUENCES[sequenceKey];
    if (!sequence) throw new Error(`Unknown sequence: ${sequenceKey}`);

    const firstStep = sequence.steps[0];
    const nextSendAt = clampToSendWindow(addHours(now, firstStep.delayHours));

    const enrollment = await this.enrollments.enroll({
      contactId, sequenceKey, nextSendAt,
    });
    if (enrollment) {
      logger.info('sequence_enrolled', { contactId, sequenceKey });
    }
    return enrollment;
  }

  // Worker entry point. Never throws for a single bad enrollment — one contact
  // with a broken step must not stop the batch.
  async processDue({ now = new Date() } = {}) {
    const due = await this.enrollments.findDue({ now, limit: BATCH_LIMIT });
    const stats = { due: due.length, sent: 0, skipped: 0, exited: 0, failed: 0 };
    if (due.length === 0) return stats;

    // Loaded once for the whole batch rather than per contact.
    const [business, essays] = await Promise.all([
      this.business.getBusinessContactInfo(),
      this.essays.findPublished(),
    ]);

    for (const row of due) {
      try {
        const result = await this._processOne(row, { business, essays });
        stats[result] += 1;
      } catch (err) {
        stats.failed += 1;
        logger.error('sequence_step_error', {
          enrollmentId: row.id, message: err.message,
        });
      }
    }

    logger.info('sequence_worker_run', stats);
    return stats;
  }

  async _processOne(row, { business, essays }) {
    const sequence = SEQUENCES[row.sequence_key];
    if (!sequence) {
      await this.enrollments.exit(row.id, 'unknown_sequence');
      return 'exited';
    }

    // The exit check that matters most: someone who booked after enrolling must
    // never receive "ready to book your first session?" as a later step. This
    // is re-checked at send time, not only at enrollment, because the booking
    // usually happens mid-sequence.
    if (await this.contacts.hasBookedSince(row.contact_id, row.enrolled_at)) {
      await this.enrollments.exitAllForContact(row.contact_id, 'booked');
      logger.info('sequence_exit_booked', { contactId: row.contact_id });
      return 'exited';
    }

    const step = sequence.steps[row.current_step];
    if (!step) {
      await this.enrollments.exit(row.id, 'no_such_step');
      return 'exited';
    }

    const ctx = {
      contact: row,
      appUrl: config.app.url,
      essays,
      business,
    };

    const next = this._nextState(sequence, row);

    // A step whose subject resolves to null has nothing to say for this contact
    // — the related-essay step does this when there is no second essay to link.
    // It is still claimed so the enrollment advances past it exactly once.
    const subject = step.subject(ctx);
    if (!subject) {
      await this.enrollments.claimStep(row.id, step.key, row.current_step, next);
      return 'skipped';
    }

    const claimed = await this.enrollments.claimStep(
      row.id, step.key, row.current_step, next
    );
    if (!claimed) return 'skipped';

    const unsubUrl = unsubscribeUrl(row.unsubscribe_token);
    const html = renderMarketing({
      title: subject,
      body: step.render(ctx),
      unsubUrl,
      business,
    });

    // The claim above is already committed. A failure here loses one email
    // rather than risking a duplicate on the next tick — the tradeoff recorded
    // in ADR-0015.
    try {
      await sendMarketing({ to: row.email, subject, html, unsubUrl });
      logger.info('sequence_step_sent', {
        enrollmentId: row.id, sequenceKey: row.sequence_key, stepKey: step.key,
      });
      return 'sent';
    } catch (err) {
      logger.error('sequence_send_failed', {
        enrollmentId: row.id, stepKey: step.key, message: err.message,
      });
      return 'failed';
    }
  }

  // Delays are measured from enrollment, so a late worker run does not push the
  // whole remaining schedule back.
  _nextState(sequence, row) {
    const nextIndex = row.current_step + 1;
    const nextStep = sequence.steps[nextIndex];

    if (!nextStep) {
      return { step: nextIndex, sendAt: null, status: 'completed' };
    }
    return {
      step: nextIndex,
      sendAt: clampToSendWindow(addHours(row.enrolled_at, nextStep.delayHours)),
      status: 'active',
    };
  }
}

import { getPool } from '../database/pool.js';
import { NotificationService } from '../services/notificationService.js';
import { SequenceService } from '../services/sequenceService.js';
import { logger } from '../logging/logger.js';

const INTERVAL_MS = 60 * 60 * 1000; // 1 hour

async function runReminders() {
  logger.info('reminder_worker_run');
  const svc = new NotificationService(getPool());
  const sequences = new SequenceService(getPool());

  try {
    await svc.sendPendingReminders();
  } catch (err) {
    logger.error('reminder_worker_error', { message: err.message });
  }
  try {
    await svc.sendPendingPaymentPrompts();
  } catch (err) {
    logger.error('payment_prompt_worker_error', { message: err.message });
  }
  try {
    await svc.sendPendingWeekFollowups();
  } catch (err) {
    logger.error('followup_1w_worker_error', { message: err.message });
  }
  try {
    await svc.sendPendingMonthFollowups();
  } catch (err) {
    logger.error('followup_1m_worker_error', { message: err.message });
  }
  // CRM nurture sequences. Isolated like every other job above so a marketing
  // send failure cannot stop appointment reminders from going out.
  try {
    await sequences.processDue();
  } catch (err) {
    logger.error('sequence_worker_error', { message: err.message });
  }
}

export function startReminderWorker() {
  runReminders(); // run once at startup to catch any missed during downtime
  return setInterval(runReminders, INTERVAL_MS);
}

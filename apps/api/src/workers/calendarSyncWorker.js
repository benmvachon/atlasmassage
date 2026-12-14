import { getPool } from '../database/pool.js';
import { CalendarSyncService, isCalendarSyncEnabled } from '../services/calendarSyncService.js';
import { logger } from '../logging/logger.js';

// Catches every appointment change the request-time sync missed: Google
// outages, Stripe webhook confirmations, therapist transfers, and anything
// else that bumps appointments.updated_at. See ADR-0017.
const INTERVAL_MS = 5 * 60 * 1000;

let running = false;

export async function runCalendarSync() {
  if (running) return;
  running = true;
  try {
    const result = await new CalendarSyncService(getPool()).syncPending();
    if (result.attempted > 0) logger.info('calendar_sync_run', result);
  } catch (err) {
    logger.error('calendar_sync_worker_error', { message: err.message });
  } finally {
    running = false;
  }
}

export function startCalendarSyncWorker() {
  if (!isCalendarSyncEnabled()) {
    logger.info('calendar_sync_disabled');
    return null;
  }
  runCalendarSync();
  return setInterval(runCalendarSync, INTERVAL_MS);
}

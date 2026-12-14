import * as gcal from '@googleapis/calendar';
import { getPool } from '../database/pool.js';
import { AppointmentRepository } from '../repositories/appointmentRepository.js';
import { config } from '../config/index.js';
import { logger } from '../logging/logger.js';

// One-way mirror of bookings into a single Google Calendar. See ADR-0017.
//
// The app is the source of truth: each sync reads the appointment's current
// state and makes Google match it, so syncs are idempotent and safe to retry.
// Edits made directly in Google are overwritten on the next sync.

const SCOPES = ['https://www.googleapis.com/auth/calendar.events'];

// Statuses that should appear on the calendar. Pending bookings (card not yet
// saved) and cancelled ones do not.
const SHOWN_STATUSES = new Set(['confirmed', 'completed', 'no_show']);

export function isCalendarSyncEnabled() {
  return Boolean(config.googleCalendar.calendarId && config.googleCalendar.keyFile);
}

// Google event IDs must be 5–1024 chars of base32hex (0-9, a-v). A UUID with
// the hyphens removed is lowercase hex, which qualifies — so the event ID is
// derived from the appointment ID and we never need to store it.
export function eventIdFor(appointmentId) {
  return appointmentId.replace(/-/g, '').toLowerCase();
}

function httpStatus(err) {
  return Number(err?.response?.status ?? err?.status ?? err?.code) || null;
}

export function buildEvent(appt) {
  const start = new Date(appt.scheduled_at);
  const end = new Date(start.getTime() + appt.duration_minutes * 60_000);
  const prefix = appt.status === 'no_show' ? 'No-show: ' : '';

  // Scheduling details only. No notes, intake, or clinical fields (ADR-0014).
  const description = [
    `Therapist: ${appt.therapist_first_name} ${appt.therapist_last_name}`,
    appt.client_phone ? `Client phone: ${appt.client_phone}` : null,
    `Status: ${appt.status}`,
    '',
    `Manage: ${config.app.url}/owner/appointments`,
    'Created by Atlas Bodywork. Edits made here are overwritten on the next sync.',
  ].filter(line => line !== null).join('\n');

  return {
    id: eventIdFor(appt.id),
    status: 'confirmed', // revives the event if it was previously deleted
    summary: `${prefix}${appt.service_name} — ${appt.client_name ?? 'Client'}`,
    description,
    location: appt.location || undefined,
    start: { dateTime: start.toISOString() },
    end: { dateTime: end.toISOString() },
    extendedProperties: { private: { atlasAppointmentId: appt.id } },
  };
}

let defaultCalendar = null;
function getDefaultCalendar() {
  if (!defaultCalendar) {
    const auth = new gcal.auth.GoogleAuth({ keyFile: config.googleCalendar.keyFile, scopes: SCOPES });
    defaultCalendar = gcal.calendar({ version: 'v3', auth });
  }
  return defaultCalendar;
}

export class CalendarSyncService {
  constructor(pool, { calendar, appointments, calendarId } = {}) {
    this.appointments = appointments ?? new AppointmentRepository(pool);
    this.calendarId = calendarId ?? config.googleCalendar.calendarId;
    this._calendar = calendar ?? null;
  }

  get calendar() {
    return this._calendar ?? getDefaultCalendar();
  }

  async syncAppointment(appointmentId) {
    const appt = await this.appointments.findForCalendarSync(appointmentId);
    if (!appt) return 'missing';

    let result;
    if (SHOWN_STATUSES.has(appt.status)) {
      await this._upsert(appt);
      result = 'upserted';
    } else if (appt.calendar_synced_at) {
      await this._remove(appt);
      result = 'removed';
    } else {
      result = 'skipped'; // never pushed, nothing to remove
    }

    await this.appointments.markCalendarSynced(appt.id, appt.updated_at);
    return result;
  }

  async syncPending(limit = 100) {
    const ids = await this.appointments.listCalendarUnsynced(limit);
    let failed = 0;
    for (const id of ids) {
      try {
        await this.syncAppointment(id);
      } catch (err) {
        failed += 1;
        logger.error('calendar_sync_error', { appointmentId: id, status: httpStatus(err), message: err.message });
      }
    }
    return { attempted: ids.length, failed };
  }

  async _upsert(appt) {
    const requestBody = buildEvent(appt);
    const eventId = requestBody.id;
    const { calendarId } = this;

    // A never-synced appointment almost certainly has no event yet, so try
    // insert first; otherwise try update first. Each falls back to the other.
    const insert = () => this.calendar.events.insert({ calendarId, requestBody });
    const update = () => this.calendar.events.update({ calendarId, eventId, requestBody });
    const [first, fallback, fallbackOn] = appt.calendar_synced_at
      ? [update, insert, 404]
      : [insert, update, 409];

    try {
      await first();
    } catch (err) {
      if (httpStatus(err) !== fallbackOn) throw err;
      await fallback();
    }
  }

  async _remove(appt) {
    try {
      await this.calendar.events.delete({ calendarId: this.calendarId, eventId: eventIdFor(appt.id) });
    } catch (err) {
      if (![404, 410].includes(httpStatus(err))) throw err;
    }
  }
}

// Fire-and-forget sync after a booking change. Never throws: a Google outage
// must not fail a booking. Anything missed is retried by calendarSyncWorker.
export function queueCalendarSync(appointmentId) {
  if (!isCalendarSyncEnabled() || !appointmentId) return;
  new CalendarSyncService(getPool())
    .syncAppointment(appointmentId)
    .catch(err => {
      logger.error('calendar_sync_error', { appointmentId, status: httpStatus(err), message: err.message });
    });
}

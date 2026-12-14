import { jest } from '@jest/globals';

import { config } from '../config/index.js';
import {
  CalendarSyncService,
  buildEvent,
  eventIdFor,
  isCalendarSyncEnabled,
  queueCalendarSync,
} from '../services/calendarSyncService.js';
import { AppointmentRepository } from '../repositories/appointmentRepository.js';

const APPT_ID = 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11';
const EVENT_ID = 'a0eebc999c0b4ef8bb6d6bb9bd380a11';
const UPDATED_AT = new Date('2030-06-01T12:00:00Z');

function makeAppt(overrides = {}) {
  return {
    id: APPT_ID,
    status: 'confirmed',
    scheduled_at: new Date('2030-06-10T15:00:00Z'),
    duration_minutes: 90,
    updated_at: UPDATED_AT,
    calendar_synced_at: null,
    service_name: 'Deep Tissue',
    therapist_first_name: 'Alex',
    therapist_last_name: 'Rivera',
    client_name: 'Jordan Lee',
    client_phone: '555-0100',
    location: '1 Main St, Springfield, IL 62701',
    ...overrides,
  };
}

function httpError(status) {
  return Object.assign(new Error(`HTTP ${status}`), { response: { status } });
}

function makeDeps(appt) {
  const appointments = {
    findForCalendarSync: jest.fn().mockResolvedValue(appt),
    markCalendarSynced: jest.fn().mockResolvedValue(undefined),
    listCalendarUnsynced: jest.fn().mockResolvedValue([]),
  };
  const calendar = {
    events: {
      insert: jest.fn().mockResolvedValue({}),
      update: jest.fn().mockResolvedValue({}),
      delete: jest.fn().mockResolvedValue({}),
    },
  };
  const svc = new CalendarSyncService(null, { appointments, calendar, calendarId: 'cal@group' });
  return { svc, appointments, calendar };
}

describe('eventIdFor', () => {
  it('produces a valid base32hex Google event id from a UUID', () => {
    expect(eventIdFor(APPT_ID)).toBe(EVENT_ID);
    expect(eventIdFor(APPT_ID)).toMatch(/^[0-9a-v]{5,1024}$/);
  });
});

describe('buildEvent', () => {
  it('maps scheduling details and computes the end time', () => {
    const event = buildEvent(makeAppt());
    expect(event).toMatchObject({
      id: EVENT_ID,
      status: 'confirmed',
      summary: 'Deep Tissue — Jordan Lee',
      location: '1 Main St, Springfield, IL 62701',
      start: { dateTime: '2030-06-10T15:00:00.000Z' },
      end: { dateTime: '2030-06-10T16:30:00.000Z' },
      extendedProperties: { private: { atlasAppointmentId: APPT_ID } },
    });
    expect(event.description).toContain('Therapist: Alex Rivera');
    expect(event.description).toContain('Client phone: 555-0100');
  });

  it('labels no-shows and tolerates missing optional fields', () => {
    const event = buildEvent(makeAppt({ status: 'no_show', client_name: null, client_phone: null, location: null }));
    expect(event.summary).toBe('No-show: Deep Tissue — Client');
    expect(event.description).not.toContain('Client phone');
    expect(event.location).toBeUndefined();
  });
});

describe('CalendarSyncService.syncAppointment', () => {
  it('inserts a never-synced confirmed appointment and records the synced version', async () => {
    const { svc, appointments, calendar } = makeDeps(makeAppt());
    expect(await svc.syncAppointment(APPT_ID)).toBe('upserted');
    expect(calendar.events.insert).toHaveBeenCalledWith({
      calendarId: 'cal@group',
      requestBody: expect.objectContaining({ id: EVENT_ID }),
    });
    expect(calendar.events.update).not.toHaveBeenCalled();
    expect(appointments.markCalendarSynced).toHaveBeenCalledWith(APPT_ID, UPDATED_AT);
  });

  it('falls back to update when insert reports the event already exists', async () => {
    const { svc, calendar } = makeDeps(makeAppt());
    calendar.events.insert.mockRejectedValue(httpError(409));
    await svc.syncAppointment(APPT_ID);
    expect(calendar.events.update).toHaveBeenCalledWith(expect.objectContaining({ eventId: EVENT_ID }));
  });

  it('updates a previously synced appointment, inserting if the event is gone', async () => {
    const { svc, calendar } = makeDeps(makeAppt({ status: 'completed', calendar_synced_at: UPDATED_AT }));
    calendar.events.update.mockRejectedValue(httpError(404));
    await svc.syncAppointment(APPT_ID);
    expect(calendar.events.update).toHaveBeenCalled();
    expect(calendar.events.insert).toHaveBeenCalled();
  });

  it('rethrows unexpected Google errors without marking the row synced', async () => {
    const { svc, appointments, calendar } = makeDeps(makeAppt());
    calendar.events.insert.mockRejectedValue(httpError(500));
    await expect(svc.syncAppointment(APPT_ID)).rejects.toThrow('HTTP 500');
    expect(appointments.markCalendarSynced).not.toHaveBeenCalled();
  });

  it('deletes the event when a synced appointment is cancelled', async () => {
    const { svc, calendar } = makeDeps(makeAppt({ status: 'cancelled', calendar_synced_at: UPDATED_AT }));
    expect(await svc.syncAppointment(APPT_ID)).toBe('removed');
    expect(calendar.events.delete).toHaveBeenCalledWith({ calendarId: 'cal@group', eventId: EVENT_ID });
  });

  it('treats an already-deleted event as removed', async () => {
    const { svc, appointments, calendar } = makeDeps(makeAppt({ status: 'cancelled', calendar_synced_at: UPDATED_AT }));
    calendar.events.delete.mockRejectedValue(httpError(410));
    expect(await svc.syncAppointment(APPT_ID)).toBe('removed');
    expect(appointments.markCalendarSynced).toHaveBeenCalled();
  });

  it('propagates other delete failures', async () => {
    const { svc, calendar } = makeDeps(makeAppt({ status: 'cancelled', calendar_synced_at: UPDATED_AT }));
    calendar.events.delete.mockRejectedValue(httpError(403));
    await expect(svc.syncAppointment(APPT_ID)).rejects.toThrow('HTTP 403');
  });

  it('skips the API for never-synced pending or cancelled appointments', async () => {
    const { svc, appointments, calendar } = makeDeps(makeAppt({ status: 'pending' }));
    expect(await svc.syncAppointment(APPT_ID)).toBe('skipped');
    expect(calendar.events.insert).not.toHaveBeenCalled();
    expect(calendar.events.delete).not.toHaveBeenCalled();
    expect(appointments.markCalendarSynced).toHaveBeenCalledWith(APPT_ID, UPDATED_AT);
  });

  it('returns missing for an unknown appointment', async () => {
    const { svc } = makeDeps(null);
    expect(await svc.syncAppointment(APPT_ID)).toBe('missing');
  });
});

describe('CalendarSyncService.syncPending', () => {
  it('syncs each unsynced appointment and counts failures without stopping', async () => {
    const { svc, appointments, calendar } = makeDeps(makeAppt());
    appointments.listCalendarUnsynced.mockResolvedValue(['id-1', 'id-2']);
    calendar.events.insert
      .mockRejectedValueOnce(httpError(503))
      .mockResolvedValueOnce({});
    expect(await svc.syncPending(50)).toEqual({ attempted: 2, failed: 1 });
    expect(appointments.listCalendarUnsynced).toHaveBeenCalledWith(50);
    expect(calendar.events.insert).toHaveBeenCalledTimes(2);
  });
});

describe('configuration gate', () => {
  const original = { ...config.googleCalendar };
  afterEach(() => Object.assign(config.googleCalendar, original));

  it('is disabled unless both the calendar id and key file are set', () => {
    Object.assign(config.googleCalendar, { calendarId: 'cal', keyFile: '' });
    expect(isCalendarSyncEnabled()).toBe(false);
    Object.assign(config.googleCalendar, { calendarId: 'cal', keyFile: '/k.json' });
    expect(isCalendarSyncEnabled()).toBe(true);
  });

  it('queueCalendarSync is a no-op when disabled', () => {
    Object.assign(config.googleCalendar, { calendarId: '', keyFile: '' });
    expect(() => queueCalendarSync(APPT_ID)).not.toThrow();
  });
});

describe('AppointmentRepository calendar sync queries', () => {
  const makePool = rows => ({ query: jest.fn().mockResolvedValue({ rows }) });

  it('findForCalendarSync returns the row or null', async () => {
    const row = makeAppt();
    expect(await new AppointmentRepository(makePool([row])).findForCalendarSync(APPT_ID)).toEqual(row);
    expect(await new AppointmentRepository(makePool([])).findForCalendarSync(APPT_ID)).toBeNull();
  });

  it('findForCalendarSync never selects notes or clinical columns', async () => {
    const pool = makePool([]);
    await new AppointmentRepository(pool).findForCalendarSync(APPT_ID);
    const [sql] = pool.query.mock.calls[0];
    expect(sql).not.toMatch(/notes|health_record|soap/i);
  });

  it('markCalendarSynced stores the version without touching updated_at', async () => {
    const pool = makePool([]);
    await new AppointmentRepository(pool).markCalendarSynced(APPT_ID, UPDATED_AT);
    const [sql, params] = pool.query.mock.calls[0];
    expect(sql).not.toMatch(/updated_at/);
    expect(params).toEqual([APPT_ID, UPDATED_AT]);
  });

  it('listCalendarUnsynced returns ids', async () => {
    const pool = makePool([{ id: 'x' }, { id: 'y' }]);
    expect(await new AppointmentRepository(pool).listCalendarUnsynced(10)).toEqual(['x', 'y']);
    expect(pool.query.mock.calls[0][1]).toEqual([10]);
  });
});

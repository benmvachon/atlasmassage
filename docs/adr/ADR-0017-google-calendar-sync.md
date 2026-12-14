# ADR-0017 — One-way booking sync to Google Calendar

**Status**: Accepted

**Date**: 2026-12-07

## Context

The owner keeps a calendar in a personal Google account, shared with family,
and wants bookings made in the app to appear there automatically: created when
a booking is confirmed, moved when it is rescheduled or transferred, removed
when it is cancelled.

There is one calendar, owned by a personal Gmail account (not Google
Workspace). Nobody needs to edit bookings from Google, and therapists do not
connect their own calendars.

## Decision

### 1. Service account, not OAuth

A Google Cloud **service account** writes to the calendar. The owner shares the
calendar with the service account's email address and grants it "Make changes
to events". The API authenticates with the service account's JSON key
(`GOOGLE_SERVICE_ACCOUNT_KEY_FILE`) and targets `GOOGLE_CALENDAR_ID`. Sync is
off unless both are set.

This avoids a per-user OAuth consent flow, refresh-token storage and Google's
app verification for calendar scopes. The key is scoped by what is shared with
it: it can touch this one calendar and nothing else in the owner's account.

### 2. One-way; the app is the source of truth

Each sync reads the appointment's current row and makes Google match it.
Confirmed, completed and no-show appointments have an event; pending and
cancelled ones do not. Edits made directly in Google are overwritten on the
next sync. Google free/busy is **not** read back into availability.

### 3. Deterministic event IDs

The Google event ID is the appointment UUID with hyphens removed (lowercase hex
is valid base32hex). No event ID is stored, and retries or concurrent syncs
cannot create duplicates: insert falls back to update on 409, update falls back
to insert on 404, and setting `status: 'confirmed'` revives a deleted event.

### 4. Request-time push plus a reconciling sweep

Controllers call `queueCalendarSync(id)` after booking changes. It is
fire-and-forget and never fails a request.

`calendarSyncWorker` runs every 5 minutes and syncs any appointment whose
`calendar_synced_at` differs from `updated_at` (scheduled no earlier than one
day ago). `calendar_synced_at` stores the `updated_at` value that was pushed,
not the time of the push, so an edit made while a push is in flight is still
picked up. This sweep covers paths without an explicit hook (Stripe webhooks,
future code) **as long as they bump `updated_at`**.

### 5. Data minimisation (ADR-0014)

Events contain the service name, client name and phone number, therapist,
address, time and a dashboard link. They never contain appointment notes,
intake answers or SOAP data. `findForCalendarSync()` is the only query that
feeds events, and a test asserts it selects no notes or clinical columns.

## Consequences

### Positive

- No OAuth UI, token storage or Google app review.
- Idempotent and self-healing: a Google outage delays events, but they are not lost.
- Calendar access can be revoked from Google Calendar's sharing settings without
  a deploy.

### Negative / Trade-offs

- Client names, phone numbers and addresses are stored in Google and visible to
  anyone the calendar is shared with. Keep sharing tight.
- Any new code that changes appointments must update `updated_at`, or the
  change reaches Google only through a direct `queueCalendarSync()` call.
- Service accounts on a personal Gmail calendar cannot send invitations, so
  events have no attendees.
- Changes take up to 5 minutes to appear when the request-time push fails.

## Alternatives Considered

| Alternative | Why Rejected |
|-------------|-------------|
| iCal (ICS) feed subscribed in Google | Google re-checks subscribed feeds only every 8–24 hours, which is too slow for a working calendar |
| OAuth with each user's own calendar | Needs a consent flow, encrypted refresh-token storage and Google verification, for one calendar that can simply be shared |
| Two-way sync (read Google busy times into availability) | Not requested; can build on this ADR later by adding the `calendar.freebusy` scope |
| Storing `google_event_id` per appointment | Not needed when event IDs are derived from appointment IDs |

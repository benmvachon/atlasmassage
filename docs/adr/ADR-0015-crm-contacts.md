# ADR-0015: CRM contacts and automated email sequences

**Status:** Accepted
**Date:** 2026-09-07
**Supersedes:** none (extends ADR-0012 marketing attribution)

## Context

Atlas could only reach someone who had already booked. The `users` table requires
`password_hash NOT NULL`, so a person who gives us an email address but no
password cannot be represented at all, and the only automated follow-up was the
pair of post-visit nudges keyed on `appointments.followup_1w_sent_at` /
`followup_1m_sent_at`.

That leaves two gaps. There is nowhere to put a prospective client's address
before they book, and there is no mechanism to send them a sequence of messages
over time — the per-event timestamp columns work for two fixed sends and cannot
express ordering, exits, or a fifth step without a migration each time.

Meanwhile the practice publishes long-form clinical essays (ADR-0013) with
downloadable PDFs. That is a genuine asset for earning an address, and it was
being given away with nothing asked in return.

## Decision

### Contacts are separate from users

A new `contacts` table (migration 057) holds marketing-list members. It is not a
variant of `users` and does not require an account. `contacts.user_id` links the
two when a lead later registers; `AuthService.register` performs that link and
swallows any failure, because bookkeeping must never cost someone their
registration.

Email is stored lowercased by the repository rather than with `citext`, since no
extension is installed in this database. `contactValidators` applies
`normalizeEmail()` exactly as `registerRules` does, so a lead address and the
same address used to register normalize identically and actually match.

### Sequence state in the database, sequence content in code

Migration 058 adds `sequence_enrollments` (where a contact is in a sequence) and
`sequence_sends` (which steps actually went out). Step definitions — delays,
subjects, bodies — live in `apps/api/src/sequences/`.

Copy is edited far more often than the shape of a sequence changes, so keeping it
in code makes edits reviewable, versioned, and testable, and adding a step is not
a migration. Delays are measured from enrollment rather than from the previous
step, so a late worker run does not push the whole remaining schedule back.

Appending a step is safe for contacts already mid-sequence. Inserting one in the
middle is not — anyone past that index skips it — so that requires a new sequence
key (`intro_v2`), not an edit.

### Idempotency: claim before send

`sequence_sends` has a composite primary key on `(enrollment_id, step_key)`.
`SequenceRepository.claimStep` inserts that row and advances `current_step` in
one transaction, committed **before** the SMTP call is attempted.

This ordering is deliberate and it is a real tradeoff. A crash between commit and
send loses one marketing email. The reverse ordering would re-send it on the next
tick. Losing a marketing email is the cheaper failure, and a duplicate is the one
a recipient actually notices.

Two workers racing the same row are handled by the `FOR UPDATE` lock plus an
`expectedStep` guard: the loser finds its step already claimed and declines to
send rather than duplicating.

### Exits are checked at send time

The exit that matters is booking. Someone who books mid-sequence must not later
receive "ready to book your first session?". `ContactRepository.hasBookedSince`
is therefore evaluated before every step, not only at enrollment — the booking
almost always happens partway through. It matches guest bookings on the captured
address and account bookings on the linked `user_id`.

### Consent is explicit, and `consented_at` is nullable

Typing an email into a booking form is not consent to be marketed to. Capturing
that address is legitimate; mailing it is what CAN-SPAM governs. So
`contacts.consented_at` is nullable and a contact without it is visible to the
owner, never enrolled, and never mailed. Consent only moves forward: a later
capture can grant it, but no capture can revoke it — that is what unsubscribe is
for.

The one thing sent without an opt-in is the essay PDF itself, because that is the
specific item the visitor asked for. Fulfilling that request is not the same as
adding someone to a list.

### Unsubscribe is unauthenticated and one-click

`unsubscribe_token` is 32 random bytes from `crypto.randomBytes`, never derived
from the id. `GET /contacts/unsubscribe` serves the human-clicked footer link and
redirects to `/unsubscribed`; `POST` serves RFC 8058 one-click and returns 204
without redirecting. Requiring a login to unsubscribe is exactly what CAN-SPAM
forbids. An unknown token is a no-op rather than an error — it is almost always a
truncated link, and the outcome for the reader is the same either way.

Every marketing message carries `List-Unsubscribe` and `List-Unsubscribe-Post`
headers plus a visible unsubscribe link and the postal address from
`business_contact_info`. These are enforced in `marketingEmailService`, not in
each template, so a new step cannot ship without them.

### Marketing and transactional mail are separated

`emailService.send` now accepts `from` and `headers`. Marketing mail uses
`EMAIL_MARKETING_FROM` when set, falling back to the transactional address.

Production should set it, ideally to a subdomain with its own DKIM key. Spam
complaints against a nurture sequence and the deliverability of booking
confirmations must not share a reputation — the confirmations are the ones that
matter, and they are the ones that would be quietly lost.

### Sends are clamped to daytime hours

The worker ticks hourly, so a 3am signup would otherwise get a 3am welcome.
`clampToSendWindow` walks forward an hour at a time until the local time in
`APP_TIMEZONE` is between 09:00 and 19:00. Stepping rather than computing an
offset keeps it correct across DST, and a 48-iteration ceiling means a bad
timezone string cannot spin.

## Capture surfaces

| Source | Where | Consent |
|---|---|---|
| `essay_pdf` | Under each `/pathology/:slug` essay | Checkbox — the PDF is the ask, the list is separate |
| `abandoned_booking` | Email-field blur in `BookingModal` | Checkbox, unticked |
| `footer` | Site-wide footer | Implicit — signing up is the whole point |
| `out_of_area` | Address rejected outside the travel radius | Implicit |

The essay stays fully public and indexable. Gating it would trade the SEO surface
and the goodwill that make the practice credible for a marginal gain in captures.

`POST /contacts` always answers 202 with the same shape whether the address is
new, known, or suppressed. Reporting "already subscribed" would let anyone test
whether a given person is on the list. It carries its own rate limit (10/hour/IP)
because it is an unauthenticated write that triggers outbound email — without
that it is a way to send mail from the Atlas domain to arbitrary addresses.

## Consequences

- Contacts are never deleted by the owner, only unsubscribed. There is no
  owner-side write path, so the dashboard is read-only plus CSV export.
- The CSV export goes through an authenticated blob fetch, not an `<a href>` —
  the access token is in module state, not a cookie, so a plain navigation would
  arrive unauthenticated.
- `notificationService`'s email shell moved to `emailLayout.js` so marketing mail
  reuses the header and button styling with a different footer. Rendered output
  for transactional mail is unchanged.
- The post-visit `followup_1w` / `followup_1m` sends on `appointments` are left
  alone. They are keyed to an appointment rather than a contact and are arguably
  transactional; folding them into sequences is possible later but was not worth
  the churn now.
- Delivery failures are logged, not retried. If volume grows enough that lost
  sends matter, the fix is a retry column on `sequence_sends` rather than
  reordering the claim.

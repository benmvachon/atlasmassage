import { NotificationRepository } from '../repositories/notificationRepository.js';
import { sendSms } from './smsService.js';
import { send as sendEmail } from './emailService.js';
import { logger } from '../logging/logger.js';
import { config } from '../config/index.js';
import { baseLayout, ctaButton } from './emailLayout.js';

function fmtDate(dt) {
  return new Date(dt).toLocaleDateString('en-US', {
    weekday: 'long', month: 'long', day: 'numeric', year: 'numeric',
    timeZone: 'UTC',
  });
}

function fmtTime(dt) {
  return new Date(dt).toLocaleTimeString('en-US', {
    hour: 'numeric', minute: '2-digit',
    timeZone: 'UTC',
  });
}

// ── Email templates ────────────────────────────────────────────────────────────

function apptCard(appt) {
  return `
    <div style="background:#f6f5f3;border-radius:8px;padding:20px;margin-bottom:24px;border-left:3px solid #af3e4d">
      <div style="margin-bottom:10px"><strong>Service:</strong> ${appt.service_name}</div>
      <div style="margin-bottom:10px"><strong>Therapist:</strong> ${appt.therapist_first_name} ${appt.therapist_last_name}</div>
      <div style="margin-bottom:10px"><strong>Date:</strong> ${fmtDate(appt.scheduled_at)}</div>
      <div><strong>Time:</strong> ${fmtTime(appt.scheduled_at)}</div>
    </div>`;
}

function clientConfirmHtml(name, appt, manageUrl = null) {
  const manageSection = manageUrl
    ? `<p style="margin-top:4px;font-size:14px">
         <a href="${manageUrl}" style="color:#af3e4d;font-weight:600">Cancel or reschedule your appointment</a>
         &mdash; this link works up to 24 hours before your appointment.
       </p>`
    : `<p style="color:#806b6b;font-size:14px">
         Need to cancel or reschedule? Log into your account at least 24 hours in advance.
       </p>`;
  return baseLayout('Booking Confirmed', `
    <p style="margin-bottom:16px">Hi ${name},</p>
    <p style="margin-bottom:24px">Your appointment at Atlas Bodywork is confirmed.</p>
    ${apptCard(appt)}
    ${manageSection}`);
}

function therapistNewBookingHtml(therapistName, clientName, appt) {
  return baseLayout('New Appointment Booked', `
    <p style="margin-bottom:16px">Hi ${therapistName},</p>
    <p style="margin-bottom:24px">A new appointment has been booked with you.</p>
    ${apptCard(appt)}
    <p style="margin-bottom:0"><strong>Client:</strong> ${clientName}</p>`);
}

function reminderHtml(name, appt) {
  return baseLayout('Appointment Reminder', `
    <p style="margin-bottom:16px">Hi ${name},</p>
    <p style="margin-bottom:24px">This is a friendly reminder that you have an appointment tomorrow.</p>
    ${apptCard(appt)}
    <p style="color:#806b6b;font-size:14px">
      Need to cancel? Please let us know as soon as possible.
    </p>`);
}

function feedbackRequestHtml(name, appt) {
  const feedbackUrl = `${config.app.url}/feedback?id=${appt.id}&token=${appt.feedback_token}`;
  return baseLayout('How was your visit?', `
    <p style="margin-bottom:16px">Hi ${name},</p>
    <p style="margin-bottom:24px">We hope you enjoyed your ${appt.service_name} today. Your feedback helps us continue to improve &mdash; we&rsquo;d love to hear how it went.</p>
    ${apptCard(appt)}
    ${ctaButton(feedbackUrl, 'Leave Feedback')}
    <p style="color:#806b6b;font-size:14px;text-align:center">Thank you for choosing Atlas Bodywork!</p>`);
}

function weekFollowupHtml(name, bookingUrl) {
  return baseLayout('Time for another session?', `
    <p style="margin-bottom:16px">Hi ${name},</p>
    <p style="margin-bottom:24px">It&rsquo;s been a week since your last visit at Atlas Bodywork. Regular massage therapy delivers the best results &mdash; we&rsquo;d love to have you back!</p>
    ${ctaButton(bookingUrl, 'Book Your Next Session')}
    <p style="color:#806b6b;font-size:14px;text-align:center">We look forward to seeing you soon.</p>`);
}

function monthFollowupHtml(name, bookingUrl) {
  return baseLayout("It&rsquo;s been a month &mdash; you deserve it", `
    <p style="margin-bottom:16px">Hi ${name},</p>
    <p style="margin-bottom:24px">A month has passed since your last appointment at Atlas Bodywork. Take a moment for yourself &mdash; you&rsquo;ve earned it.</p>
    ${ctaButton(bookingUrl, 'Schedule Your Next Visit')}
    <p style="color:#806b6b;font-size:14px;text-align:center">We look forward to seeing you soon.</p>`);
}

function soapNotesRequestHtml(therapistName, clientName, appt, soapUrl) {
  return baseLayout('SOAP Notes Required', `
    <p style="margin-bottom:16px">Hi ${therapistName},</p>
    <p style="margin-bottom:24px">Please submit your SOAP notes for the session you just completed with <strong>${clientName}</strong>.</p>
    ${apptCard(appt)}
    ${ctaButton(soapUrl, 'Submit SOAP Notes')}
    <p style="color:#806b6b;font-size:14px;text-align:center">
      Timely documentation helps ensure continuity of care and keeps client records up to date.
    </p>`);
}

function therapistReminderHtml(therapistName, clientName, appt) {
  return baseLayout('Appointment Reminder', `
    <p style="margin-bottom:16px">Hi ${therapistName},</p>
    <p style="margin-bottom:24px">You have an appointment tomorrow.</p>
    ${apptCard(appt)}
    <p style="margin-bottom:0"><strong>Client:</strong> ${clientName}</p>`);
}

function paymentPromptHtml(therapistName, clientName, appt, actionUrl) {
  const isNoShow = appt.status === 'no_show';
  const hasCard  = !!appt.stripe_payment_method_id;
  const price    = appt.price_cents ? `$${(appt.price_cents / 100).toFixed(2)}` : null;

  let intro, actionLabel;
  if (isNoShow && hasCard) {
    intro       = `<strong>${clientName}</strong> did not appear for their ${appt.service_name} session. Their card is on file — you can charge the no-show fee directly from your bookings dashboard.`;
    actionLabel = `Charge No-Show Fee${price ? ` (${price})` : ''}`;
  } else if (isNoShow) {
    intro       = `<strong>${clientName}</strong> did not appear for their ${appt.service_name} session. No card is on file, so no automatic charge is possible — please note this in your records.`;
    actionLabel = 'View Appointment';
  } else {
    intro       = `Your ${appt.service_name} session with <strong>${clientName}</strong> has ended. Please record the in-person payment when you&rsquo;re ready.`;
    actionLabel = `Record In-Person Payment${price ? ` (${price})` : ''}`;
  }

  return baseLayout('Payment Action Required', `
    <p style="margin-bottom:16px">Hi ${therapistName},</p>
    <p style="margin-bottom:24px">${intro}</p>
    ${apptCard(appt)}
    ${ctaButton(actionUrl, actionLabel)}
    <p style="color:#806b6b;font-size:13px;text-align:center">
      This link takes you directly to your bookings dashboard where you can complete the action in one click.
    </p>`);
}

// ── SMS templates ──────────────────────────────────────────────────────────────

function confirmSms(name, appt) {
  return `Atlas Bodywork: Hi ${name}, your ${appt.service_name} is confirmed for ${fmtDate(appt.scheduled_at)} at ${fmtTime(appt.scheduled_at)} with ${appt.therapist_first_name} ${appt.therapist_last_name}.`;
}

function reminderSms(name, appt) {
  return `Atlas Bodywork reminder: Hi ${name}, you have a ${appt.service_name} tomorrow at ${fmtTime(appt.scheduled_at)} with ${appt.therapist_first_name} ${appt.therapist_last_name}.`;
}

// ── Service ────────────────────────────────────────────────────────────────────

export class NotificationService {
  constructor(pool) {
    this.repo = new NotificationRepository(pool);
  }

  async sendBookingConfirmation(appointmentId) {
    const appt = await this.repo.findAppointmentWithDetails(appointmentId);
    if (!appt) return;

    const clientName = appt.client_first_name ?? appt.guest_name ?? 'there';
    const clientEmail = appt.client_email ?? appt.guest_email;
    const isGuest = !appt.client_id;

    // ── Notify client / guest ──
    if (clientEmail) {
      const sendClientEmail = isGuest
        ? true
        : (await this.repo.getOrCreatePreferences(appt.client_id)).email_booking_confirm;

      if (sendClientEmail) {
        const manageUrl = isGuest && appt.cancel_token
          ? `${config.app.url}/booking/manage?id=${appt.id}&token=${appt.cancel_token}`
          : null;
        await this._email({
          userId: appt.client_id,
          to: clientEmail,
          subject: 'Your Atlas Bodywork appointment is confirmed',
          html: clientConfirmHtml(clientName, appt, manageUrl),
        });
      }

      if (!isGuest) {
        const prefs = await this.repo.getOrCreatePreferences(appt.client_id);
        if (prefs.sms_booking_confirm && appt.client_phone) {
          await this._sms({
            userId: appt.client_id,
            to: appt.client_phone,
            body: confirmSms(clientName, appt),
          });
        }
      }
    }

    // ── Notify therapist ──
    const therapistPrefs = await this.repo.getOrCreatePreferences(appt.therapist_user_id);
    if (therapistPrefs.email_booking_confirm && appt.therapist_email) {
      await this._email({
        userId: appt.therapist_user_id,
        to: appt.therapist_email,
        subject: `New booking: ${appt.service_name} on ${fmtDate(appt.scheduled_at)}`,
        html: therapistNewBookingHtml(
          appt.therapist_first_name,
          clientName,
          appt
        ),
      });
    }
  }

  async sendSoapNotesRequest(appointmentId) {
    const appt = await this.repo.findAppointmentWithDetails(appointmentId);
    if (!appt || !appt.therapist_email) return;

    const clientName = appt.client_first_name ?? appt.guest_name ?? 'your client';
    const soapUrl = `${config.app.url}/therapist/bookings?appt=${appt.id}&token=${appt.soap_token}`;

    await this._email({
      userId: appt.therapist_user_id,
      to: appt.therapist_email,
      subject: `SOAP notes required: ${clientName} — ${appt.service_name}`,
      html: soapNotesRequestHtml(appt.therapist_first_name, clientName, appt, soapUrl),
    });
  }

  async sendFeedbackRequest(appointmentId) {
    const appt = await this.repo.findAppointmentWithDetails(appointmentId);
    if (!appt) return;

    const clientName = appt.client_first_name ?? appt.guest_name ?? 'there';
    const clientEmail = appt.client_email ?? appt.guest_email;
    if (!clientEmail) return;

    const shouldSend = appt.client_id
      ? (await this.repo.getOrCreatePreferences(appt.client_id)).email_appointment_remind
      : true;

    if (shouldSend) {
      await this._email({
        userId: appt.client_id,
        to: clientEmail,
        subject: 'How was your Atlas Bodywork visit?',
        html: feedbackRequestHtml(clientName, appt),
      });
    }
    await this.repo.markFeedbackSent(appointmentId);
  }

  async sendPendingReminders() {
    const appointments = await this.repo.findAppointmentsNeedingReminders();
    logger.info('reminder_worker_found', { count: appointments.length });

    for (const appt of appointments) {
      try {
        await this._sendReminder(appt);
        await this.repo.markReminded(appt.id);
      } catch (err) {
        logger.error('reminder_send_error', { appointmentId: appt.id, message: err.message });
      }
    }
  }

  async _sendReminder(appt) {
    const clientName = appt.client_first_name ?? appt.guest_name ?? 'there';
    const clientEmail = appt.client_email ?? appt.guest_email;
    const isGuest = !appt.client_id;

    // ── Remind client / guest ──
    if (clientEmail) {
      const sendClientEmail = isGuest
        ? true
        : (await this.repo.getOrCreatePreferences(appt.client_id)).email_appointment_remind;

      if (sendClientEmail) {
        await this._email({
          userId: appt.client_id,
          to: clientEmail,
          subject: 'Appointment reminder — Atlas Bodywork',
          html: reminderHtml(clientName, appt),
        });
      }

      if (!isGuest) {
        const prefs = await this.repo.getOrCreatePreferences(appt.client_id);
        if (prefs.sms_appointment_remind && appt.client_phone) {
          await this._sms({
            userId: appt.client_id,
            to: appt.client_phone,
            body: reminderSms(clientName, appt),
          });
        }
      }
    }

    // ── Remind therapist ──
    const therapistPrefs = await this.repo.getOrCreatePreferences(appt.therapist_user_id);
    if (therapistPrefs.email_appointment_remind && appt.therapist_email) {
      await this._email({
        userId: appt.therapist_user_id,
        to: appt.therapist_email,
        subject: `Reminder: appointment tomorrow at ${fmtTime(appt.scheduled_at)}`,
        html: therapistReminderHtml(
          appt.therapist_first_name,
          appt.client_first_name ?? appt.guest_name ?? 'Guest',
          appt
        ),
      });
    }

    if (therapistPrefs.sms_appointment_remind && appt.therapist_phone) {
      await this._sms({
        userId: appt.therapist_user_id,
        to: appt.therapist_phone,
        body: reminderSms(appt.therapist_first_name, appt),
      });
    }
  }

  async sendPendingFeedbackRequests() {
    const appointments = await this.repo.findAppointmentsNeedingFeedback();
    logger.info('feedback_worker_found', { count: appointments.length });

    for (const appt of appointments) {
      try {
        const clientName = appt.client_first_name ?? appt.guest_name ?? 'there';
        const clientEmail = appt.client_email ?? appt.guest_email;
        if (!clientEmail) continue;

        const shouldSend = appt.client_id
          ? (await this.repo.getOrCreatePreferences(appt.client_id)).email_appointment_remind
          : true;

        if (shouldSend) {
          await this._email({
            userId: appt.client_id,
            to: clientEmail,
            subject: 'How was your Atlas Bodywork visit?',
            html: feedbackRequestHtml(clientName, appt),
          });
        }
        await this.repo.markFeedbackSent(appt.id);
      } catch (err) {
        logger.error('feedback_send_error', { appointmentId: appt.id, message: err.message });
      }
    }
  }

  async sendPendingPaymentPrompts() {
    const appointments = await this.repo.findAppointmentsNeedingPaymentPrompt();
    logger.info('payment_prompt_worker_found', { count: appointments.length });

    for (const appt of appointments) {
      try {
        const actionUrl = `${config.app.url}/therapist/bookings?appt=${appt.id}`;
        const clientName = appt.client_first_name ?? appt.guest_name ?? 'your client';
        await this._email({
          userId: appt.therapist_user_id,
          to: appt.therapist_email,
          subject: appt.status === 'no_show'
            ? `No-show: ${clientName} — ${appt.service_name}`
            : `Please record payment: ${clientName} — ${appt.service_name}`,
          html: paymentPromptHtml(appt.therapist_first_name, clientName, appt, actionUrl),
        });
        await this.repo.markPaymentPromptSent(appt.id);
      } catch (err) {
        logger.error('payment_prompt_send_error', { appointmentId: appt.id, message: err.message });
      }
    }
  }

  async sendPendingWeekFollowups() {
    const appointments = await this.repo.findAppointmentsNeedingWeekFollowup();
    logger.info('followup_1w_worker_found', { count: appointments.length });

    for (const appt of appointments) {
      try {
        await this._sendFollowup(appt, 'week');
        await this.repo.markFollowup1wSent(appt.id);
      } catch (err) {
        logger.error('followup_1w_send_error', { appointmentId: appt.id, message: err.message });
      }
    }
  }

  async sendPendingMonthFollowups() {
    const appointments = await this.repo.findAppointmentsNeedingMonthFollowup();
    logger.info('followup_1m_worker_found', { count: appointments.length });

    for (const appt of appointments) {
      try {
        await this._sendFollowup(appt, 'month');
        await this.repo.markFollowup1mSent(appt.id);
      } catch (err) {
        logger.error('followup_1m_send_error', { appointmentId: appt.id, message: err.message });
      }
    }
  }

  async _sendFollowup(appt, period) {
    const clientEmail = appt.client_email;
    if (!clientEmail) return;

    const prefs = await this.repo.getOrCreatePreferences(appt.client_id);
    if (!prefs.email_appointment_remind) return;

    const clientName = appt.client_first_name ?? 'there';
    const bookingUrl = `${config.app.url}/booking`;

    await this._email({
      userId: appt.client_id,
      to: clientEmail,
      subject: period === 'week'
        ? 'Time for another session at Atlas Bodywork?'
        : "It's been a month — book your next Atlas Bodywork visit",
      html: period === 'week'
        ? weekFollowupHtml(clientName, bookingUrl)
        : monthFollowupHtml(clientName, bookingUrl),
    });
  }

  async _email({ userId, to, subject, html }) {
    try {
      await sendEmail({ to, subject, html });
      if (userId) {
        await this.repo.logNotification({ userId, channel: 'email', subject, body: subject, status: 'sent' });
      }
    } catch (err) {
      logger.error('notification_email_error', { to, message: err.message });
      if (userId) {
        await this.repo.logNotification({
          userId, channel: 'email', subject, body: subject,
          status: 'failed', errorMessage: err.message,
        });
      }
    }
  }

  async _sms({ userId, to, body }) {
    try {
      await sendSms({ to, body });
      if (userId) {
        await this.repo.logNotification({ userId, channel: 'sms', body, status: 'sent' });
      }
    } catch (err) {
      logger.error('notification_sms_error', { to, message: err.message });
      if (userId) {
        await this.repo.logNotification({
          userId, channel: 'sms', body,
          status: 'failed', errorMessage: err.message,
        });
      }
    }
  }
}

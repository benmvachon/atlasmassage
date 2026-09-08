import { config } from '../config/index.js';
import { baseLayout } from './emailLayout.js';
import { send as sendEmail } from './emailService.js';

// Marketing mail is legally distinct from the appointment mail in
// notificationService: CAN-SPAM requires a working unsubscribe mechanism and a
// physical mailing address in every commercial message. Both are enforced here
// rather than left to each template, so a new sequence step cannot ship without
// them. See docs/adr/ADR-0015-crm-contacts.md.

// Points at the API rather than a web page on purpose. RFC 8058 one-click
// requires a URL a mailbox provider can POST to and have the unsubscribe take
// effect with no further interaction, and the same URL serves the human-clicked
// footer link over GET (which then redirects to a confirmation page).
export function unsubscribeUrl(token) {
  return `${config.app.url}/api/${config.apiVersion}/contacts/unsubscribe?token=${token}`;
}

function postalAddress(business) {
  if (!business) return '';
  const street = [business.address_line1, business.address_line2]
    .filter(Boolean)
    .join(', ');
  const region = [business.city, business.state].filter(Boolean).join(', ');
  return [street, region, business.zip].filter(Boolean).join(' · ');
}

function marketingFooter(unsubUrl, business) {
  const address = postalAddress(business);
  return `
    <p style="color:#806b6b;font-size:12px;font-family:Georgia,'Times New Roman',serif;margin:0 0 8px">
      You are receiving this because you gave us your email at Atlas Bodywork.
      <a href="${unsubUrl}" style="color:#806b6b">Unsubscribe</a>.
    </p>
    ${address
      ? `<p style="color:#806b6b;font-size:12px;font-family:Georgia,'Times New Roman',serif;margin:0">${address}</p>`
      : ''}`;
}

export function renderMarketing({ title, body, unsubUrl, business }) {
  return baseLayout(title, body, marketingFooter(unsubUrl, business));
}

// List-Unsubscribe (RFC 8058) is what makes Gmail and Outlook render their own
// one-click unsubscribe control. Mailbox providers weight its presence heavily
// for bulk senders, and its absence pushes mail toward spam.
//
// `from` falls back to the transactional address when EMAIL_MARKETING_FROM is
// unset, but production should set it: complaints against a sequence must not
// be able to damage delivery of booking confirmations.
export async function sendMarketing({ to, subject, html, unsubUrl }) {
  await sendEmail({
    to,
    subject,
    html,
    from: config.email.marketingFrom || undefined,
    headers: {
      'List-Unsubscribe': `<${unsubUrl}>`,
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    },
  });
}

import { ContactRepository } from '../repositories/contactRepository.js';
import { SequenceRepository } from '../repositories/sequenceRepository.js';
import { BusinessRepository } from '../repositories/businessRepository.js';
import { EssayRepository } from '../repositories/essayRepository.js';
import { SequenceService, DEFAULT_SEQUENCE } from './sequenceService.js';
import { ctaButton } from './emailLayout.js';
import { renderMarketing, sendMarketing, unsubscribeUrl } from './marketingEmailService.js';
import { config } from '../config/index.js';
import { logger } from '../logging/logger.js';

export class ContactService {
  constructor(pool) {
    this.pool = pool;
    this.contacts = new ContactRepository(pool);
    this.enrollments = new SequenceRepository(pool);
    this.business = new BusinessRepository(pool);
    this.essays = new EssayRepository(pool);
    this.sequences = new SequenceService(pool);
  }

  // Every capture surface funnels through here. Returns the contact plus what
  // actually happened, so the controller can respond honestly without leaking
  // whether the address was already on the list.
  async capture({
    email, firstName, source, sourceDetail,
    utmSource, utmMedium, utmCampaign, consented, consentIp,
  }) {
    const contact = await this.contacts.capture({
      email, firstName, source, sourceDetail,
      utmSource, utmMedium, utmCampaign, consented, consentIp,
    });

    // An unsubscribed or hard-bounced contact is sent nothing at all — not even
    // the PDF they just asked for, which would still be a message to someone
    // who has opted out or whose address is dead.
    if (contact.unsubscribed_at || contact.bounced_at) {
      logger.info('contact_capture_suppressed', {
        source, reason: contact.unsubscribed_at ? 'unsubscribed' : 'bounced',
      });
      return { contact, enrolled: false, delivered: false };
    }

    // The PDF is the thing the visitor actually asked for, so it goes out now
    // rather than waiting on the hourly worker — and it goes out whether or not
    // they also opted into the ongoing sequence. Fulfilling the request they
    // made is not the same as adding them to a list.
    let delivered = false;
    if (source === 'essay_pdf' && sourceDetail) {
      delivered = await this._deliverEssayPdf(contact, sourceDetail);
    }

    // Enrollment requires an explicit opt-in on record. An address typed into a
    // booking form the visitor then abandoned is captured for the owner to see,
    // but is not marketed to without the checkbox.
    if (!contact.consented_at) {
      return { contact, enrolled: false, delivered };
    }

    const enrollment = await this.sequences.enroll(contact.id, DEFAULT_SEQUENCE);
    return { contact, enrolled: Boolean(enrollment), delivered };
  }

  // Unsubscribe is terminal: the flag on the contact stops future captures from
  // mailing them, and every active enrollment is exited so the worker stops
  // considering them at all.
  async unsubscribe(token) {
    const contact = await this.contacts.unsubscribeByToken(token);
    if (!contact) return null;

    await this.enrollments.exitAllForContact(contact.id, 'unsubscribed');
    logger.info('contact_unsubscribed', { contactId: contact.id });
    return contact;
  }

  // Called on registration so a captured lead who becomes a client is visible
  // as a conversion in the dashboard.
  async linkUser(email, userId) {
    try {
      return await this.contacts.linkUser(email, userId);
    } catch (err) {
      // Linking is bookkeeping — never fail a registration over it.
      logger.warn('contact_link_user_failed', { userId, message: err.message });
      return null;
    }
  }

  async _deliverEssayPdf(contact, slug) {
    const essay = await this.essays.findPublishedBySlug(slug);
    if (!essay?.pdf_path) {
      logger.warn('contact_pdf_delivery_no_essay', { slug });
      return false;
    }

    const business = await this.business.getBusinessContactInfo();
    const unsubUrl = unsubscribeUrl(contact.unsubscribe_token);
    const downloadUrl = `${config.app.url}/api/${config.apiVersion}/essays/${essay.slug}/pdf`;
    const greeting = contact.first_name ? `Hi ${contact.first_name},` : 'Hi there,';

    const html = renderMarketing({
      title: essay.title,
      body: `
        <p style="margin:0 0 16px;line-height:1.6">${greeting}</p>
        <p style="margin:0 0 16px;line-height:1.6">Here is the PDF you asked for.</p>
        ${ctaButton(downloadUrl, 'Download the PDF')}
        <p style="margin:0 0 16px;line-height:1.6">
          You can also read it on the site any time at
          <a href="${config.app.url}/pathology/${essay.slug}" style="color:#af3e4d">${config.app.url}/pathology/${essay.slug}</a>.
        </p>
        <p style="margin:24px 0 0">— Ben</p>
        <p style="color:#806b6b;font-size:13px;margin:4px 0 0">Ben Vachon, LMT · Atlas Bodywork</p>`,
      unsubUrl,
      business,
    });

    try {
      await sendMarketing({
        to: contact.email,
        subject: `Your copy: ${essay.title}`,
        html,
        unsubUrl,
      });
      return true;
    } catch (err) {
      logger.error('contact_pdf_delivery_failed', {
        contactId: contact.id, slug, message: err.message,
      });
      return false;
    }
  }
}

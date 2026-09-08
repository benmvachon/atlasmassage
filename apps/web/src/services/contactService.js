import { api } from './api.js';
import { getAttribution } from './attribution.js';

// CRM lead capture. Every surface funnels through `capture` so attribution and
// the consent flag are attached the same way each time.
//
// The API answers 202 for a new address, a known one, and a suppressed one
// alike, so callers cannot tell which happened — and neither can anyone probing
// the endpoint to learn whether a given person is on the list.
export const contactService = {
  capture: ({ email, firstName, source, sourceDetail, consent }) => {
    const attribution = getAttribution();
    return api.post('/contacts', {
      email,
      firstName,
      source,
      sourceDetail,
      consent,
      // First-touch is the right attribution for a lead: it records where the
      // person originally found Atlas, which is the question the CRM is asking.
      utmSource: attribution.firstUtmSource,
      utmMedium: attribution.firstUtmMedium,
      utmCampaign: attribution.firstUtmCampaign,
    }).then(r => r.data);
  },
};

export const CONTACT_SOURCES = {
  ESSAY_PDF: 'essay_pdf',
  ABANDONED_BOOKING: 'abandoned_booking',
  FOOTER: 'footer',
  OUT_OF_AREA: 'out_of_area',
};

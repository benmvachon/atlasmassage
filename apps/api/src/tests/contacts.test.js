import { jest } from '@jest/globals';

// Closure-captured repository mocks — see feedback_jest_esm_mocking: setting the
// implementation in the factory keeps it alive across mockReset of the methods.
const contactRepo = {
  capture: jest.fn(),
  findByEmail: jest.fn(),
  findById: jest.fn(),
  unsubscribeByToken: jest.fn(),
  markBounced: jest.fn(),
  linkUser: jest.fn(),
  hasBookedSince: jest.fn(),
  list: jest.fn(),
  count: jest.fn(),
  findAllForExport: jest.fn(),
  countsBySource: jest.fn(),
};

const sequenceRepo = {
  enroll: jest.fn(),
  findById: jest.fn(),
  findByContact: jest.fn(),
  findDue: jest.fn(),
  claimStep: jest.fn(),
  exit: jest.fn(),
  exitAllForContact: jest.fn(),
  findSends: jest.fn(),
};

const businessRepo = { getBusinessContactInfo: jest.fn() };
const essayRepo = { findPublished: jest.fn(), findPublishedBySlug: jest.fn() };

const mockSend = jest.fn().mockResolvedValue(undefined);

await jest.unstable_mockModule('../database/pool.js', () => ({
  getPool: jest.fn(() => ({})),
  closePool: jest.fn(),
}));

// mailableSql is a real export consumed by sequenceRepository, so the mock has
// to provide it too or the import graph breaks.
await jest.unstable_mockModule('../repositories/contactRepository.js', () => ({
  ContactRepository: jest.fn(() => contactRepo),
  mailableSql: (alias = 'contacts') => `${alias}.consented_at IS NOT NULL`,
}));
await jest.unstable_mockModule('../repositories/sequenceRepository.js', () => ({
  SequenceRepository: jest.fn(() => sequenceRepo),
}));
await jest.unstable_mockModule('../repositories/businessRepository.js', () => ({
  BusinessRepository: jest.fn(() => businessRepo),
}));
await jest.unstable_mockModule('../repositories/essayRepository.js', () => ({
  EssayRepository: jest.fn(() => essayRepo),
}));
await jest.unstable_mockModule('../services/emailService.js', () => ({
  send: mockSend,
  sendGiftCardEmail: jest.fn(),
  sendPasswordResetEmail: jest.fn(),
}));

const { default: request } = await import('supertest');
const { default: app } = await import('../app.js');
const { issueAccessToken } = await import('../services/tokenService.js');

const ownerBearer = () => `Bearer ${issueAccessToken({ id: 'owner-uuid', roles: ['owner'] })}`;
const clientBearer = () => `Bearer ${issueAccessToken({ id: 'client-uuid', roles: ['client'] })}`;

const CONTACT_ID = 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11';
const TOKEN = 'a'.repeat(64);

const contact = (over = {}) => ({
  id: CONTACT_ID,
  email: 'reader@example.com',
  first_name: 'Reader',
  user_id: null,
  source: 'essay_pdf',
  source_detail: 'low-back-pain',
  utm_source: null,
  utm_medium: null,
  utm_campaign: null,
  consented_at: new Date('2026-09-01T12:00:00Z'),
  unsubscribe_token: TOKEN,
  unsubscribed_at: null,
  bounced_at: null,
  created_at: new Date('2026-09-01T12:00:00Z'),
  updated_at: new Date('2026-09-01T12:00:00Z'),
  is_new: true,
  ...over,
});

const validCapture = (over = {}) => ({
  email: 'reader@example.com',
  firstName: 'Reader',
  source: 'footer',
  consent: true,
  ...over,
});

beforeEach(() => {
  [contactRepo, sequenceRepo, businessRepo, essayRepo]
    .forEach(repo => Object.values(repo).forEach(fn => fn.mockReset()));
  mockSend.mockClear().mockResolvedValue(undefined);

  contactRepo.capture.mockResolvedValue(contact());
  sequenceRepo.enroll.mockResolvedValue({ id: 'enr-1' });
  sequenceRepo.exitAllForContact.mockResolvedValue([]);
  businessRepo.getBusinessContactInfo.mockResolvedValue({
    address_line1: '123 Boylston Street', address_line2: '',
    city: 'Boston', state: 'MA', zip: '02116',
  });
});

// ── Capture ───────────────────────────────────────────────────────────────────

describe('POST /api/v1/contacts', () => {
  it('captures a footer signup and enrolls it', async () => {
    const res = await request(app).post('/api/v1/contacts').send(validCapture());

    expect(res.status).toBe(202);
    expect(contactRepo.capture).toHaveBeenCalledWith(
      expect.objectContaining({ source: 'footer', consented: true })
    );
    expect(sequenceRepo.enroll).toHaveBeenCalledWith(
      expect.objectContaining({ contactId: CONTACT_ID, sequenceKey: 'intro_v1' })
    );
  });

  it('requires no authentication', async () => {
    const res = await request(app).post('/api/v1/contacts').send(validCapture());
    expect(res.status).toBe(202);
  });

  it('rejects an unrecognized source', async () => {
    const res = await request(app)
      .post('/api/v1/contacts')
      .send(validCapture({ source: 'somewhere_else' }));

    expect(res.status).toBe(422);
    expect(contactRepo.capture).not.toHaveBeenCalled();
  });

  it('rejects a malformed email', async () => {
    const res = await request(app)
      .post('/api/v1/contacts')
      .send(validCapture({ email: 'not-an-email' }));

    expect(res.status).toBe(422);
  });

  it('requires consent to be sent explicitly', async () => {
    const { consent, ...withoutConsent } = validCapture();
    const res = await request(app).post('/api/v1/contacts').send(withoutConsent);

    expect(res.status).toBe(422);
  });

  // The consent rule that matters: an address typed into a booking form is
  // recorded, but never enrolled without the checkbox.
  it('captures without consent but does not enroll', async () => {
    contactRepo.capture.mockResolvedValue(contact({ consented_at: null }));

    const res = await request(app)
      .post('/api/v1/contacts')
      .send(validCapture({ source: 'abandoned_booking', consent: false }));

    expect(res.status).toBe(202);
    expect(contactRepo.capture).toHaveBeenCalledWith(
      expect.objectContaining({ consented: false })
    );
    expect(sequenceRepo.enroll).not.toHaveBeenCalled();
  });

  it('sends nothing to a contact who already unsubscribed', async () => {
    contactRepo.capture.mockResolvedValue(
      contact({ unsubscribed_at: new Date('2026-08-01T00:00:00Z') })
    );

    const res = await request(app).post('/api/v1/contacts').send(validCapture());

    expect(res.status).toBe(202);
    expect(mockSend).not.toHaveBeenCalled();
    expect(sequenceRepo.enroll).not.toHaveBeenCalled();
  });

  it('emails the PDF immediately for an essay capture', async () => {
    essayRepo.findPublishedBySlug.mockResolvedValue({
      slug: 'low-back-pain', title: 'LOW BACK PAIN', pdf_path: '/essays/pdfs/lbp.pdf',
    });

    const res = await request(app).post('/api/v1/contacts').send(validCapture({
      source: 'essay_pdf', sourceDetail: 'low-back-pain',
    }));

    expect(res.status).toBe(202);
    expect(res.body.data.delivered).toBe(true);
    expect(mockSend).toHaveBeenCalledWith(expect.objectContaining({
      to: 'reader@example.com',
      subject: expect.stringContaining('LOW BACK PAIN'),
    }));
  });

  it('carries the List-Unsubscribe headers on marketing mail', async () => {
    essayRepo.findPublishedBySlug.mockResolvedValue({
      slug: 'low-back-pain', title: 'LOW BACK PAIN', pdf_path: '/essays/pdfs/lbp.pdf',
    });

    await request(app).post('/api/v1/contacts').send(validCapture({
      source: 'essay_pdf', sourceDetail: 'low-back-pain',
    }));

    const { headers, html } = mockSend.mock.calls[0][0];
    expect(headers['List-Unsubscribe']).toContain(TOKEN);
    expect(headers['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');
    // CAN-SPAM: a physical mailing address in every commercial message.
    expect(html).toContain('123 Boylston Street');
    expect(html).toContain('Unsubscribe');
  });

  it('still enrolls when the PDF cannot be delivered', async () => {
    essayRepo.findPublishedBySlug.mockResolvedValue(null);

    const res = await request(app).post('/api/v1/contacts').send(validCapture({
      source: 'essay_pdf', sourceDetail: 'missing-essay',
    }));

    expect(res.status).toBe(202);
    expect(res.body.data.delivered).toBe(false);
    expect(sequenceRepo.enroll).toHaveBeenCalled();
  });
});

// ── Unsubscribe ───────────────────────────────────────────────────────────────

describe('unsubscribe', () => {
  it('unsubscribes over GET and redirects to the confirmation page', async () => {
    contactRepo.unsubscribeByToken.mockResolvedValue(contact());

    const res = await request(app).get(`/api/v1/contacts/unsubscribe?token=${TOKEN}`);

    expect(res.status).toBe(302);
    expect(res.headers.location).toContain('/unsubscribed');
    expect(sequenceRepo.exitAllForContact)
      .toHaveBeenCalledWith(CONTACT_ID, 'unsubscribed');
  });

  // RFC 8058 one-click: mailbox providers POST and must not be redirected.
  it('unsubscribes over POST with no redirect', async () => {
    contactRepo.unsubscribeByToken.mockResolvedValue(contact());

    const res = await request(app).post(`/api/v1/contacts/unsubscribe?token=${TOKEN}`);

    expect(res.status).toBe(204);
    expect(contactRepo.unsubscribeByToken).toHaveBeenCalledWith(TOKEN);
  });

  it('requires no authentication', async () => {
    contactRepo.unsubscribeByToken.mockResolvedValue(contact());
    const res = await request(app).post(`/api/v1/contacts/unsubscribe?token=${TOKEN}`);
    expect(res.status).toBe(204);
  });

  // An expired or truncated link must not look like a failure to the reader.
  it('treats an unknown token as a no-op rather than an error', async () => {
    contactRepo.unsubscribeByToken.mockResolvedValue(null);

    const res = await request(app).get(`/api/v1/contacts/unsubscribe?token=${'b'.repeat(64)}`);

    expect(res.status).toBe(302);
    expect(sequenceRepo.exitAllForContact).not.toHaveBeenCalled();
  });

  it('rejects a malformed token before it reaches the database', async () => {
    const res = await request(app).get('/api/v1/contacts/unsubscribe?token=short');

    expect(res.status).toBe(422);
    expect(contactRepo.unsubscribeByToken).not.toHaveBeenCalled();
  });
});

// ── Owner dashboard ───────────────────────────────────────────────────────────

describe('GET /api/v1/admin/contacts', () => {
  it('lists contacts for an owner', async () => {
    contactRepo.list.mockResolvedValue([contact()]);
    contactRepo.count.mockResolvedValue(1);

    const res = await request(app)
      .get('/api/v1/admin/contacts')
      .set('Authorization', ownerBearer());

    expect(res.status).toBe(200);
    expect(res.body.data.contacts).toHaveLength(1);
    expect(res.body.data.total).toBe(1);
  });

  it('passes source and search filters through', async () => {
    contactRepo.list.mockResolvedValue([]);
    contactRepo.count.mockResolvedValue(0);

    await request(app)
      .get('/api/v1/admin/contacts?source=essay_pdf&search=reader')
      .set('Authorization', ownerBearer());

    expect(contactRepo.list).toHaveBeenCalledWith(
      expect.objectContaining({ source: 'essay_pdf', search: 'reader' })
    );
  });

  it('rejects a client', async () => {
    const res = await request(app)
      .get('/api/v1/admin/contacts')
      .set('Authorization', clientBearer());

    expect(res.status).toBe(403);
  });

  it('rejects an anonymous request', async () => {
    const res = await request(app).get('/api/v1/admin/contacts');
    expect(res.status).toBe(401);
  });
});

describe('GET /api/v1/admin/contacts/export.csv', () => {
  it('exports a CSV with a header row', async () => {
    contactRepo.findAllForExport.mockResolvedValue([{
      email: 'reader@example.com', first_name: 'Reader', source: 'footer',
      source_detail: '', utm_source: null, utm_medium: null, utm_campaign: null,
      consented_at: new Date('2026-09-01T12:00:00Z'),
      unsubscribed_at: null, bounced_at: null,
      created_at: new Date('2026-09-01T12:00:00Z'),
    }]);

    const res = await request(app)
      .get('/api/v1/admin/contacts/export.csv')
      .set('Authorization', ownerBearer());

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('text/csv');
    expect(res.headers['content-disposition']).toContain('attachment');
    expect(res.text.split('\n')[0]).toBe(
      'Email,First name,Source,Source detail,UTM source,UTM medium,UTM campaign,' +
      'Consented at,Unsubscribed at,Bounced at,Captured at'
    );
    expect(res.text).toContain('reader@example.com');
  });

  // A name with a comma would otherwise shift every later column.
  it('quotes values containing a comma', async () => {
    contactRepo.findAllForExport.mockResolvedValue([{
      email: 'reader@example.com', first_name: 'Doe, Jane', source: 'footer',
      source_detail: '', utm_source: null, utm_medium: null, utm_campaign: null,
      consented_at: null, unsubscribed_at: null, bounced_at: null,
      created_at: new Date('2026-09-01T12:00:00Z'),
    }]);

    const res = await request(app)
      .get('/api/v1/admin/contacts/export.csv')
      .set('Authorization', ownerBearer());

    expect(res.text).toContain('"Doe, Jane"');
  });

  it('rejects a client', async () => {
    const res = await request(app)
      .get('/api/v1/admin/contacts/export.csv')
      .set('Authorization', clientBearer());

    expect(res.status).toBe(403);
  });
});

describe('GET /api/v1/admin/contacts/stats', () => {
  it('returns per-source counts', async () => {
    contactRepo.countsBySource.mockResolvedValue([
      { source: 'essay_pdf', total: 12, unsubscribed: 1, converted: 3 },
    ]);

    const res = await request(app)
      .get('/api/v1/admin/contacts/stats')
      .set('Authorization', ownerBearer());

    expect(res.status).toBe(200);
    expect(res.body.data.bySource[0]).toMatchObject({ source: 'essay_pdf', total: 12 });
  });
});

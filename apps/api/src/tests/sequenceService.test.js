import { jest } from '@jest/globals';

const contactRepo = {
  hasBookedSince: jest.fn(),
};

const sequenceRepo = {
  enroll: jest.fn(),
  findDue: jest.fn(),
  claimStep: jest.fn(),
  exit: jest.fn(),
  exitAllForContact: jest.fn(),
};

const businessRepo = { getBusinessContactInfo: jest.fn() };
const essayRepo = { findPublished: jest.fn() };
const mockSend = jest.fn().mockResolvedValue(undefined);

await jest.unstable_mockModule('../database/pool.js', () => ({
  getPool: jest.fn(() => ({})),
  closePool: jest.fn(),
}));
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

const { SequenceService, clampToSendWindow } = await import('../services/sequenceService.js');
const { introV1 } = await import('../sequences/introV1.js');

const ENROLLED_AT = new Date('2026-09-01T14:00:00Z'); // 10am Boston, inside window

const dueRow = (over = {}) => ({
  id: 'enr-1',
  contact_id: 'contact-1',
  sequence_key: 'intro_v1',
  current_step: 0,
  next_send_at: ENROLLED_AT,
  enrolled_at: ENROLLED_AT,
  email: 'reader@example.com',
  first_name: 'Reader',
  source: 'footer',
  source_detail: '',
  unsubscribe_token: 'c'.repeat(64),
  ...over,
});

function service() {
  return new SequenceService({});
}

beforeEach(() => {
  [contactRepo, sequenceRepo, businessRepo, essayRepo]
    .forEach(repo => Object.values(repo).forEach(fn => fn.mockReset()));
  mockSend.mockClear().mockResolvedValue(undefined);

  contactRepo.hasBookedSince.mockResolvedValue(false);
  sequenceRepo.claimStep.mockResolvedValue(true);
  sequenceRepo.exitAllForContact.mockResolvedValue([]);
  businessRepo.getBusinessContactInfo.mockResolvedValue({
    address_line1: '123 Boylston Street', city: 'Boston', state: 'MA', zip: '02116',
  });
  essayRepo.findPublished.mockResolvedValue([
    { slug: 'low-back-pain', title: 'LOW BACK PAIN', subtitle: '', summary: 'A summary.' },
    { slug: 'headaches', title: 'HEADACHES', subtitle: '', summary: 'Another summary.' },
  ]);
});

// ── Send window ───────────────────────────────────────────────────────────────

describe('clampToSendWindow', () => {
  it('leaves a daytime send alone', () => {
    // 14:00 UTC is 10am in Boston.
    const at = new Date('2026-09-01T14:00:00Z');
    expect(clampToSendWindow(at, 'America/New_York').toISOString()).toBe(at.toISOString());
  });

  // The worker ticks hourly, so without this a 3am signup gets a 3am email.
  it('pushes an overnight send into the morning', () => {
    const at = new Date('2026-09-01T07:00:00Z'); // 3am Boston
    const clamped = clampToSendWindow(at, 'America/New_York');

    const hour = Number(new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/New_York', hour: 'numeric', hour12: false,
    }).format(clamped)) % 24;

    expect(hour).toBeGreaterThanOrEqual(9);
    expect(hour).toBeLessThan(19);
    expect(clamped.getTime()).toBeGreaterThan(at.getTime());
  });

  it('pushes a late-evening send to the next morning', () => {
    const at = new Date('2026-09-02T02:00:00Z'); // 10pm Boston on the 1st
    const clamped = clampToSendWindow(at, 'America/New_York');

    const hour = Number(new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/New_York', hour: 'numeric', hour12: false,
    }).format(clamped)) % 24;

    expect(hour).toBeGreaterThanOrEqual(9);
    expect(hour).toBeLessThan(19);
  });
});

// ── Enrollment ────────────────────────────────────────────────────────────────

describe('enroll', () => {
  it('schedules the first step inside the send window', async () => {
    sequenceRepo.enroll.mockResolvedValue({ id: 'enr-1' });

    await service().enroll('contact-1', 'intro_v1', new Date('2026-09-01T07:00:00Z'));

    const { nextSendAt } = sequenceRepo.enroll.mock.calls[0][0];
    const hour = Number(new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/New_York', hour: 'numeric', hour12: false,
    }).format(nextSendAt)) % 24;
    expect(hour).toBeGreaterThanOrEqual(9);
  });

  it('rejects an unknown sequence', async () => {
    await expect(service().enroll('contact-1', 'nope')).rejects.toThrow('Unknown sequence');
  });
});

// ── Processing ────────────────────────────────────────────────────────────────

describe('processDue', () => {
  it('does nothing when no enrollment is due', async () => {
    sequenceRepo.findDue.mockResolvedValue([]);

    const stats = await service().processDue();

    expect(stats).toMatchObject({ due: 0, sent: 0 });
    expect(mockSend).not.toHaveBeenCalled();
  });

  it('sends the welcome step and advances', async () => {
    sequenceRepo.findDue.mockResolvedValue([dueRow()]);

    const stats = await service().processDue();

    expect(stats.sent).toBe(1);
    expect(sequenceRepo.claimStep).toHaveBeenCalledWith(
      'enr-1', 'welcome', 0,
      expect.objectContaining({ step: 1, status: 'active' })
    );
    expect(mockSend).toHaveBeenCalledWith(expect.objectContaining({
      to: 'reader@example.com',
      subject: 'Welcome to Atlas Bodywork',
    }));
  });

  // The exit that matters most: someone who booked mid-sequence must not then
  // receive "ready to book your first session?".
  it('exits a contact who booked after enrolling, without sending', async () => {
    sequenceRepo.findDue.mockResolvedValue([dueRow({ current_step: 3 })]);
    contactRepo.hasBookedSince.mockResolvedValue(true);

    const stats = await service().processDue();

    expect(stats.exited).toBe(1);
    expect(mockSend).not.toHaveBeenCalled();
    expect(sequenceRepo.exitAllForContact)
      .toHaveBeenCalledWith('contact-1', 'booked');
  });

  it('checks for a booking against the enrollment date', async () => {
    sequenceRepo.findDue.mockResolvedValue([dueRow()]);

    await service().processDue();

    expect(contactRepo.hasBookedSince).toHaveBeenCalledWith('contact-1', ENROLLED_AT);
  });

  // A second worker that lost the race must not also send.
  it('does not send when the step claim is lost', async () => {
    sequenceRepo.findDue.mockResolvedValue([dueRow()]);
    sequenceRepo.claimStep.mockResolvedValue(false);

    const stats = await service().processDue();

    expect(stats.skipped).toBe(1);
    expect(stats.sent).toBe(0);
    expect(mockSend).not.toHaveBeenCalled();
  });

  it('marks the enrollment completed after the last step', async () => {
    const lastIndex = introV1.steps.length - 1;
    sequenceRepo.findDue.mockResolvedValue([dueRow({ current_step: lastIndex })]);

    await service().processDue();

    expect(sequenceRepo.claimStep).toHaveBeenCalledWith(
      'enr-1', introV1.steps[lastIndex].key, lastIndex,
      expect.objectContaining({ status: 'completed', sendAt: null })
    );
  });

  // The related-essay step has nothing to link when the only published essay is
  // the one they already downloaded — it advances rather than sending a broken
  // link or stalling.
  it('skips the essay step when there is no other essay to send', async () => {
    essayRepo.findPublished.mockResolvedValue([
      { slug: 'low-back-pain', title: 'LOW BACK PAIN', subtitle: '', summary: '' },
    ]);
    sequenceRepo.findDue.mockResolvedValue([
      dueRow({ current_step: 2, source: 'essay_pdf', source_detail: 'low-back-pain' }),
    ]);

    const stats = await service().processDue();

    expect(stats.skipped).toBe(1);
    expect(mockSend).not.toHaveBeenCalled();
    // Still claimed, so the enrollment moves past the step exactly once.
    expect(sequenceRepo.claimStep).toHaveBeenCalledWith(
      'enr-1', 'related-essay', 2, expect.objectContaining({ step: 3 })
    );
  });

  it('links a different essay than the one the contact already has', async () => {
    sequenceRepo.findDue.mockResolvedValue([
      dueRow({ current_step: 2, source: 'essay_pdf', source_detail: 'low-back-pain' }),
    ]);

    await service().processDue();

    const { html } = mockSend.mock.calls[0][0];
    expect(html).toContain('HEADACHES');
    expect(html).toContain('/pathology/headaches');
  });

  // A single bad enrollment must not stop the rest of the batch.
  it('continues past an enrollment that throws', async () => {
    sequenceRepo.findDue.mockResolvedValue([
      dueRow({ id: 'enr-bad' }),
      dueRow({ id: 'enr-good', contact_id: 'contact-2' }),
    ]);
    contactRepo.hasBookedSince
      .mockRejectedValueOnce(new Error('db down'))
      .mockResolvedValue(false);

    const stats = await service().processDue();

    expect(stats.failed).toBe(1);
    expect(stats.sent).toBe(1);
  });

  // The claim is already committed by the time SMTP runs, so a send failure
  // loses one email rather than re-sending it on the next tick.
  it('counts a send failure without retrying the step', async () => {
    sequenceRepo.findDue.mockResolvedValue([dueRow()]);
    mockSend.mockRejectedValue(new Error('smtp down'));

    const stats = await service().processDue();

    expect(stats.failed).toBe(1);
    expect(stats.sent).toBe(0);
    expect(sequenceRepo.claimStep).toHaveBeenCalled();
  });

  it('exits an enrollment whose sequence no longer exists', async () => {
    sequenceRepo.findDue.mockResolvedValue([dueRow({ sequence_key: 'retired_v0' })]);

    const stats = await service().processDue();

    expect(stats.exited).toBe(1);
    expect(sequenceRepo.exit).toHaveBeenCalledWith('enr-1', 'unknown_sequence');
  });

  it('puts the unsubscribe link and postal address in every step', async () => {
    sequenceRepo.findDue.mockResolvedValue([dueRow()]);

    await service().processDue();

    const { html, headers } = mockSend.mock.calls[0][0];
    expect(html).toContain('c'.repeat(64));
    expect(html).toContain('123 Boylston Street');
    expect(headers['List-Unsubscribe']).toContain('c'.repeat(64));
  });
});

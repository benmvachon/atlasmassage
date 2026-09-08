import { ctaButton } from '../services/emailLayout.js';

// The introductory nurture sequence for a newly captured contact.
//
// Steps live here rather than in the database (see ADR-0015): copy gets edited
// far more often than the shape of a sequence changes, and keeping it in code
// means edits are reviewed, versioned, and testable. `delayHours` is measured
// from enrollment, not from the previous step, so reordering a step cannot
// silently shift everything after it.
//
// Adding a step to the end is safe for contacts already mid-sequence — they
// simply continue into it. Inserting one in the middle is not: a contact past
// that index will skip it. Ship a new sequence key instead (intro_v2).

const SIGNOFF = `
  <p style="margin:24px 0 0">— Ben</p>
  <p style="color:#806b6b;font-size:13px;margin:4px 0 0">Ben Vachon, LMT · Atlas Bodywork</p>`;

function p(text) {
  return `<p style="margin:0 0 16px;line-height:1.6">${text}</p>`;
}

function greeting(contact) {
  return contact.first_name ? `Hi ${contact.first_name},` : 'Hi there,';
}

// A contact who came in through an essay already knows the writing; one who
// came from the footer or a booking they abandoned does not.
function cameFromEssay(contact) {
  return contact.source === 'essay_pdf';
}

// Picks a published essay the contact has not already been sent to. Returns
// null when there is nothing new to point at, which the step treats as a reason
// to skip itself rather than to send a broken link.
function otherEssay(ctx) {
  const seen = ctx.contact.source_detail;
  return ctx.essays.find(e => e.slug !== seen) ?? null;
}

export const introV1 = {
  key: 'intro_v1',

  steps: [
    {
      key: 'welcome',
      delayHours: 0,
      subject: () => 'Welcome to Atlas Bodywork',
      render: ctx => `
        ${p(greeting(ctx.contact))}
        ${p(
    cameFromEssay(ctx.contact)
      ? 'Thanks for reading. Atlas Bodywork is a massage therapy practice built around the same idea as that essay — that bodywork should be specific, informed, and explainable.'
      : 'Thanks for getting in touch. Atlas Bodywork is a massage therapy practice built around the idea that bodywork should be specific, informed, and explainable.'
  )}
        ${p('Over the next couple of weeks I will send you a few short notes: what a first session actually looks like, some of the clinical writing behind how we work, and how to book when you are ready. If that is not useful, the unsubscribe link at the bottom works immediately and I will not take it personally.')}
        ${p('If you have a question in the meantime, just reply to this email — it comes straight to me.')}
        ${SIGNOFF}`,
    },

    {
      key: 'what-to-expect',
      delayHours: 48,
      subject: () => 'What a first session actually looks like',
      render: ctx => `
        ${p(greeting(ctx.contact))}
        ${p('The most common thing people tell me before a first appointment is that they are not sure what they are supposed to do. So, briefly:')}
        ${p('<strong>Intake.</strong> We start with about ten minutes talking through what brought you in — the injury, the pain, the desk posture, whatever it is. You fill out a short health history beforehand so we are not spending session time on paperwork.')}
        ${p('<strong>The work.</strong> You undress to your comfort level and stay draped throughout; only the area being worked on is uncovered. Pressure is yours to set, and adjusting it partway through is normal and expected.')}
        ${p('<strong>After.</strong> I will tell you what I found and what I would suggest — including if I think you need a different practitioner. Water, and no pressure to rebook on the spot.')}
        ${p('That is the whole thing. No mystery to it.')}
        ${SIGNOFF}`,
    },

    {
      key: 'related-essay',
      delayHours: 120,
      // Nothing to link to means nothing to send. The engine advances past a
      // step whose subject returns null without recording a send.
      subject: ctx => (otherEssay(ctx) ? 'Something else worth reading' : null),
      render: ctx => {
        const essay = otherEssay(ctx);
        return `
        ${p(greeting(ctx.contact))}
        ${p('I write up the conditions I see most often — what the research actually supports, what it does not, and where massage fits. Here is another one:')}
        ${p(`<strong>${essay.title}</strong>${essay.subtitle ? ` — ${essay.subtitle}` : ''}`)}
        ${essay.summary ? p(essay.summary) : ''}
        ${ctaButton(`${ctx.appUrl}/pathology/${essay.slug}`, 'Read it')}
        ${p('These are free and always will be. If massage is not the right answer for what you are dealing with, I would rather you find that out from an essay than from an appointment.')}
        ${SIGNOFF}`;
      },
    },

    {
      key: 'therapist-story',
      delayHours: 240,
      subject: () => 'Why Atlas works the way it does',
      render: ctx => `
        ${p(greeting(ctx.contact))}
        ${p('A quick note on why this practice looks the way it does.')}
        ${p('Most massage is sold as an hour of relaxation. That is a real thing and there is nothing wrong with it — but it is not what I trained for, and it is not what most people are looking for when something actually hurts. Atlas is built for the second case: assessment first, a specific plan, and a straight answer about whether bodywork is the right tool.')}
        ${p('That is also why the essays exist. If I cannot explain why a technique should help you, I should not be charging you for it.')}
        ${ctaButton(`${ctx.appUrl}/team`, 'Meet the team')}
        ${SIGNOFF}`,
    },

    {
      key: 'direct-ask',
      delayHours: 432,
      subject: () => 'Ready when you are',
      render: ctx => `
        ${p(greeting(ctx.contact))}
        ${p('This is the last note in this sequence, so I will be direct: if you have been meaning to book, here is the link.')}
        ${ctaButton(`${ctx.appUrl}/booking`, 'Book a session')}
        ${p('We also travel to clients within our service area, so if getting to an appointment is the obstacle, that may not be an obstacle.')}
        ${p('If now is not the time, that is genuinely fine — you will not hear from me again unless you want to. And if you are not sure whether what you are dealing with is something massage can help, reply and ask. I will tell you honestly either way.')}
        ${SIGNOFF}`,
    },
  ],
};

export const SEQUENCES = {
  [introV1.key]: introV1,
};

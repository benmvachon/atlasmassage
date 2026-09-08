import { useState } from 'react';
import { contactService } from '../services/contactService.js';

// Shared lead-capture form. Two consent shapes, because the surfaces differ in
// what the visitor is actually agreeing to:
//
//   'implicit' — submitting the form *is* the opt-in, and the label says so.
//                Used where signing up for the emails is the whole point.
//   'checkbox' — the visitor is asking for something else (a PDF), and the
//                ongoing emails are a separate, unchecked choice.
//
// Consent is never assumed: 'implicit' still sends consent: true explicitly, so
// the server records a real opt-in rather than inferring one.
export default function ContactCaptureForm({
  source,
  sourceDetail = '',
  heading,
  blurb,
  submitLabel = 'Send it',
  consentMode = 'implicit',
  consentLabel = 'Send me occasional clinical writing from Atlas. No promotions.',
  implicitNotice = 'One clinical piece a month. Unsubscribe any time.',
  successMessage = 'Check your inbox.',
  askName = false,
  className = '',
  // Set when this renders inside another <form> — the booking modal's steps are
  // forms, and <form> inside <form> is invalid HTML that browsers silently drop,
  // which would make the submit button submit the *outer* form instead. In that
  // case render a <div> and drive submission from the button and the Enter key.
  nested = false,
}) {
  const [email, setEmail] = useState('');
  const [firstName, setFirstName] = useState('');
  const [consent, setConsent] = useState(false);
  const [status, setStatus] = useState('idle'); // idle | submitting | done | error
  const [error, setError] = useState('');

  async function handleSubmit(e) {
    e?.preventDefault();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      setError('Please enter a valid email address.');
      return;
    }

    setStatus('submitting');
    setError('');
    try {
      await contactService.capture({
        email: email.trim(),
        firstName: firstName.trim(),
        source,
        sourceDetail,
        consent: consentMode === 'implicit' ? true : consent,
      });
      setStatus('done');
    } catch (err) {
      // The rate limiter is the one failure worth naming — a visitor who hits
      // it has not done anything wrong and should be told to come back later
      // rather than shown a generic error they will retry into.
      setStatus('error');
      setError(
        err.status === 429
          ? 'Too many requests just now. Please try again in a little while.'
          : 'Something went wrong. Please try again.'
      );
    }
  }

  if (status === 'done') {
    return (
      <div className={`capture capture--done ${className}`.trim()} role="status">
        <p className="capture__success">{successMessage}</p>
      </div>
    );
  }

  const Wrapper = nested ? 'div' : 'form';
  const wrapperProps = nested
    ? { className: `capture ${className}`.trim() }
    : { className: `capture ${className}`.trim(), onSubmit: handleSubmit, noValidate: true };

  // Enter is what people press in an email field. Without a real form there is
  // nothing to submit, so it is wired up explicitly — and stopPropagation keeps
  // the keystroke from reaching the surrounding form and submitting that.
  function handleKeyDown(e) {
    if (nested && e.key === 'Enter') {
      e.preventDefault();
      e.stopPropagation();
      handleSubmit();
    }
  }

  return (
    <Wrapper {...wrapperProps}>
      {heading && <h3 className="capture__heading">{heading}</h3>}
      {blurb && <p className="capture__blurb">{blurb}</p>}

      <div className="capture__fields">
        {askName && (
          <input
            className="capture__input"
            type="text"
            value={firstName}
            onChange={e => setFirstName(e.target.value)}
            placeholder="First name"
            autoComplete="given-name"
            aria-label="First name"
            onKeyDown={handleKeyDown}
          />
        )}
        <input
          className="capture__input"
          type="email"
          value={email}
          onChange={e => setEmail(e.target.value)}
          placeholder="you@example.com"
          autoComplete="email"
          aria-label="Email address"
          required
          onKeyDown={handleKeyDown}
        />
        <button
          className="btn btn--primary capture__submit"
          type={nested ? 'button' : 'submit'}
          onClick={nested ? handleSubmit : undefined}
          disabled={status === 'submitting'}
        >
          {status === 'submitting' ? 'Sending…' : submitLabel}
        </button>
      </div>

      {consentMode === 'checkbox' ? (
        <label className="capture__consent">
          <input
            type="checkbox"
            checked={consent}
            onChange={e => setConsent(e.target.checked)}
          />
          <span>{consentLabel}</span>
        </label>
      ) : (
        <p className="capture__notice">{implicitNotice}</p>
      )}

      {error && <p className="capture__error" role="alert">{error}</p>}
    </Wrapper>
  );
}

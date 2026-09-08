import { Link } from 'react-router-dom';
import ContactCaptureForm from './ContactCaptureForm.jsx';
import { CONTACT_SOURCES } from '../services/contactService.js';

export default function Footer() {
  return (
    <footer className="footer">
      <div className="footer__inner container">
        {/* A specific promise rather than "subscribe to our newsletter" — the
            reader can tell exactly what they are agreeing to receive, which is
            both why it converts and why it holds up as consent. */}
        <ContactCaptureForm
          className="capture--footer"
          source={CONTACT_SOURCES.FOOTER}
          heading="Clinical writing, once a month"
          blurb="One piece on pain, movement, and what the research actually supports. No promotions."
          submitLabel="Sign me up"
          consentMode="implicit"
          implicitNotice="Unsubscribe any time — the link is in every email."
          successMessage="You're on the list. Talk soon."
        />

        <div className="footer__meta">
          <p className="footer__copy">&copy; {new Date().getFullYear()} Atlas Bodywork. All rights reserved.</p>
          <nav className="footer__nav" aria-label="Footer navigation">
            {/* <Link to="/anatomy">Anatomy</Link> */}
            <Link to="/booking">Book</Link>
            <Link to="/login">Login</Link>
          </nav>
        </div>
      </div>
    </footer>
  );
}

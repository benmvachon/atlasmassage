import { Link } from 'react-router-dom';

// Confirmation shown after GET /api/v1/contacts/unsubscribe redirects here.
// The unsubscribe has already taken effect by the time this renders — there is
// nothing to confirm or submit, which is the point: one click, done.
export default function UnsubscribedPage() {
  return (
    <div className="page page--narrow">
      <h1>You&rsquo;re unsubscribed</h1>
      <p>
        You won&rsquo;t receive any more marketing emails from Atlas Bodywork. If you
        have an appointment booked, you will still get confirmations and reminders
        for it — those aren&rsquo;t part of the mailing list.
      </p>
      <p>
        Unsubscribed by mistake, or want to tell us why? Reply to any email from us
        and it comes straight to the practice.
      </p>
      <p>
        <Link to="/" className="btn btn--outline btn--sm">Back to Atlas Bodywork</Link>
      </p>
    </div>
  );
}

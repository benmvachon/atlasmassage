import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import ContactCaptureForm from '../../components/ContactCaptureForm.jsx';
import { contactService } from '../../services/contactService.js';

// The web suite runs through Babel/CJS, so mocks are hoisted jest.mock factories
// rather than the unstable_mockModule pattern the ESM API tests use.
jest.mock('../../services/contactService.js', () => ({
  contactService: { capture: jest.fn() },
  CONTACT_SOURCES: {
    ESSAY_PDF: 'essay_pdf',
    ABANDONED_BOOKING: 'abandoned_booking',
    FOOTER: 'footer',
    OUT_OF_AREA: 'out_of_area',
  },
}));

const mockCapture = contactService.capture;

function fillEmail(value) {
  fireEvent.change(screen.getByLabelText(/email address/i), { target: { value } });
}

async function submit(name = /send it/i) {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name }));
  });
}

beforeEach(() => {
  mockCapture.mockReset().mockResolvedValue({ delivered: true });
});

describe('ContactCaptureForm', () => {
  it('captures an email with the given source', async () => {
    render(<ContactCaptureForm source="footer" />);
    fillEmail('reader@example.com');
    await submit();

    expect(mockCapture).toHaveBeenCalledWith(expect.objectContaining({
      email: 'reader@example.com',
      source: 'footer',
    }));
  });

  it('shows the success message and hides the form afterwards', async () => {
    render(<ContactCaptureForm source="footer" successMessage="You're on the list." />);
    fillEmail('reader@example.com');
    await submit();

    expect(screen.getByText("You're on the list.")).toBeInTheDocument();
    expect(screen.queryByLabelText(/email address/i)).not.toBeInTheDocument();
  });

  it('rejects a malformed email without calling the API', async () => {
    render(<ContactCaptureForm source="footer" />);
    fillEmail('not-an-email');
    await submit();

    expect(mockCapture).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent(/valid email/i);
  });

  it('trims whitespace off the address', async () => {
    render(<ContactCaptureForm source="footer" />);
    fillEmail('  reader@example.com  ');
    await submit();

    expect(mockCapture).toHaveBeenCalledWith(
      expect.objectContaining({ email: 'reader@example.com' })
    );
  });

  // 'implicit' means the act of submitting is the opt-in, so consent goes to the
  // server as an explicit true rather than being inferred there.
  it('sends consent: true in implicit mode', async () => {
    render(<ContactCaptureForm source="footer" consentMode="implicit" />);
    fillEmail('reader@example.com');
    await submit();

    expect(mockCapture).toHaveBeenCalledWith(expect.objectContaining({ consent: true }));
  });

  it('sends consent: false when the checkbox is left unticked', async () => {
    render(<ContactCaptureForm source="essay_pdf" consentMode="checkbox" />);
    fillEmail('reader@example.com');
    await submit();

    expect(mockCapture).toHaveBeenCalledWith(expect.objectContaining({ consent: false }));
  });

  it('sends consent: true once the checkbox is ticked', async () => {
    render(<ContactCaptureForm source="essay_pdf" consentMode="checkbox" />);
    fillEmail('reader@example.com');
    fireEvent.click(screen.getByRole('checkbox'));
    await submit();

    expect(mockCapture).toHaveBeenCalledWith(expect.objectContaining({ consent: true }));
  });

  it('starts with the consent checkbox unticked', () => {
    render(<ContactCaptureForm source="essay_pdf" consentMode="checkbox" />);
    expect(screen.getByRole('checkbox')).not.toBeChecked();
  });

  it('names the rate limit rather than showing a generic error', async () => {
    const err = new Error('Request failed');
    err.status = 429;
    mockCapture.mockRejectedValue(err);

    render(<ContactCaptureForm source="footer" />);
    fillEmail('reader@example.com');
    await submit();

    expect(screen.getByRole('alert')).toHaveTextContent(/try again in a little while/i);
  });

  it('reports other failures generically', async () => {
    mockCapture.mockRejectedValue(new Error('boom'));

    render(<ContactCaptureForm source="footer" />);
    fillEmail('reader@example.com');
    await submit();

    expect(screen.getByRole('alert')).toHaveTextContent(/something went wrong/i);
  });

  // <form> inside <form> is invalid HTML that browsers drop, which would make
  // this button submit the surrounding booking form instead.
  it('renders no nested form element when nested', () => {
    const { container } = render(
      <ContactCaptureForm source="out_of_area" nested />
    );
    expect(container.querySelector('form')).toBeNull();
  });

  it('still submits from the button when nested', async () => {
    render(<ContactCaptureForm source="out_of_area" nested submitLabel="Notify me" />);
    fillEmail('reader@example.com');
    await submit(/notify me/i);

    expect(mockCapture).toHaveBeenCalledWith(
      expect.objectContaining({ source: 'out_of_area' })
    );
  });

  it('submits on Enter when nested', async () => {
    render(<ContactCaptureForm source="out_of_area" nested />);
    fillEmail('reader@example.com');

    await act(async () => {
      fireEvent.keyDown(screen.getByLabelText(/email address/i), {
        key: 'Enter', code: 'Enter',
      });
    });

    await waitFor(() => expect(mockCapture).toHaveBeenCalled());
  });

  it('passes sourceDetail through', async () => {
    render(<ContactCaptureForm source="essay_pdf" sourceDetail="low-back-pain" />);
    fillEmail('reader@example.com');
    await submit();

    expect(mockCapture).toHaveBeenCalledWith(
      expect.objectContaining({ sourceDetail: 'low-back-pain' })
    );
  });

  it('collects a first name when asked to', async () => {
    render(<ContactCaptureForm source="essay_pdf" askName />);
    fireEvent.change(screen.getByLabelText(/first name/i), { target: { value: 'Reader' } });
    fillEmail('reader@example.com');
    await submit();

    expect(mockCapture).toHaveBeenCalledWith(
      expect.objectContaining({ firstName: 'Reader' })
    );
  });
});

import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { adminService } from '../../services/adminService.js';

const PAGE_SIZE = 50;

const SOURCE_LABELS = {
  essay_pdf: 'Essay PDF',
  abandoned_booking: 'Abandoned booking',
  footer: 'Footer signup',
  out_of_area: 'Out of area',
};

const SOURCE_FILTERS = [
  { label: 'All sources', value: '' },
  ...Object.entries(SOURCE_LABELS).map(([value, label]) => ({ label, value })),
];

function formatDate(value) {
  if (!value) return '—';
  return new Date(value).toLocaleDateString('en-US', {
    month: 'short', day: 'numeric', year: 'numeric',
  });
}

// A contact's mailing state is three-way, and collapsing it to a boolean would
// hide the case that matters most: captured mid-booking without an opt-in, which
// is a lead the owner can see but the sequence engine will never mail.
function MailingStatus({ contact }) {
  if (contact.unsubscribed_at) {
    return <span className="crm-status crm-status--out">Unsubscribed</span>;
  }
  if (contact.bounced_at) {
    return <span className="crm-status crm-status--out">Bounced</span>;
  }
  if (!contact.consented_at) {
    return <span className="crm-status crm-status--pending">No opt-in</span>;
  }
  return <span className="crm-status crm-status--in">Subscribed</span>;
}

function StatCard({ label, value, sub }) {
  return (
    <div className="rev-stat">
      <span className="rev-stat__value">{value}</span>
      <span className="rev-stat__label">{label}</span>
      {sub && <span className="rev-stat__sub">{sub}</span>}
    </div>
  );
}

export default function ContactsPage() {
  const [contacts, setContacts] = useState([]);
  const [total, setTotal] = useState(0);
  const [stats, setStats] = useState([]);
  const [source, setSource] = useState('');
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [exporting, setExporting] = useState(false);

  // Debounced so typing a search does not fire a request per keystroke.
  useEffect(() => {
    const timer = setTimeout(() => {
      setSearch(searchInput.trim());
      setPage(0);
    }, 300);
    return () => clearTimeout(timer);
  }, [searchInput]);

  useEffect(() => {
    setLoading(true);
    setError(null);
    adminService.listContacts({
      source: source || undefined,
      search: search || undefined,
      limit: PAGE_SIZE,
      offset: page * PAGE_SIZE,
    })
      .then(r => {
        setContacts(r.data.contacts);
        setTotal(r.data.total);
      })
      .catch(() => setError('Failed to load contacts.'))
      .finally(() => setLoading(false));
  }, [source, search, page]);

  useEffect(() => {
    adminService.getContactStats()
      .then(r => setStats(r.data.bySource))
      .catch(() => { /* the table is the page; stats are a bonus */ });
  }, []);

  async function handleExport() {
    setExporting(true);
    try {
      await adminService.downloadContactsCsv({
        source: source || undefined,
        search: search || undefined,
      });
    } catch {
      setError('Export failed. Please try again.');
    } finally {
      setExporting(false);
    }
  }

  const totalCaptured = stats.reduce((sum, row) => sum + row.total, 0);
  const totalConverted = stats.reduce((sum, row) => sum + row.converted, 0);
  const totalUnsubscribed = stats.reduce((sum, row) => sum + row.unsubscribed, 0);
  const lastPage = Math.max(0, Math.ceil(total / PAGE_SIZE) - 1);

  return (
    <div className="page owner-page">
      <div className="owner-page__breadcrumb">
        <Link to="/owner/dashboard">Dashboard</Link> / Contacts
      </div>

      <div className="owner-page__header">
        <h1>Contacts</h1>
        <button
          className="btn btn--outline btn--sm"
          onClick={handleExport}
          disabled={exporting || total === 0}
        >
          {exporting ? 'Exporting…' : 'Export CSV'}
        </button>
      </div>

      <div className="rev-stats">
        <StatCard label="Captured" value={totalCaptured} />
        <StatCard
          label="Became clients"
          value={totalConverted}
          sub={totalCaptured ? `${Math.round((totalConverted / totalCaptured) * 100)}% of captures` : undefined}
        />
        <StatCard label="Unsubscribed" value={totalUnsubscribed} />
      </div>

      <div className="crm-filters">
        <label className="crm-filters__field">
          <span>Source</span>
          <select
            value={source}
            onChange={e => { setSource(e.target.value); setPage(0); }}
          >
            {SOURCE_FILTERS.map(opt => (
              <option key={opt.value} value={opt.value}>{opt.label}</option>
            ))}
          </select>
        </label>
        <label className="crm-filters__field crm-filters__field--grow">
          <span>Search</span>
          <input
            type="search"
            value={searchInput}
            onChange={e => setSearchInput(e.target.value)}
            placeholder="Email or name"
          />
        </label>
      </div>

      {error && <p className="owner-page__error" role="alert">{error}</p>}

      {loading ? (
        <p className="owner-page__status">Loading contacts…</p>
      ) : contacts.length === 0 ? (
        <p className="owner-page__status">
          {search || source
            ? 'No contacts match those filters.'
            : 'No contacts captured yet.'}
        </p>
      ) : (
        <>
          <div className="crm-table-wrap">
            <table className="crm-table">
              <thead>
                <tr>
                  <th>Email</th>
                  <th>Name</th>
                  <th>Source</th>
                  <th>Detail</th>
                  <th>Status</th>
                  <th>Captured</th>
                </tr>
              </thead>
              <tbody>
                {contacts.map(contact => (
                  <tr key={contact.id}>
                    <td>
                      {contact.email}
                      {contact.user_id && (
                        <span className="crm-badge" title="Registered an account">client</span>
                      )}
                    </td>
                    <td>{contact.first_name || '—'}</td>
                    <td>{SOURCE_LABELS[contact.source] ?? contact.source}</td>
                    <td className="crm-table__detail">{contact.source_detail || '—'}</td>
                    <td><MailingStatus contact={contact} /></td>
                    <td>{formatDate(contact.created_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="crm-pagination">
            <button
              className="btn btn--ghost btn--sm"
              onClick={() => setPage(p => Math.max(0, p - 1))}
              disabled={page === 0}
            >
              ← Previous
            </button>
            <span>
              {page * PAGE_SIZE + 1}–{Math.min((page + 1) * PAGE_SIZE, total)} of {total}
            </span>
            <button
              className="btn btn--ghost btn--sm"
              onClick={() => setPage(p => Math.min(lastPage, p + 1))}
              disabled={page >= lastPage}
            >
              Next →
            </button>
          </div>
        </>
      )}
    </div>
  );
}

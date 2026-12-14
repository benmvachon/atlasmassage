import { render, screen } from '@testing-library/react';
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom';
import LegacyArticleRedirect from '../../routes/LegacyArticleRedirect';
import Header from '../../components/Header';

jest.mock('../../context/AuthContext.jsx', () => ({
  useAuth: () => ({ user: null, logout: jest.fn() }),
}));

function CurrentPath() {
  return <p data-testid="path">{useLocation().pathname}</p>;
}

function renderAt(path) {
  render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/pathology" element={<LegacyArticleRedirect />} />
        <Route path="/pathology/:slug" element={<LegacyArticleRedirect />} />
        <Route path="/articles/*" element={<CurrentPath />} />
      </Routes>
    </MemoryRouter>
  );
}

describe('legacy /pathology redirects', () => {
  it('redirects the old index to /articles', () => {
    renderAt('/pathology');
    expect(screen.getByTestId('path')).toHaveTextContent(/^\/articles$/);
  });

  it('redirects an old essay URL to the same slug under /articles', () => {
    renderAt('/pathology/low-back-pain');
    expect(screen.getByTestId('path')).toHaveTextContent(/^\/articles\/low-back-pain$/);
  });
});

describe('Header navigation', () => {
  it('links to Articles at /articles', () => {
    render(
      <MemoryRouter>
        <Header />
      </MemoryRouter>
    );
    expect(screen.getByRole('link', { name: 'Articles' })).toHaveAttribute('href', '/articles');
    expect(screen.queryByRole('link', { name: /pathology/i })).not.toBeInTheDocument();
  });
});

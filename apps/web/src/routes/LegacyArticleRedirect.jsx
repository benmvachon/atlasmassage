import { Navigate, useParams } from 'react-router-dom';

// Essays moved from /pathology to /articles. Keep old bookmarks, shared links
// and search results working by redirecting them to the new path.
export default function LegacyArticleRedirect() {
  const { slug } = useParams();
  return <Navigate to={slug ? `/articles/${encodeURIComponent(slug)}` : '/articles'} replace />;
}

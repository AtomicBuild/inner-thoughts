import { useEffect, useState } from 'react';
import { api, type Status } from './api';
import { Dashboard } from './pages/Dashboard';
import { Review } from './pages/Review';
import { Search } from './pages/Search';
import { SessionPage } from './pages/Session';
import { Settings } from './pages/Settings';

function useHash(): string {
  const [hash, setHash] = useState(window.location.hash || '#/');
  useEffect(() => {
    const on = () => setHash(window.location.hash || '#/');
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return hash;
}

export function App() {
  const hash = useHash();
  const [status, setStatus] = useState<Status | null>(null);
  const [q, setQ] = useState('');
  useEffect(() => {
    const load = () => api.status().then(setStatus).catch(() => setStatus(null));
    load();
    const t = setInterval(load, 5000);
    return () => clearInterval(t);
  }, []);

  const route = hash.replace(/^#\/?/, '');
  const [page, arg] = route.split('/');
  let body;
  if (q.trim().length >= 2) body = <Search q={q.trim()} />;
  else if (page === 'session' && arg) body = <SessionPage id={arg} />;
  else if (page === 'dashboard') body = <Dashboard />;
  else if (page === 'settings') body = <Settings />;
  else body = <Review />;

  const nav = (href: string, label: string) => (
    <a href={href} className={hash === href || (href !== '#/' && hash.startsWith(href)) ? 'active' : ''}>
      {label}
    </a>
  );
  return (
    <>
      <header>
        <a href="#/" className="brand">Inner Thoughts</a>
        <nav>
          {nav('#/', 'Review')}
          {nav('#/dashboard', 'Dashboard')}
          {nav('#/settings', 'Settings')}
        </nav>
        <input className="search" placeholder="Search sessions and lessons…" value={q} onChange={(e) => setQ(e.target.value)} />
        <span className="status">
          {status
            ? status.analyzing
              ? `analyzing ${status.analyzing.slice(0, 8)}… (${status.jobs.pending} queued)`
              : status.consent
                ? status.jobs.pending
                  ? `${status.jobs.pending} queued`
                  : 'idle'
                : 'analysis off'
            : 'offline'}
        </span>
      </header>
      <main>{body}</main>
    </>
  );
}

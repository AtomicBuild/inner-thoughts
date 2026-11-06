import { useEffect, useState } from 'react';
import { api, type Status } from './api';
import { Sessions } from './pages/Sessions';
import { SessionPage } from './pages/Session';
import { Journal } from './pages/Journal';
import { Recommendations } from './pages/Recommendations';
import { Patterns } from './pages/Patterns';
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
  useEffect(() => {
    const load = () => api.status().then(setStatus).catch(() => setStatus(null));
    load();
    const t = setInterval(load, 5000);
    return () => clearInterval(t);
  }, []);

  const route = hash.replace(/^#\/?/, '');
  const [page, arg] = route.split('/');
  let body;
  if (page === 'session' && arg) body = <SessionPage id={arg} />;
  else if (page === 'journal') body = <Journal />;
  else if (page === 'recommendations') body = <Recommendations />;
  else if (page === 'patterns') body = <Patterns />;
  else if (page === 'settings') body = <Settings />;
  else body = <Sessions />;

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
          {nav('#/', 'Sessions')}
          {nav('#/journal', 'Journal')}
          {nav('#/recommendations', 'Recommendations')}
          {nav('#/patterns', 'Patterns')}
          {nav('#/settings', 'Settings')}
        </nav>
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

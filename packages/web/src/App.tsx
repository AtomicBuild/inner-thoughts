import { useEffect, useState } from 'react';
import { api, type Status } from './api';
import { Sessions } from './pages/Sessions';
import { SessionPage } from './pages/Session';
import { Journal } from './pages/Journal';
import { Recommendations } from './pages/Recommendations';
import { Patterns } from './pages/Patterns';
import { Settings } from './pages/Settings';
import { Logo, InfoIcon, MenuIcon, CloseIcon } from './icons';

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
  const [menuOpen, setMenuOpen] = useState(false);
  useEffect(() => {
    const load = () => api.status().then(setStatus).catch(() => setStatus(null));
    load();
    const t = setInterval(load, 5000);
    return () => clearInterval(t);
  }, []);
  useEffect(() => setMenuOpen(false), [hash]);

  const route = hash.replace(/^#\/?/, '');
  const [page, arg] = route.split('/');
  let body;
  if (page === 'session' && arg) body = <SessionPage id={arg} />;
  else if (page === 'journal') body = <Journal />;
  else if (page === 'recommendations') body = <Recommendations />;
  else if (page === 'patterns') body = <Patterns />;
  else if (page === 'settings') body = <Settings />;
  else body = <Sessions />;

  const nav = (href: string, label: string) => {
    const active = hash === href || (href !== '#/' && hash.startsWith(href));
    return (
      <a href={href} className={active ? 'active' : ''} aria-current={active ? 'page' : undefined}>
        {label}
      </a>
    );
  };

  return (
    <>
      <header>
        <div className="topbar">
          <button type="button" className="menu-toggle" aria-label={menuOpen ? 'Close menu' : 'Open menu'} aria-expanded={menuOpen} aria-controls="primary-nav" onClick={() => setMenuOpen((v) => !v)}>
            {menuOpen ? <CloseIcon /> : <MenuIcon />}
          </button>
          <a href="#/" className="brand">
            <Logo />
            <span>Inner Thoughts</span>
          </a>
          <nav id="primary-nav" aria-label="Primary" className={menuOpen ? 'open' : ''}>
            {nav('#/', 'Sessions')}
            {nav('#/journal', 'Journal')}
            {nav('#/recommendations', 'Recommendations')}
            {nav('#/patterns', 'Patterns')}
            {nav('#/settings', 'Settings')}
          </nav>
          <a href="#/settings" className="status-pill">
            {status ? (
              status.analyzing ? (
                <>
                  <span className="dot success" />
                  <span>
                    Analyzing {status.analyzing.slice(0, 8)}… ({status.jobs.pending} queued)
                  </span>
                </>
              ) : status.consent ? (
                <>
                  <span className="dot success" />
                  <span>{status.jobs.pending ? `${status.jobs.pending} queued` : 'Idle'}</span>
                </>
              ) : (
                <>
                  <span className="dot warning" />
                  <span>Analysis off</span>
                </>
              )
            ) : (
              <>
                <span className="dot warning" />
                <span>Offline</span>
              </>
            )}
          </a>
        </div>
        <div className={`nav-backdrop ${menuOpen ? 'open' : ''}`} onClick={() => setMenuOpen(false)} aria-hidden="true" />
      </header>
      {status && !status.consent && (
        <div className="banner">
          <div className="banner-inner">
            <InfoIcon color="var(--text-3)" />
            <span>Analysis is off — sessions are captured locally, but no journal is written until you grant consent.</span>
            <a href="#/settings">Turn it on in Settings →</a>
          </div>
        </div>
      )}
      {body}
    </>
  );
}

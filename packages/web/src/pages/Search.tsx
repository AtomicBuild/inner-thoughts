import { useEffect, useState } from 'react';
import { api, fmtDate, type SearchHit } from '../api';

// Results for the header search box: sessions and lessons matching the text.
export function Search({ q }: { q: string }) {
  const [hits, setHits] = useState<SearchHit[] | null>(null);
  useEffect(() => {
    setHits(null);
    const t = setTimeout(() => api.search(q).then(setHits), 250);
    return () => clearTimeout(t);
  }, [q]);
  return (
    <section className="narrow">
      <h2>Search</h2>
      {hits === null && <p className="muted">Searching…</p>}
      {hits && hits.length === 0 && <p className="muted">Nothing matches "{q}".</p>}
      {hits && hits.length > 0 && (
        <ul className="hits">
          {hits.map((h, i) => (
            <li key={i}>
              <a href={`#/session/${h.sessionId}${h.eventId ? `/${h.eventId}` : ''}`}>
                <span className={`tag ${h.kind}`}>{h.kind}</span> {h.title ?? h.sessionId.slice(0, 8)} <span className="muted">{fmtDate(h.startedAt)}</span>
              </a>
              <div className="snippet">{h.snippet}</div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

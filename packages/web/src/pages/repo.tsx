import { useState } from 'react';

// Repository filter shared by Review and Dashboard; the choice is remembered.
export const short = (p: string | null) => p?.split('/').filter(Boolean).pop() ?? '';

export function useRepo(): [string, (r: string) => void] {
  const [repo, setRepo] = useState<string>(() => {
    try { return localStorage.getItem('it.repo') ?? ''; } catch { return ''; }
  });
  const pick = (r: string) => {
    try { localStorage.setItem('it.repo', r); } catch { /* storage unavailable */ }
    setRepo(r);
  };
  return [repo, pick];
}

export function RepoSelect({ value, onChange, repositories }: { value: string; onChange: (r: string) => void; repositories: string[] }) {
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)} aria-label="Repository">
      <option value="">All repositories</option>
      {repositories.map((r) => (
        <option key={r} value={r}>{short(r)}</option>
      ))}
    </select>
  );
}

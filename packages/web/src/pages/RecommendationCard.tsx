import { useEffect, useState } from 'react';
import { api, type Recommendation } from '../api';

export function RecommendationCard({ rec, onChange }: { rec: Recommendation; onChange: (r: Recommendation) => void }) {
  const [asset, setAsset] = useState<{ filename: string; text: string } | null>(null);
  const set = (patch: { approval?: string; feedback?: string | null }) => api.updateRecommendation(rec.id, patch).then(onChange);
  const fb = (v: 'useful' | 'incorrect' | 'completed') => set({ feedback: rec.feedback === v ? null : v });
  return (
    <div className={`rec ${rec.approval}`}>
      <div><span className="tag">{rec.assetType.replace('_', ' ')}</span> {rec.proposedAction}</div>
      <div className="actions">
        {rec.approval === 'pending' && <>
          <button onClick={() => set({ approval: 'approved' })}>Approve</button>
          <button className="ghost" onClick={() => set({ approval: 'rejected' })}>Reject</button>
        </>}
        {rec.approval === 'approved' && <>
          <span className="tag approved">approved</span>
          <button className="ghost" onClick={async () => setAsset(asset ? null : await api.asset(rec.id))}>{asset ? 'Hide asset' : 'Generate asset'}</button>
          <button className="ghost" onClick={() => set({ approval: 'pending' })}>Undo</button>
        </>}
        {rec.approval === 'rejected' && <><span className="tag rejected">rejected</span><button className="ghost" onClick={() => set({ approval: 'pending' })}>Undo</button></>}
        <span className="grow" />
        <span className="muted">feedback:</span>
        {(['useful', 'incorrect', 'completed'] as const).map((v) => (
          <button key={v} className={`chip ${rec.feedback === v ? 'on' : ''}`} onClick={() => fb(v)}>{v}</button>
        ))}
      </div>
      {asset && (
        <div className="asset">
          <div className="muted">Copy into <b>{asset.filename}</b>. Nothing is written to your repository automatically.</div>
          <pre>{asset.text}</pre>
          <button className="ghost" onClick={() => navigator.clipboard.writeText(asset.text)}>Copy</button>
        </div>
      )}
    </div>
  );
}

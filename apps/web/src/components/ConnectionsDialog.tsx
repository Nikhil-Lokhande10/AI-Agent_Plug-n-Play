import { useCallback, useEffect, useState } from 'react';
import { ApiProblemError, type RuntimeClient, uiMessageForProblem } from '../api.js';
import type { ConnectionItem } from '../types.js';

export interface ConnectionsDialogProps {
  open: boolean;
  client: RuntimeClient;
  onClose: () => void;
}

export function ConnectionsDialog({ open, client, onClose }: ConnectionsDialogProps) {
  const [items, setItems] = useState<ConnectionItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setItems(await client.listConnections());
    } catch (e) {
      setError(e instanceof ApiProblemError ? uiMessageForProblem(e.problem) : 'Could not load connections.');
    } finally {
      setLoading(false);
    }
  }, [client]);

  useEffect(() => {
    if (!open) return;
    void load();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, load, onClose]);

  if (!open) return null;

  async function handleConnect(id: string) {
    setError(null);
    try {
      const { authorizeUrl } = await client.startConnection(id);
      window.open(authorizeUrl, '_blank', 'noopener,noreferrer');
    } catch (e) {
      setError(e instanceof ApiProblemError ? uiMessageForProblem(e.problem) : 'Could not start connection.');
    }
  }

  async function handleDisconnect(id: string) {
    setError(null);
    try {
      await client.disconnectConnection(id);
      await load();
    } catch (e) {
      setError(e instanceof ApiProblemError ? uiMessageForProblem(e.problem) : 'Could not disconnect.');
    }
  }

  return (
    <div className="wm-dialog-backdrop">
      <div className="wm-dialog" role="dialog" aria-modal="true" aria-labelledby="wm-connections-title">
        <div className="wm-topbar__group" style={{ justifyContent: 'space-between', marginBottom: '0.75rem' }}>
          <h2 id="wm-connections-title" style={{ margin: 0, fontSize: '1.15rem' }}>
            Connected accounts
          </h2>
          <div className="wm-topbar__group">
            <button type="button" className="wm-btn wm-btn--sm" onClick={() => void load()} disabled={loading}>
              Refresh
            </button>
            <button type="button" className="wm-btn wm-btn--sm" onClick={onClose}>
              Close
            </button>
          </div>
        </div>

        {error && (
          <div className="wm-notice wm-notice--error" role="alert" style={{ marginBottom: '0.75rem' }}>
            {error}
          </div>
        )}

        {items.length === 0 && !loading ? (
          <p style={{ color: 'var(--text-muted)', fontSize: '0.9rem' }}>
            No external connectors are configured on this server.
          </p>
        ) : (
          <ul
            style={{
              listStyle: 'none',
              padding: 0,
              margin: 0,
              display: 'flex',
              flexDirection: 'column',
              gap: '0.75rem',
            }}
          >
            {items.map((c) => (
              <li
                key={c.id}
                style={{
                  border: '1px solid var(--border-color)',
                  borderRadius: '0.5rem',
                  padding: '0.75rem',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '0.4rem',
                }}
              >
                <div className="wm-topbar__group" style={{ justifyContent: 'space-between' }}>
                  <strong>{c.name}</strong>
                  <span className={`wm-badge ${c.connected ? 'wm-badge--success' : ''}`.trim()}>
                    {c.connected ? 'Connected' : 'Not connected'}
                  </span>
                </div>
                <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>
                  Scopes: {c.scopes.length > 0 ? c.scopes.join(', ') : 'none'}
                </div>
                <div>
                  {c.connected ? (
                    <button
                      type="button"
                      className="wm-btn wm-btn--sm wm-btn--danger"
                      onClick={() => void handleDisconnect(c.id)}
                    >
                      Disconnect
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="wm-btn wm-btn--sm wm-btn--primary"
                      onClick={() => void handleConnect(c.id)}
                    >
                      Connect
                    </button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

import { Check, Copy, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { ApiProblemError, type RuntimeClient, uiMessageForProblem } from '../api.js';

export interface PairDialogProps {
  client: RuntimeClient;
  /** True once the new PC has connected. */
  connected: boolean;
  onClose: () => void;
}

export function PairDialog({ client, connected, onClose }: PairDialogProps) {
  const [code, setCode] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    closeRef.current?.focus();
    client
      .createPairingCode()
      .then((r) => setCode(r.code))
      .catch((e) => setError(e instanceof ApiProblemError ? uiMessageForProblem(e.problem) : 'Could not get a code.'));
    const key = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [client, onClose]);

  const command = code ? `pnpm pc --core ${window.location.origin} --code ${code}` : '';
  return (
    <div className="wm-dialog-backdrop">
      <div className="wm-dialog" role="dialog" aria-modal="true" aria-labelledby="wm-pair-title">
        <div className="wm-dialog__head">
          <h2 id="wm-pair-title">{connected ? 'This PC is connected' : 'Connect this PC'}</h2>
          <button ref={closeRef} type="button" className="wm-icon" aria-label="Close" onClick={onClose}>
            <X size={18} aria-hidden="true" />
          </button>
        </div>
        {error && (
          <div className="wm-notice wm-notice--error" role="alert">
            {error}
          </div>
        )}
        {connected ? (
          <p>You can now ask Wingman to do things in the apps you choose.</p>
        ) : (
          <>
            <p>Run this in the Wingman folder on the PC you want to control, and leave that window open.</p>
            <div className="wm-command">
              <code>{command || 'Getting a code…'}</code>
              <button
                type="button"
                className="wm-icon"
                aria-label="Copy command"
                disabled={!code}
                onClick={() => void navigator.clipboard.writeText(command).then(() => setCopied(true))}
              >
                {copied ? <Check size={16} aria-hidden="true" /> : <Copy size={16} aria-hidden="true" />}
              </button>
            </div>
            <p className="wm-muted">The code works once and expires in 10 minutes.</p>
          </>
        )}
        <ul className="wm-facts">
          <li>Wingman sees only the apps you pick. Every other window is blacked out.</li>
          <li>Press Esc twice, or use your mouse or keyboard, and it stops.</li>
          <li>Sending, deleting, paying and installing wait for your approval.</li>
        </ul>
        {connected && (
          <button type="button" className="wm-btn wm-btn--primary" onClick={onClose}>
            Start using it
          </button>
        )}
      </div>
    </div>
  );
}

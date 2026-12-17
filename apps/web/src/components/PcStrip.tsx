import { Check, MonitorSmartphone } from 'lucide-react';
import type { PcApp, PcDevice } from '../types.js';

export interface PcStripProps {
  device: PcDevice | null;
  apps: readonly PcApp[];
  granted: readonly string[];
  disabled: boolean;
  onToggleApp: (name: string) => void;
  onPair: () => void;
}

const BROWSERS = ['Google Chrome', 'Microsoft Edge'];

/** Under the composer in PC mode: which PC, and which apps this task may see and use. */
export function PcStrip({ device, apps, granted, disabled, onToggleApp, onPair }: PcStripProps) {
  if (!device?.connected)
    return (
      <div className="wm-pc wm-pc--offline">
        <MonitorSmartphone size={18} aria-hidden="true" />
        <p>
          {device ? (
            <>
              <strong>{device.name}</strong> is not connected. Run <code>pnpm pc</code> on it, or connect another PC.
            </>
          ) : (
            'Connect a Windows PC to let Wingman work in its apps.'
          )}
        </p>
        <button type="button" className="wm-btn wm-btn--primary" onClick={onPair}>
          Connect a PC
        </button>
      </div>
    );
  return (
    <div className="wm-pc">
      <p className="wm-pc__device">
        <span className="wm-dot" aria-hidden="true" /> {device.name} is connected. Wingman may use:
      </p>
      <fieldset className="wm-chips" disabled={disabled}>
        <legend className="wm-sr">Apps Wingman may use</legend>
        {apps.map((a) => (
          <button
            key={a.name}
            type="button"
            className="wm-chip"
            aria-pressed={granted.includes(a.name)}
            onClick={() => onToggleApp(a.name)}
          >
            {granted.includes(a.name) && <Check size={14} aria-hidden="true" />}
            {a.name}
            {a.tier !== 'full' && <small>{a.tier === 'view' ? 'look only' : 'click only'}</small>}
          </button>
        ))}
        {apps.length === 0 && <span className="wm-muted">Your administrator has not allowed any apps yet.</span>}
      </fieldset>
      {granted.some((g) => BROWSERS.includes(g)) && (
        <p className="wm-muted">
          Wingman opens its own browser window. It is signed in as you, but it never sees your other windows.
        </p>
      )}
    </div>
  );
}

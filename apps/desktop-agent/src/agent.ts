import { signDeviceChallenge } from './crypto.js';
import {
  type AppTier,
  checkAgentActionSafety,
  type DesktopAction,
  digestScreenshot,
  type ScreenBounds,
} from './safety.js';

export interface ScreenCapture {
  width: number;
  height: number;
  pixels: Uint8Array;
}

export interface DesktopDriver {
  getFrontmostApp(): Promise<string | null>;
  captureScreen(): Promise<ScreenCapture>;
  executeAction(action: DesktopAction, signal: AbortSignal): Promise<void>;
}

export interface ChannelSocket {
  send(data: string): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: 'message', listener: (ev: { data: unknown }) => void): void;
  addEventListener(type: 'close', listener: () => void): void;
}

export type StopReason = 'hotkey' | 'button' | 'takeover';

export type CoreChannelFrame =
  | { type: 'challenge'; nonce: string }
  | { type: 'ready' }
  | { type: 'action'; id: string; sessionId: string; action: DesktopAction }
  | { type: 'stop'; sessionId: string };

export type AgentChannelFrame =
  | { type: 'hello'; deviceId: string; signature: string }
  | {
      type: 'result';
      id: string;
      ok: boolean;
      error: string | null;
      frontmostApp: string | null;
      screen: { width: number; height: number; sha256: string } | null;
    }
  | { type: 'stopped'; sessionId: string; by: StopReason };

export async function pairDesktopDevice(params: {
  baseUrl: string;
  code: string;
  name: string;
  publicKey: string;
  fetchImpl?: typeof fetch;
}): Promise<{ deviceId: string }> {
  const fetchFn = params.fetchImpl ?? fetch;
  const res = await fetchFn(`${params.baseUrl.replace(/\/+$/, '')}/device/v1/pair`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ code: params.code, name: params.name, publicKey: params.publicKey }),
  });
  if (!res.ok) {
    throw new Error(`Device pairing failed with HTTP ${res.status}`);
  }
  return (await res.json()) as { deviceId: string };
}

export interface DesktopAgentOptions {
  deviceId: string;
  privateKeyPem: string;
  driver: DesktopDriver;
  appTiers: ReadonlyMap<string, AppTier>;
  defaultTier?: AppTier;
  onStatusChange?: (status: 'disconnected' | 'authenticating' | 'ready' | 'working' | 'stopped') => void;
}

/**
 * Wingman Desktop Agent (T5.03): authenticates over `/device/v1/channel` using Ed25519
 * device signatures, executes bounded/tier-checked actions via `DesktopDriver`, keeps raw
 * screenshots local (sending SHA-256 digests only), and halts within <= 1 s on stop/takeover.
 */
export class DesktopAgent {
  private readonly opts: DesktopAgentOptions;
  private socket: ChannelSocket | null = null;
  private lastScreen: ScreenBounds | null = null;
  private activeSessionId: string | null = null;
  private activeAbort: AbortController | null = null;
  private status: 'disconnected' | 'authenticating' | 'ready' | 'working' | 'stopped' = 'disconnected';

  constructor(options: DesktopAgentOptions) {
    this.opts = options;
  }

  getStatus() {
    return this.status;
  }

  private setStatus(next: typeof this.status) {
    this.status = next;
    this.opts.onStatusChange?.(next);
  }

  connect(wsUrl: string, socketFactory?: (url: string) => ChannelSocket): void {
    const sock = socketFactory ? socketFactory(wsUrl) : (new WebSocket(wsUrl) as unknown as ChannelSocket);
    this.socket = sock;
    this.setStatus('authenticating');

    sock.addEventListener('message', (ev) => {
      let frame: CoreChannelFrame;
      try {
        frame = JSON.parse(String(ev.data)) as CoreChannelFrame;
      } catch {
        return;
      }
      void this.handleFrame(frame);
    });

    sock.addEventListener('close', () => {
      this.activeAbort?.abort();
      this.activeAbort = null;
      this.activeSessionId = null;
      this.socket = null;
      this.setStatus('disconnected');
    });
  }

  disconnect(): void {
    this.activeAbort?.abort();
    this.socket?.close(1000, 'agent disconnect');
    this.socket = null;
    this.setStatus('disconnected');
  }

  /** Global stop hotkey, tray Stop button, or user take-over (halts immediately). */
  triggerStop(by: StopReason): void {
    this.activeAbort?.abort();
    this.activeAbort = null;
    const sessionId = this.activeSessionId;
    this.activeSessionId = null;
    if (sessionId && this.socket) {
      this.sendFrame({ type: 'stopped', sessionId, by });
    }
    this.setStatus('stopped');
  }

  private sendFrame(frame: AgentChannelFrame): void {
    this.socket?.send(JSON.stringify(frame));
  }

  private async handleFrame(frame: CoreChannelFrame): Promise<void> {
    if (frame.type === 'challenge') {
      const signature = signDeviceChallenge(this.opts.privateKeyPem, this.opts.deviceId, frame.nonce);
      this.sendFrame({ type: 'hello', deviceId: this.opts.deviceId, signature });
      return;
    }
    if (frame.type === 'ready') {
      this.setStatus('ready');
      return;
    }
    if (frame.type === 'stop') {
      if (this.activeSessionId === frame.sessionId) {
        this.triggerStop('button');
      }
      return;
    }
    if (frame.type === 'action') {
      await this.runAction(frame);
    }
  }

  private async runAction(frame: Extract<CoreChannelFrame, { type: 'action' }>): Promise<void> {
    this.activeSessionId = frame.sessionId;
    const ac = new AbortController();
    this.activeAbort = ac;
    this.setStatus('working');

    let frontmostApp: string | null = null;
    let screenMeta: { width: number; height: number; sha256: string } | null = null;

    try {
      frontmostApp = await this.opts.driver.getFrontmostApp();
      const safety = checkAgentActionSafety({
        action: frame.action,
        frontmostApp,
        appTiers: this.opts.appTiers,
        ...(this.opts.defaultTier ? { defaultTier: this.opts.defaultTier } : {}),
        lastScreen: this.lastScreen,
      });
      if (!safety.ok) {
        this.sendFrame({
          type: 'result',
          id: frame.id,
          ok: false,
          error: safety.reason,
          frontmostApp,
          screen: null,
        });
        return;
      }

      if (frame.action.kind === 'screenshot') {
        const cap = await this.opts.driver.captureScreen();
        this.lastScreen = { width: cap.width, height: cap.height };
        screenMeta = { width: cap.width, height: cap.height, sha256: digestScreenshot(cap.pixels) };
      } else {
        await this.opts.driver.executeAction(frame.action, ac.signal);
        frontmostApp = await this.opts.driver.getFrontmostApp();
      }

      if (!ac.signal.aborted) {
        this.sendFrame({
          type: 'result',
          id: frame.id,
          ok: true,
          error: null,
          frontmostApp,
          screen: screenMeta,
        });
      }
    } catch (err) {
      if (!ac.signal.aborted) {
        this.sendFrame({
          type: 'result',
          id: frame.id,
          ok: false,
          error: err instanceof Error ? err.message.slice(0, 200) : 'action failed',
          frontmostApp,
          screen: null,
        });
      }
    } finally {
      if (this.activeAbort === ac) {
        this.activeAbort = null;
        this.setStatus('ready');
      }
    }
  }
}

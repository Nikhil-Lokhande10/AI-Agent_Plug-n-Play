import { type ChildProcessWithoutNullStreams, execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { sha256 } from '@wingman/shared';
import type { DesktopDriver, ScreenCapture, SessionState, StopReason } from './agent.js';
import { APPS, appName, isBlocked, processOf } from './apps.js';
import type { DesktopAction } from './safety.js';

// The real driver on Windows (ADR-129): native/WingmanDriver.cs, spoken to over JSON lines. It is built once per
// source version with the C# compiler that ships with Windows, into a folder only this user writes to.
const MAX_WIDTH = 1280;

export function buildDriver(source: string, binDir: string): string {
  const exe = join(binDir, `wingman-driver-${sha256(readFileSync(source, 'utf8')).slice(0, 16)}.exe`);
  if (existsSync(exe)) return exe;
  mkdirSync(binDir, { recursive: true });
  const fw = join(process.env.SystemRoot ?? 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319');
  const refs = [
    'UIAutomationClient',
    'UIAutomationTypes',
    'WindowsBase',
    'System.Web.Extensions',
    'System.Windows.Forms',
    'System.Drawing',
  ];
  const tmp = `${exe}.tmp`;
  execFileSync(
    join(fw, 'csc.exe'),
    [
      '/nologo',
      '/optimize',
      '/target:exe',
      `/out:${tmp}`,
      `/lib:${join(fw, 'WPF')}`,
      ...refs.map((r) => `/r:${r}.dll`),
      resolve(source), // this compiler only takes Windows-style paths
    ],
    { stdio: 'pipe', windowsHide: true },
  );
  renameSync(tmp, exe);
  return exe;
}

interface Reply {
  id?: number;
  ok?: boolean;
  value?: unknown;
  error?: string;
  event?: 'ready' | 'stop' | 'fatal';
  by?: StopReason;
}
interface Pending {
  resolve(v: unknown): void;
  reject(e: Error): void;
}

export class WindowsDriver implements DesktopDriver {
  /** Set by the caller: the user pressed Esc twice, clicked the indicator, or took the mouse or keyboard. */
  onStop: (by: StopReason) => void = () => {};
  /** Chrome profile folder (`Profile 6`) Wingman opens its own window in; Chrome's last used one when unset. */
  chromeProfile: string | null = null;
  #child: ChildProcessWithoutNullStreams;
  #pending = new Map<number, Pending>();
  #n = 0;

  private constructor(child: ChildProcessWithoutNullStreams) {
    this.#child = child;
  }

  static start(exe: string, spawnFn: (exe: string) => ChildProcessWithoutNullStreams = defaultSpawn) {
    return new Promise<WindowsDriver>((resolve, reject) => {
      const child = spawnFn(exe);
      const d = new WindowsDriver(child);
      child.on('error', reject);
      child.stderr.on('data', (b: Buffer) => process.stderr.write(b)); // driver diagnostics, no screen content
      child.on('exit', () => {
        reject(new Error('the Windows driver closed'));
        for (const p of d.#pending.values()) p.reject(new Error('the Windows driver closed'));
        d.#pending.clear();
        d.onStop('button');
      });
      createInterface({ input: child.stdout }).on('line', (line) => {
        const m = JSON.parse(line) as Reply;
        if (m.event === 'ready') resolve(d);
        else if (m.event === 'fatal') reject(new Error(m.error));
        else if (m.event === 'stop') d.onStop(m.by ?? 'hotkey');
        else if (m.id !== undefined) {
          const p = d.#pending.get(m.id);
          d.#pending.delete(m.id);
          if (m.ok) p?.resolve(m.value);
          else p?.reject(new Error(m.error ?? 'action failed'));
        }
      });
    });
  }

  #call(cmd: string, args: object = {}): Promise<unknown> {
    const id = ++this.#n;
    return new Promise((resolve, reject) => {
      this.#pending.set(id, { resolve, reject });
      this.#child.stdin.write(`${JSON.stringify({ id, cmd, ...args })}\n`);
    });
  }

  async getFrontmostApp() {
    return appName((await this.#call('front')) as string);
  }

  async captureScreen(visibleApps: string[]): Promise<ScreenCapture> {
    const processes = visibleApps
      .map((a) => (Object.hasOwn(APPS, a) ? (APPS[a]?.process ?? a) : a))
      .filter((p) => !isBlocked(p));
    const v = (await this.#call('capture', { processes, maxWidth: MAX_WIDTH })) as {
      width: number;
      height: number;
      png: string;
      secure: boolean;
      elements: NonNullable<ScreenCapture['elements']>;
      focus: { role: string; name: string } | null;
    };
    return {
      width: v.width,
      height: v.height,
      pixels: Buffer.from(v.png, 'base64'),
      secureField: v.secure,
      elements: v.elements,
      ...(v.focus ? { focus: v.focus } : {}),
    };
  }

  async executeAction(action: DesktopAction, signal: AbortSignal) {
    const halt = () => this.#child.stdin.write('{"id":0,"cmd":"halt"}\n');
    signal.addEventListener('abort', halt, { once: true });
    try {
      if (action.kind === 'open_app') {
        const known = Object.hasOwn(APPS, action.app) ? APPS[action.app] : undefined;
        if (!known) throw new Error(`Wingman does not know how to open ${action.app}`);
        await this.#call('open', {
          file: known.open,
          process: known.process,
          arguments:
            known.process === 'chrome' && this.chromeProfile ? `--profile-directory="${this.chromeProfile}"` : '',
        });
      } else if (action.kind === 'focus_app' || action.kind === 'close_app') {
        await this.#call(action.kind === 'focus_app' ? 'focus' : 'close', { process: processOf(action.app) });
      } else {
        const front = (await this.#call('front')) as string;
        if (isBlocked(front)) throw new Error('the window in front is never controlled by Wingman');
        await this.#call('act', { action });
      }
    } finally {
      signal.removeEventListener('abort', halt);
    }
  }

  async setSession(state: SessionState) {
    await this.#call('state', { state });
  }

  close() {
    this.onStop = () => {};
    this.#child.stdin.end();
  }
}

const defaultSpawn = (exe: string) => spawn(exe, [], { windowsHide: true });

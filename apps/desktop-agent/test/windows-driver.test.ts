import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import {
  APPS,
  appName,
  type ChannelSocket,
  checkAgentActionSafety,
  chromeProfileFolder,
  DesktopAgent,
  generateDeviceKeys,
  isBlocked,
  processOf,
  WindowsDriver,
} from '../src/index.js';

// The Windows driver bridge against a fake driver process. The real one is native/WingmanDriver.cs.
function fakeProcess(answer: (q: Record<string, unknown>) => unknown) {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const calls: Record<string, unknown>[] = [];
  const child = Object.assign(new EventEmitter(), { stdin, stdout, stderr: new PassThrough() });
  let buffer = '';
  stdin.on('data', (d) => {
    buffer += d;
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const l of lines) {
      const q = JSON.parse(l);
      calls.push(q);
      if (q.cmd === 'halt') continue;
      try {
        const value = answer(q);
        if (value !== undefined) stdout.write(`${JSON.stringify({ id: q.id, ok: true, value })}\n`);
      } catch (e) {
        stdout.write(`${JSON.stringify({ id: q.id, ok: false, error: (e as Error).message })}\n`);
      }
    }
  });
  const say = (m: object) => stdout.write(`${JSON.stringify(m)}\n`);
  const start = async () => {
    const p = WindowsDriver.start('driver.exe', () => child as unknown as ChildProcessWithoutNullStreams);
    say({ event: 'ready' });
    return p;
  };
  return { child, calls, say, start };
}
const signal = new AbortController().signal;

describe('apps', () => {
  it('names are keys into a fixed table; shells and system tools are never controlled', () => {
    expect(appName('notepad')).toBe('Notepad');
    expect(appName('SomeTool')).toBe('SomeTool');
    expect(appName('')).toBeNull();
    expect(appName('chrome-of-the-user')).toBe('Your own window'); // no policy or grant names it
    expect(processOf('Calculator')).toBe('CalculatorApp');
    for (const p of ['cmd', 'PowerShell', 'WindowsTerminal', 'explorer', 'regedit']) {
      expect(isBlocked(p)).toBe(true);
      expect(() => processOf(p)).toThrow('never controlled');
    }
    for (const a of Object.values(APPS)) expect(a.open).toMatch(/^[a-z]+\.exe$/);
  });

  it('finds a Chrome profile folder by its name, and only from the list', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'wm-chrome-')), 'Local State');
    writeFileSync(
      file,
      JSON.stringify({ profile: { info_cache: { Default: { name: 'work' }, 'Profile 6': { name: 'Tech' } } } }),
    );
    expect(chromeProfileFolder('tech', file)).toBe('Profile 6');
    expect(() => chromeProfileFolder('Other', file)).toThrow('It has: work, Tech');
  });

  it('refuses Windows-key shortcuts whatever the app', () => {
    const o = { frontmostApp: 'Notepad', appTiers: new Map(), defaultTier: 'full' as const, lastScreen: null };
    expect(checkAgentActionSafety({ ...o, action: { kind: 'key', keys: ['meta', 'r'] } }).ok).toBe(false);
    expect(checkAgentActionSafety({ ...o, action: { kind: 'key', keys: ['ctrl', 's'] } }).ok).toBe(true);
  });
});

describe('WindowsDriver', () => {
  it('captures only the granted apps and opens known apps only', async () => {
    const f = fakeProcess((q) =>
      q.cmd === 'capture'
        ? { width: 10, height: 5, png: Buffer.from('png').toString('base64'), secure: true, elements: [] }
        : q.cmd === 'front'
          ? 'CalculatorApp'
          : true,
    );
    const d = await f.start();
    expect(await d.getFrontmostApp()).toBe('Calculator');
    const cap = await d.captureScreen(['Calculator', 'powershell']);
    expect(cap).toMatchObject({ width: 10, height: 5, secureField: true, elements: [] });
    expect(Buffer.from(cap.pixels).toString()).toBe('png');
    expect(f.calls.at(-1)).toMatchObject({ processes: ['CalculatorApp'] }); // a blocked app is never made visible

    await d.executeAction({ kind: 'open_app', app: 'Calculator' }, signal);
    expect(f.calls.at(-1)).toMatchObject({ cmd: 'open', file: 'calc.exe', process: 'CalculatorApp' });
    d.chromeProfile = 'Profile 6';
    await d.executeAction({ kind: 'open_app', app: 'Google Chrome' }, signal);
    expect(f.calls.at(-1)).toMatchObject({ file: 'chrome.exe', arguments: '--profile-directory="Profile 6"' });
    const n = f.calls.length;
    await expect(d.executeAction({ kind: 'open_app', app: 'C:\\evil.exe' }, signal)).rejects.toThrow('does not know');
    await expect(d.executeAction({ kind: 'close_app', app: 'cmd' }, signal)).rejects.toThrow('never controlled');
    expect(f.calls).toHaveLength(n); // nothing reached the driver
    await d.executeAction({ kind: 'close_app', app: 'Calculator' }, signal);
    await d.executeAction({ kind: 'type', text: 'hi' }, signal);
    expect(f.calls.at(-1)).toMatchObject({ cmd: 'act', action: { kind: 'type', text: 'hi' } });
  });

  it('never acts while a shell is in front, and passes driver errors on', async () => {
    let front = 'WindowsTerminal';
    const f = fakeProcess((q) => {
      if (q.cmd === 'front') return front;
      throw new Error('Windows refused the input');
    });
    const d = await f.start();
    await expect(d.executeAction({ kind: 'type', text: 'dir' }, signal)).rejects.toThrow('never controlled');
    expect(f.calls.some((c) => c.cmd === 'act')).toBe(false);
    front = 'Notepad';
    await expect(d.executeAction({ kind: 'type', text: 'dir' }, signal)).rejects.toThrow('Windows refused');
  });

  it('a stop on the PC halts the running action and tells the core; nothing more runs in that task', async () => {
    const f = fakeProcess((q) =>
      q.cmd === 'front'
        ? 'Notepad'
        : q.cmd === 'capture'
          ? {
              width: 10,
              height: 5,
              png: 'AAAA',
              secure: false,
              elements: [{ id: 1, role: 'button', name: 'OK', x: 1, y: 1 }],
            }
          : q.cmd === 'act'
            ? undefined // still typing
            : true,
    );
    const d = await f.start();
    const sent: Record<string, unknown>[] = [];
    const listeners: Record<string, (e: { data: unknown }) => void> = {};
    const socket = {
      send: (s: string) => sent.push(JSON.parse(s)),
      close: () => {},
      addEventListener: (t: string, l: (e: { data: unknown }) => void) => {
        listeners[t] = l;
      },
    } as unknown as ChannelSocket;
    const agent = new DesktopAgent({
      deviceId: 'd',
      privateKeyPem: generateDeviceKeys().privateKeyPem,
      driver: d,
      appTiers: new Map(),
      defaultTier: 'full',
    });
    d.onStop = (by) => agent.triggerStop(by);
    agent.connect('ws://x', () => socket);
    const core = (m: object) => listeners.message?.({ data: JSON.stringify(m) });
    core({ type: 'ready' });
    core({ type: 'session', sessionId: 's1', state: 'working' });
    core({
      type: 'action',
      id: 'a1',
      sessionId: 's1',
      action: { kind: 'screenshot' },
      capture: true,
      visibleApps: ['Notepad'],
    });
    await vi.waitFor(() => expect(sent.at(-1)).toMatchObject({ id: 'a1', pixels: 'AAAA', secureField: false }));
    expect(sent.at(-1)).toMatchObject({ elements: [{ id: 1, name: 'OK' }] });
    core({ type: 'action', id: 'a2', sessionId: 's1', action: { kind: 'type', text: 'long' } });
    await vi.waitFor(() => expect(f.calls.some((c) => c.cmd === 'act')).toBe(true));

    f.say({ event: 'stop', by: 'hotkey' });
    await vi.waitFor(() => expect(sent.at(-1)).toEqual({ type: 'stopped', sessionId: 's1', by: 'hotkey' }));
    await vi.waitFor(() => expect(f.calls.some((c) => c.cmd === 'halt')).toBe(true));
    const n = f.calls.length;
    core({ type: 'action', id: 'a3', sessionId: 's1', action: { kind: 'type', text: 'more' } });
    await new Promise((r) => setTimeout(r, 30));
    expect(f.calls.slice(n).some((c) => c.cmd === 'act')).toBe(false);
  });

  it('a driver that dies or cannot hook the stop keys is an error, not a silent loss of control', async () => {
    const f = fakeProcess(() => undefined);
    const d = await f.start();
    const stop = vi.fn();
    d.onStop = stop;
    const waiting = d.getFrontmostApp();
    f.child.emit('exit');
    await expect(waiting).rejects.toThrow('closed');
    expect(stop).toHaveBeenCalled();

    const g = fakeProcess(() => undefined);
    const starting = WindowsDriver.start('x', () => g.child as unknown as ChildProcessWithoutNullStreams);
    g.say({ event: 'fatal', error: 'Windows refused the stop-key hook' });
    await expect(starting).rejects.toThrow('stop-key hook');
  });
});

import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiProblemError, type RuntimeClient, uiMessageForProblem } from './api.js';
import type { PcApp, PcConfirm, PcDevice, PcEvent, PcTask } from './types.js';

const GRANTS = 'wingman.apps';
const POLL_MS = 3000;

/** PC control in the chat (computer-use-v1 §6): the paired PC, the apps granted to a task, and the running task. */
export function usePcControl(client: RuntimeClient, enabled: boolean) {
  const [on, setOnState] = useState(false);
  const [device, setDevice] = useState<PcDevice | null>(null);
  const [apps, setApps] = useState<PcApp[]>([]);
  const [granted, setGranted] = useState<string[]>([]);
  const [tasks, setTasks] = useState<PcTask[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const abort = useRef<AbortController | null>(null);
  const count = useRef(0);

  // While PC mode is on, keep the connection state fresh: pairing finishes in another window.
  useEffect(() => {
    if (!on || !enabled) return;
    let live = true;
    const poll = () =>
      client.listDevices().then(
        (list) => live && setDevice(list.find((d) => d.connected) ?? list[0] ?? null),
        () => live && setDevice(null),
      );
    void poll();
    client.listPcApps().then(
      (list) => {
        if (!live) return;
        setApps(list);
        const kept = JSON.parse(localStorage.getItem(GRANTS) ?? '[]') as string[];
        setGranted(kept.filter((a) => list.some((x) => x.name === a)));
      },
      (e) => live && setError(e instanceof ApiProblemError ? uiMessageForProblem(e.problem) : null),
    );
    const timer = setInterval(poll, POLL_MS);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [on, enabled, client]);

  const setOn = useCallback((v: boolean) => {
    setError(null);
    setOnState(v);
  }, []);

  const toggleApp = useCallback((name: string) => {
    setGranted((prev) => {
      const next = prev.includes(name) ? prev.filter((a) => a !== name) : [...prev, name];
      localStorage.setItem(GRANTS, JSON.stringify(next));
      return next;
    });
  }, []);

  const start = useCallback(
    async (goal: string, after: number, model: string | null) => {
      if (!device?.connected || granted.length === 0 || abort.current) return;
      setError(null);
      const id = `task-${++count.current}`;
      const patch = (f: (t: PcTask) => Partial<PcTask>) =>
        setTasks((prev) => prev.map((t) => (t.id === id ? { ...t, ...f(t) } : t)));
      setTasks((prev) => [...prev, { id, goal, device: device.name, after, steps: [], confirm: null, done: null }]);
      const ac = new AbortController();
      abort.current = ac;
      setRunning(true);
      const onEvent = (e: PcEvent) => {
        if (e.event === 'cu.step') patch((t) => ({ steps: [...t.steps, e.data], confirm: null }));
        else if (e.event === 'cu.confirm') patch(() => ({ confirm: e.data }));
        else if (e.event === 'cu.done') patch(() => ({ done: e.data, confirm: null }));
      };
      let reason = 'The connection to Wingman was lost.';
      try {
        await client.runPcTask(
          { deviceId: device.id, goal, apps: granted, ...(model ? { model } : {}) },
          ac.signal,
          onEvent,
        );
      } catch (e) {
        if (e instanceof ApiProblemError) reason = uiMessageForProblem(e.problem);
      } finally {
        patch((t) =>
          t.done
            ? {}
            : {
                confirm: null,
                done: ac.signal.aborted
                  ? { outcome: 'stopped', reason: 'You stopped it.' }
                  : { outcome: 'failed', reason },
              },
        );
        abort.current = null;
        setRunning(false);
      }
    },
    [client, device, granted],
  );

  const stop = useCallback(() => abort.current?.abort(), []);
  const clearTasks = useCallback(() => {
    abort.current?.abort();
    setTasks([]);
  }, []);

  const decide = useCallback(
    async (c: PcConfirm, decision: 'approve' | 'deny') => {
      setTasks((prev) =>
        prev.map((t) => (t.confirm?.confirmationId === c.confirmationId ? { ...t, confirm: null } : t)),
      );
      try {
        await client.decidePcAction(c.confirmationId, decision);
      } catch (e) {
        setError(e instanceof ApiProblemError ? uiMessageForProblem(e.problem) : 'Your answer did not get through.');
      }
    },
    [client],
  );

  return { on, setOn, device, apps, granted, toggleApp, tasks, running, error, start, stop, clearTasks, decide };
}

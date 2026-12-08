import { resolve } from 'node:path';
import {
  type ConnectorHandle,
  invokeTool,
  packContext,
  runConformance,
  validateManifest,
  validatePackSet,
} from '@wingman/pack-kit';
import { fixedClock } from '@wingman/shared';
import { describe, expect, it } from 'vitest';
import { googlePack } from '../src/index.js';

const packDir = resolve(import.meta.dirname, '..');
const packsRoot = resolve(packDir, '..');

describe('T4.06 Google Workspace pack (pdrl.google)', () => {
  it('passes manifest validation and validates cleanly alongside sql, charts, and calc packs', () => {
    const g = validateManifest(packDir);
    expect(g.ok ? [] : g.errors).toEqual([]);
    const sql = validateManifest(resolve(packsRoot, 'sql'));
    const charts = validateManifest(resolve(packsRoot, 'charts'));
    const calc = validateManifest(resolve(packsRoot, 'calc'));
    if (g.ok && sql.ok && charts.ok && calc.ok) {
      expect(validatePackSet([sql.manifest, charts.manifest, calc.manifest, g.manifest])).toEqual([]);
    }
  });

  it('passes selfTest and strips connector when permissions.oauth is absent', async () => {
    const ctx = {
      tenant: { id: 't1', dataKey: null },
      user: { ref: 'u1' },
      locale: 'en-US',
      clock: fixedClock('2026-12-08T10:00:00Z'),
      logger: {
        info() {},
        warn() {},
        error() {},
        debug() {},
        trace() {},
        fatal() {},
        child() {
          return this;
        },
      } as never,
      config: {},
      signal: new AbortController().signal,
    };
    const res = await googlePack.selfTest?.(ctx);
    expect(res?.ok).toBe(true);
    const stripped = packContext(
      { ...googlePack.manifest, permissions: { connections: [], egress: [] } },
      {
        runId: 'r1',
        ...ctx,
        connector: { request: async () => ({ status: 200, json: {} }) },
      },
    );
    expect(stripped.connector).toBeUndefined();
  });

  it('executes Gmail search/read/draft/send, Calendar list/create/update, and Meet create via recorded fixtures and passes conformance', async () => {
    const v = validateManifest(packDir);
    if (!v.ok) throw new Error(`Manifest invalid: ${v.errors.join(', ')}`);
    const loaded = { manifest: v.manifest, schemas: v.schemas, module: googlePack };
    const calls: Array<{ connector: string; url: string; method: string; body?: unknown }> = [];
    const connector: ConnectorHandle = {
      async request(conn, url, init) {
        calls.push({ connector: conn, url, method: init.method, body: init.body });
        if (url.includes('/gmail/v1/users/me/messages?')) {
          return { status: 200, json: { messages: [{ id: 'msg_1' }] } };
        }
        if (url.includes('/gmail/v1/users/me/messages/msg_1')) {
          return {
            status: 200,
            json: {
              id: 'msg_1',
              snippet: 'Q4 revenue attached',
              payload: {
                headers: [
                  { name: 'From', value: 'ops@example.com' },
                  { name: 'Subject', value: 'Q4 Report' },
                  { name: 'Date', value: 'Tue, 8 Dec 2026 10:00:00 +0000' },
                ],
              },
            },
          };
        }
        if (url.endsWith('/gmail/v1/users/me/drafts')) {
          return { status: 200, json: { id: 'draft_1' } };
        }
        if (url.endsWith('/gmail/v1/users/me/messages/send')) {
          return { status: 200, json: { id: 'sent_1' } };
        }
        if (url.includes('/calendar/v3/calendars/primary/events?timeMin=')) {
          return {
            status: 200,
            json: {
              items: [
                {
                  id: 'ev_1',
                  summary: 'Ops Sync',
                  start: { dateTime: '2026-12-09T10:00:00Z' },
                  end: { dateTime: '2026-12-09T10:30:00Z' },
                  hangoutLink: 'https://meet.google.com/abc-defg-hij',
                },
              ],
            },
          };
        }
        if (url.includes('/calendar/v3/calendars/primary/events?conferenceDataVersion=1')) {
          return { status: 200, json: { id: 'ev_2', hangoutLink: 'https://meet.google.com/xyz-uvwx-rst' } };
        }
        if (url.endsWith('/calendar/v3/calendars/primary/events/ev_1')) {
          return { status: 200, json: { id: 'ev_1' } };
        }
        if (url.endsWith('/v2/spaces')) {
          return {
            status: 200,
            json: {
              name: 'spaces/s1',
              meetingUri: 'https://meet.google.com/new-meet-url',
              meetingCode: 'new-meet-url',
            },
          };
        }
        return { status: 404, json: null };
      },
    };

    const ctx = {
      runId: '01938a6e-5000-7c00-9000-000000000011',
      tenant: { id: 't1', dataKey: null },
      user: { ref: 'u1' },
      locale: 'en-US',
      clock: fixedClock('2026-12-08T10:00:00Z'),
      logger: {
        info() {},
        warn() {},
        error() {},
        debug() {},
        trace() {},
        fatal() {},
        child() {
          return this;
        },
      } as never,
      config: {},
      connector,
      signal: new AbortController().signal,
    };

    const search = await invokeTool(loaded, 'gmail_search', { query: 'Q4 Report' }, ctx);
    expect(search.status).toBe('ok');
    expect(search.blocks[1]?.type).toBe('table');

    const read = await invokeTool(loaded, 'gmail_read', { messageId: 'msg_1' }, ctx);
    expect(read.status).toBe('ok');
    expect(read.blocks[0]).toMatchObject({ type: 'text' });

    const draft = await invokeTool(
      loaded,
      'gmail_draft',
      { to: ['ops@example.com'], subject: 'Draft', body: 'Hello team' },
      ctx,
    );
    expect(draft.status).toBe('ok');

    const sent = await invokeTool(
      loaded,
      'gmail_send',
      { to: ['ops@example.com'], subject: 'Sent', body: 'Hello team' },
      ctx,
    );
    expect(sent.status).toBe('ok');

    const cal = await invokeTool(
      loaded,
      'calendar_list',
      { timeMin: '2026-12-08T00:00:00Z', timeMax: '2026-12-10T00:00:00Z' },
      ctx,
    );
    expect(cal.status).toBe('ok');
    expect(cal.blocks[1]?.type).toBe('table');

    const createdEv = await invokeTool(
      loaded,
      'calendar_create_event',
      {
        summary: 'Weekly Review',
        start: '2026-12-10T10:00:00Z',
        end: '2026-12-10T10:30:00Z',
        addMeetLink: true,
      },
      ctx,
    );
    expect(createdEv.status).toBe('ok');

    const updatedEv = await invokeTool(
      loaded,
      'calendar_update_event',
      { eventId: 'ev_1', summary: 'Ops Sync (Updated)' },
      ctx,
    );
    expect(updatedEv.status).toBe('ok');

    const meet = await invokeTool(loaded, 'meet_create_space', { accessType: 'TRUSTED' }, ctx);
    expect(meet.status).toBe('ok');
    expect(meet.blocks[0]).toMatchObject({
      type: 'text',
      text: expect.stringContaining('https://meet.google.com/new-meet-url'),
    });
    expect(calls.every((c) => c.connector === 'google')).toBe(true);

    const conf = await runConformance(packDir, {
      module: googlePack,
      fixtures: [
        { tool: 'gmail_search', input: { query: 'Q4 Report' } },
        { tool: 'gmail_read', input: { messageId: 'msg_1' } },
        { tool: 'gmail_draft', input: { to: ['ops@example.com'], subject: 'Draft', body: 'Hello' } },
        { tool: 'gmail_send', input: { to: ['ops@example.com'], subject: 'Sent', body: 'Hello' } },
        { tool: 'calendar_list', input: { timeMin: '2026-12-08T00:00:00Z', timeMax: '2026-12-10T00:00:00Z' } },
        {
          tool: 'calendar_create_event',
          input: { summary: 'Weekly Review', start: '2026-12-10T10:00:00Z', end: '2026-12-10T10:30:00Z' },
        },
        { tool: 'calendar_update_event', input: { eventId: 'ev_1', summary: 'Updated' } },
        { tool: 'meet_create_space', input: { accessType: 'TRUSTED' } },
      ],
      ctx,
    });
    expect(conf.checks.filter((c) => !c.ok)).toEqual([]);
    expect(conf.ok).toBe(true);
  });
});

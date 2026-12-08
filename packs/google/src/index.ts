import type { PackManifest, PackModule } from '@wingman/pack-kit';
import manifestJson from '../in.pdrl.agent/manifest.json' with { type: 'json' };
import {
  calendarCreateEvent,
  calendarList,
  calendarUpdateEvent,
  gmailDraft,
  gmailRead,
  gmailSearch,
  gmailSend,
  meetCreateSpace,
} from './tools.js';

export * from './schemas.js';

export const manifest = manifestJson as unknown as PackManifest;

export const tools: PackModule['tools'] = {
  gmail_search: gmailSearch,
  gmail_read: gmailRead,
  gmail_draft: gmailDraft,
  gmail_send: gmailSend,
  calendar_list: calendarList,
  calendar_create_event: calendarCreateEvent,
  calendar_update_event: calendarUpdateEvent,
  meet_create_space: meetCreateSpace,
};

export const selfTest: PackModule['selfTest'] = async () => {
  const checks = [
    { name: 'declares google oauth permission', ok: manifest.permissions.oauth?.includes('google') ?? false },
    {
      name: 'all write tools have sideEffects=true',
      ok: manifest.tools.every((t) => (t.risk === 'read' ? true : t.cache.sideEffects)),
    },
  ];
  return { ok: checks.every((c) => c.ok), checks };
};

export const googlePack: PackModule = { manifest, tools, selfTest };

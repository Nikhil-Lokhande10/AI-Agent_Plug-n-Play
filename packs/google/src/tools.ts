import type { ConnectorHandle, ToolContext, ToolHandler } from '@wingman/pack-kit';
import { problem, WingmanError } from '@wingman/shared';
import type {
  CalendarCreateEventInput,
  CalendarListInput,
  CalendarUpdateEventInput,
  GmailComposeInput,
  GmailReadInput,
  GmailSearchInput,
  MeetCreateSpaceInput,
} from './schemas.js';

const GMAIL_BASE = 'https://gmail.googleapis.com/gmail/v1/users/me';
const CAL_BASE = 'https://www.googleapis.com/calendar/v3/calendars/primary/events';
const MEET_BASE = 'https://meet.googleapis.com/v2/spaces';

function requireConnector(ctx: ToolContext): ConnectorHandle {
  if (!ctx.connector) throw new WingmanError('FORBIDDEN', 'google connector is not granted to this pack');
  return ctx.connector;
}

function apiErrorResult(status: number, service: string) {
  const code = status === 401 ? 'UNAUTHENTICATED' : status === 404 ? 'NOT_FOUND' : 'SOURCE_UNAVAILABLE';
  return {
    status: 'error' as const,
    blocks: [{ type: 'error' as const, problem: problem(code, `${service} returned HTTP ${status}`) }],
    auditDetails: { service, httpStatus: status },
  };
}

function encodeMimeBase64Url(input: GmailComposeInput): string {
  const cleanHeader = (v: string) => v.replace(/[\r\n]+/g, ' ').trim();
  const lines = [
    `To: ${input.to.map(cleanHeader).join(', ')}`,
    ...(input.cc && input.cc.length > 0 ? [`Cc: ${input.cc.map(cleanHeader).join(', ')}`] : []),
    `Subject: ${cleanHeader(input.subject)}`,
    'Content-Type: text/plain; charset="UTF-8"',
    '',
    input.body,
  ];
  return Buffer.from(lines.join('\r\n'), 'utf8').toString('base64url');
}

interface GmailMessagePayload {
  id?: string;
  threadId?: string;
  snippet?: string;
  payload?: {
    headers?: Array<{ name?: string; value?: string }>;
  };
}

function headerValue(msg: GmailMessagePayload, name: string): string {
  const lower = name.toLowerCase();
  const found = msg.payload?.headers?.find((h) => h.name?.toLowerCase() === lower);
  return found?.value ?? '';
}

export const gmailSearch: ToolHandler = async (raw, ctx) => {
  const input = raw as GmailSearchInput;
  const conn = requireConnector(ctx);
  const qs = new URLSearchParams({ q: input.query, maxResults: String(input.maxResults ?? 10) });
  const list = await conn.request('google', `${GMAIL_BASE}/messages?${qs.toString()}`, { method: 'GET' });
  if (list.status < 200 || list.status >= 300) return apiErrorResult(list.status, 'Gmail');

  const body = (list.json ?? {}) as { messages?: Array<{ id?: string }> };
  const ids = (body.messages ?? []).map((m) => m.id).filter((id): id is string => typeof id === 'string');
  if (ids.length === 0) {
    return {
      status: 'ok',
      blocks: [{ type: 'text', text: `No Gmail messages matched "${input.query}".` }],
      auditDetails: { count: 0 },
    };
  }

  const rows: string[][] = [];
  for (const id of ids.slice(0, 10)) {
    const msgRes = await conn.request(
      'google',
      `${GMAIL_BASE}/messages/${encodeURIComponent(id)}?format=metadata&metadataHeaders=Subject&metadataHeaders=From&metadataHeaders=Date`,
      { method: 'GET' },
    );
    if (msgRes.status >= 200 && msgRes.status < 300 && msgRes.json) {
      const m = msgRes.json as GmailMessagePayload;
      rows.push([
        m.id ?? id,
        headerValue(m, 'Date'),
        headerValue(m, 'From'),
        headerValue(m, 'Subject'),
        m.snippet ?? '',
      ]);
    }
  }

  return {
    status: 'ok',
    blocks: [
      { type: 'text', text: `Found ${rows.length} Gmail message(s) matching "${input.query}".` },
      {
        type: 'table',
        datasetId: `ds_gmail_${ctx.runId.slice(0, 8)}`,
        columns: [
          { key: 'id', label: 'Message ID', kind: 'dimension', dataType: 'string', unit: null, decimals: null },
          { key: 'date', label: 'Date', kind: 'dimension', dataType: 'string', unit: null, decimals: null },
          { key: 'from', label: 'From', kind: 'dimension', dataType: 'string', unit: null, decimals: null },
          { key: 'subject', label: 'Subject', kind: 'dimension', dataType: 'string', unit: null, decimals: null },
          { key: 'snippet', label: 'Snippet', kind: 'dimension', dataType: 'string', unit: null, decimals: null },
        ],
        rows,
        rowCount: rows.length,
        truncated: ids.length > rows.length,
      },
    ],
    auditDetails: { count: rows.length },
  };
};

export const gmailRead: ToolHandler = async (raw, ctx) => {
  const input = raw as GmailReadInput;
  const conn = requireConnector(ctx);
  const res = await conn.request(
    'google',
    `${GMAIL_BASE}/messages/${encodeURIComponent(input.messageId)}?format=full`,
    { method: 'GET' },
  );
  if (res.status < 200 || res.status >= 300 || !res.json) return apiErrorResult(res.status, 'Gmail');
  const m = res.json as GmailMessagePayload;
  const from = headerValue(m, 'From');
  const subject = headerValue(m, 'Subject');
  const date = headerValue(m, 'Date');
  const summary = [
    subject ? `Subject: ${subject}` : 'Subject: (no subject)',
    from ? `From: ${from}` : null,
    date ? `Date: ${date}` : null,
    m.snippet ?? '',
  ]
    .filter(Boolean)
    .join('\n');

  return {
    status: 'ok',
    blocks: [{ type: 'text', text: summary }],
    auditDetails: { messageId: input.messageId },
  };
};

export const gmailDraft: ToolHandler = async (raw, ctx) => {
  const input = raw as GmailComposeInput;
  const conn = requireConnector(ctx);
  const res = await conn.request('google', `${GMAIL_BASE}/drafts`, {
    method: 'POST',
    body: { message: { raw: encodeMimeBase64Url(input) } },
  });
  if (res.status < 200 || res.status >= 300) return apiErrorResult(res.status, 'Gmail');
  const data = (res.json ?? {}) as { id?: string };
  return {
    status: 'ok',
    blocks: [
      {
        type: 'text',
        text: `Created Gmail draft (${data.id ?? 'draft'}) to ${input.to.join(', ')} with subject "${input.subject}".`,
      },
    ],
    auditDetails: { draftId: data.id ?? null, recipientCount: input.to.length },
  };
};

export const gmailSend: ToolHandler = async (raw, ctx) => {
  const input = raw as GmailComposeInput;
  const conn = requireConnector(ctx);
  const res = await conn.request('google', `${GMAIL_BASE}/messages/send`, {
    method: 'POST',
    body: { raw: encodeMimeBase64Url(input) },
  });
  if (res.status < 200 || res.status >= 300) return apiErrorResult(res.status, 'Gmail');
  const data = (res.json ?? {}) as { id?: string };
  return {
    status: 'ok',
    blocks: [
      {
        type: 'text',
        text: `Sent email (${data.id ?? 'sent'}) to ${input.to.join(', ')} with subject "${input.subject}".`,
      },
    ],
    auditDetails: { messageId: data.id ?? null, recipientCount: input.to.length },
  };
};

export const calendarList: ToolHandler = async (raw, ctx) => {
  const input = raw as CalendarListInput;
  const conn = requireConnector(ctx);
  const qs = new URLSearchParams({
    timeMin: input.timeMin,
    timeMax: input.timeMax,
    singleEvents: 'true',
    orderBy: 'startTime',
    maxResults: String(input.maxResults ?? 20),
  });
  const res = await conn.request('google', `${CAL_BASE}?${qs.toString()}`, { method: 'GET' });
  if (res.status < 200 || res.status >= 300) return apiErrorResult(res.status, 'Google Calendar');
  const data = (res.json ?? {}) as {
    items?: Array<{
      id?: string;
      summary?: string;
      start?: { dateTime?: string; date?: string };
      end?: { dateTime?: string; date?: string };
      hangoutLink?: string;
    }>;
  };
  const items = data.items ?? [];
  if (items.length === 0) {
    return {
      status: 'ok',
      blocks: [{ type: 'text', text: 'No calendar events found in that time window.' }],
      auditDetails: { count: 0 },
    };
  }
  const rows = items.map((ev) => [
    ev.id ?? '',
    ev.summary ?? '(untitled)',
    ev.start?.dateTime ?? ev.start?.date ?? '',
    ev.end?.dateTime ?? ev.end?.date ?? '',
    ev.hangoutLink ?? null,
  ]);
  return {
    status: 'ok',
    blocks: [
      { type: 'text', text: `Found ${rows.length} calendar event(s).` },
      {
        type: 'table',
        datasetId: `ds_gcal_${ctx.runId.slice(0, 8)}`,
        columns: [
          { key: 'id', label: 'Event ID', kind: 'dimension', dataType: 'string', unit: null, decimals: null },
          { key: 'summary', label: 'Event', kind: 'dimension', dataType: 'string', unit: null, decimals: null },
          { key: 'start', label: 'Start', kind: 'dimension', dataType: 'date', unit: null, decimals: null },
          { key: 'end', label: 'End', kind: 'dimension', dataType: 'date', unit: null, decimals: null },
          { key: 'meet_link', label: 'Meet Link', kind: 'dimension', dataType: 'string', unit: null, decimals: null },
        ],
        rows,
        rowCount: rows.length,
        truncated: false,
      },
    ],
    auditDetails: { count: rows.length },
  };
};

export const calendarCreateEvent: ToolHandler = async (raw, ctx) => {
  const input = raw as CalendarCreateEventInput;
  const conn = requireConnector(ctx);
  const body: Record<string, unknown> = {
    summary: input.summary,
    start: { dateTime: input.start },
    end: { dateTime: input.end },
    ...(input.description ? { description: input.description } : {}),
    ...(input.attendees ? { attendees: input.attendees.map((email) => ({ email })) } : {}),
    ...(input.addMeetLink
      ? {
          conferenceData: {
            createRequest: {
              requestId: ctx.runId,
              conferenceSolutionKey: { type: 'hangoutsMeet' },
            },
          },
        }
      : {}),
  };
  const qs = input.addMeetLink ? '?conferenceDataVersion=1' : '';
  const res = await conn.request('google', `${CAL_BASE}${qs}`, { method: 'POST', body });
  if (res.status < 200 || res.status >= 300) return apiErrorResult(res.status, 'Google Calendar');
  const created = (res.json ?? {}) as { id?: string; hangoutLink?: string };
  return {
    status: 'ok',
    blocks: [
      {
        type: 'text',
        text: `Created event "${input.summary}" (${created.id ?? 'created'})${created.hangoutLink ? ` · Meet: ${created.hangoutLink}` : ''}.`,
      },
    ],
    auditDetails: { eventId: created.id ?? null, hasMeetLink: Boolean(created.hangoutLink) },
  };
};

export const calendarUpdateEvent: ToolHandler = async (raw, ctx) => {
  const input = raw as CalendarUpdateEventInput;
  const conn = requireConnector(ctx);
  const body: Record<string, unknown> = {
    ...(input.summary ? { summary: input.summary } : {}),
    ...(input.start ? { start: { dateTime: input.start } } : {}),
    ...(input.end ? { end: { dateTime: input.end } } : {}),
    ...(input.description !== undefined ? { description: input.description } : {}),
  };
  const res = await conn.request('google', `${CAL_BASE}/${encodeURIComponent(input.eventId)}`, {
    method: 'PATCH',
    body,
  });
  if (res.status < 200 || res.status >= 300) return apiErrorResult(res.status, 'Google Calendar');
  const updated = (res.json ?? {}) as { id?: string };
  return {
    status: 'ok',
    blocks: [{ type: 'text', text: `Updated calendar event ${updated.id ?? input.eventId}.` }],
    auditDetails: { eventId: updated.id ?? input.eventId },
  };
};

export const meetCreateSpace: ToolHandler = async (raw, ctx) => {
  const input = raw as MeetCreateSpaceInput;
  const conn = requireConnector(ctx);
  const body = input.accessType ? { config: { accessType: input.accessType } } : {};
  const res = await conn.request('google', MEET_BASE, { method: 'POST', body });
  if (res.status < 200 || res.status >= 300) return apiErrorResult(res.status, 'Google Meet');
  const space = (res.json ?? {}) as { name?: string; meetingUri?: string; meetingCode?: string };
  return {
    status: 'ok',
    blocks: [
      {
        type: 'text',
        text: `Created Google Meet link: ${space.meetingUri ?? space.name ?? 'ready'}${space.meetingCode ? ` (code: ${space.meetingCode})` : ''}.`,
      },
    ],
    auditDetails: { meetingCode: space.meetingCode ?? null },
  };
};

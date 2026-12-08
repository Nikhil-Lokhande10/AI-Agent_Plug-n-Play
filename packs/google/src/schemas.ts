import Type, { type Static } from 'typebox';

const strict = { additionalProperties: false } as const;
const Email = Type.String({ format: 'email', maxLength: 254 });
const IsoInstant = Type.String({ format: 'date-time', maxLength: 64 });
const SafeId = Type.String({ pattern: '^[A-Za-z0-9._-]{1,128}$' });

export const GmailSearchInputSchema = Type.Object(
  {
    query: Type.String({ minLength: 1, maxLength: 300 }),
    maxResults: Type.Optional(Type.Integer({ minimum: 1, maximum: 20 })),
  },
  strict,
);
export type GmailSearchInput = Static<typeof GmailSearchInputSchema>;

export const GmailReadInputSchema = Type.Object(
  {
    messageId: SafeId,
  },
  strict,
);
export type GmailReadInput = Static<typeof GmailReadInputSchema>;

export const GmailComposeInputSchema = Type.Object(
  {
    to: Type.Array(Email, { minItems: 1, maxItems: 10 }),
    cc: Type.Optional(Type.Array(Email, { maxItems: 10 })),
    subject: Type.String({ minLength: 1, maxLength: 200 }),
    body: Type.String({ minLength: 1, maxLength: 4000 }),
  },
  strict,
);
export type GmailComposeInput = Static<typeof GmailComposeInputSchema>;

export const CalendarListInputSchema = Type.Object(
  {
    timeMin: IsoInstant,
    timeMax: IsoInstant,
    maxResults: Type.Optional(Type.Integer({ minimum: 1, maximum: 50 })),
  },
  strict,
);
export type CalendarListInput = Static<typeof CalendarListInputSchema>;

export const CalendarCreateEventInputSchema = Type.Object(
  {
    summary: Type.String({ minLength: 1, maxLength: 200 }),
    start: IsoInstant,
    end: IsoInstant,
    attendees: Type.Optional(Type.Array(Email, { maxItems: 20 })),
    description: Type.Optional(Type.String({ maxLength: 2000 })),
    addMeetLink: Type.Optional(Type.Boolean()),
  },
  strict,
);
export type CalendarCreateEventInput = Static<typeof CalendarCreateEventInputSchema>;

export const CalendarUpdateEventInputSchema = Type.Object(
  {
    eventId: SafeId,
    summary: Type.Optional(Type.String({ minLength: 1, maxLength: 200 })),
    start: Type.Optional(IsoInstant),
    end: Type.Optional(IsoInstant),
    description: Type.Optional(Type.String({ maxLength: 2000 })),
  },
  strict,
);
export type CalendarUpdateEventInput = Static<typeof CalendarUpdateEventInputSchema>;

export const MeetCreateSpaceInputSchema = Type.Object(
  {
    accessType: Type.Optional(Type.Union([Type.Literal('OPEN'), Type.Literal('TRUSTED'), Type.Literal('RESTRICTED')])),
  },
  strict,
);
export type MeetCreateSpaceInput = Static<typeof MeetCreateSpaceInputSchema>;

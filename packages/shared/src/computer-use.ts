import Type, { type Static } from 'typebox';

// Computer-use contract v1 (docs/contracts/computer-use-v1.md, Wave 3 C): the typed actions the planner may
// propose, the per-application permission tiers, and the messages on the device channel. The model writes an
// action specification; deterministic code validates it against this schema, the screen and the app's tier.

const strict = { additionalProperties: false } as const;
const Px = Type.Integer({ minimum: 0, maximum: 16_384 });
const AppId = Type.String({ pattern: '^[A-Za-z0-9._ -]{1,128}$' });
/** Keys a `key` action may press: named keys and single printable characters, with modifiers. */
export const KEY_NAMES = [
  'enter',
  'tab',
  'escape',
  'backspace',
  'delete',
  'space',
  'up',
  'down',
  'left',
  'right',
  'home',
  'end',
  'pageup',
  'pagedown',
  'ctrl',
  'shift',
  'alt',
  'meta',
  'f1',
  'f2',
  'f3',
  'f4',
  'f5',
  'f6',
  'f7',
  'f8',
  'f9',
  'f10',
  'f11',
  'f12',
] as const;
const Key = Type.Union([Type.Enum(KEY_NAMES), Type.String({ pattern: '^[a-z0-9]$' })]);

export const ActionSchema = Type.Union([
  Type.Object({ kind: Type.Literal('screenshot') }, strict),
  Type.Object({ kind: Type.Literal('move'), x: Px, y: Px }, strict),
  Type.Object(
    {
      kind: Type.Literal('click'),
      x: Px,
      y: Px,
      button: Type.Union([Type.Literal('left'), Type.Literal('right'), Type.Literal('middle')]),
      count: Type.Integer({ minimum: 1, maximum: 2 }),
    },
    strict,
  ),
  Type.Object({ kind: Type.Literal('drag'), x: Px, y: Px, toX: Px, toY: Px }, strict),
  Type.Object(
    {
      kind: Type.Literal('scroll'),
      x: Px,
      y: Px,
      dx: Type.Integer({ minimum: -50, maximum: 50 }),
      dy: Type.Integer({ minimum: -50, maximum: 50 }),
    },
    strict,
  ),
  Type.Object({ kind: Type.Literal('type'), text: Type.String({ minLength: 1, maxLength: 500 }) }, strict),
  Type.Object({ kind: Type.Literal('key'), keys: Type.Array(Key, { minItems: 1, maxItems: 4 }) }, strict),
  Type.Object({ kind: Type.Literal('wait'), ms: Type.Integer({ minimum: 100, maximum: 5000 }) }, strict),
  Type.Object({ kind: Type.Literal('open_app'), app: AppId }, strict),
  Type.Object({ kind: Type.Literal('focus_app'), app: AppId }, strict),
  Type.Object({ kind: Type.Literal('close_app'), app: AppId }, strict),
]);
export type Action = Static<typeof ActionSchema>;

/** The largest channel frame: a result carrying a full-HD PNG. Everything else is far smaller. */
export const MAX_FRAME_BYTES = 8 * 1024 * 1024;

/** Per-application tiers (FR-CU-04): none hides the app; view allows screenshots; click adds pointer actions; full adds typing, keys and opening or closing apps. */
export const TIERS = ['none', 'view', 'click', 'full'] as const;
export type Tier = (typeof TIERS)[number];
const NEEDS: Record<Action['kind'], Tier> = {
  screenshot: 'view',
  wait: 'view',
  move: 'click',
  click: 'click',
  drag: 'click',
  scroll: 'click',
  type: 'full',
  key: 'full',
  open_app: 'full',
  focus_app: 'view',
  close_app: 'full',
};
export const tierAllows = (tier: Tier, action: Action) => TIERS.indexOf(tier) >= TIERS.indexOf(NEEDS[action.kind]);

/** Pointer actions must land on the last screenshot (FR-CU-02 grounding). */
export function inBounds(action: Action, screen: { width: number; height: number }): boolean {
  const pts =
    action.kind === 'drag'
      ? [
          [action.x, action.y],
          [action.toX, action.toY],
        ]
      : 'x' in action
        ? [[action.x, action.y]]
        : [];
  return pts.every(([x, y]) => (x as number) < screen.width && (y as number) < screen.height);
}

// ── device channel messages (JSON text frames over an authenticated WebSocket) ──

const Id = Type.String({ minLength: 1, maxLength: 64 });

/** Core → desktop agent. */
export const CoreMessageSchema = Type.Union([
  Type.Object({ type: Type.Literal('challenge'), nonce: Type.String({ pattern: '^[A-Za-z0-9_-]{43}$' }) }, strict),
  Type.Object({ type: Type.Literal('ready') }, strict),
  Type.Object(
    {
      type: Type.Literal('action'),
      id: Id,
      sessionId: Id,
      action: ActionSchema,
      /** T5.04: attach the screen's pixels to the result (only for a local vision model; computer-use-v1 §4). */
      capture: Type.Optional(Type.Boolean()),
      /** The apps this session may see; the agent blacks out every other window before anything is sent (§6). */
      visibleApps: Type.Optional(Type.Array(AppId, { maxItems: 50 })),
    },
    strict,
  ),
  Type.Object({ type: Type.Literal('stop'), sessionId: Id }, strict),
  /** Drives the on-screen indicator; while `waiting` for a confirmation the user's own input is not a takeover. */
  Type.Object(
    {
      type: Type.Literal('session'),
      sessionId: Id,
      state: Type.Union([Type.Literal('working'), Type.Literal('waiting'), Type.Literal('ended')]),
    },
    strict,
  ),
]);
export type CoreMessage = Static<typeof CoreMessageSchema>;

/** A control on the screen, read by the agent (UI Automation). The model names it by id; code knows where it is. */
export const ScreenElementSchema = Type.Object(
  {
    id: Type.Integer({ minimum: 1, maximum: 200 }),
    role: Type.String({ maxLength: 20 }),
    name: Type.String({ maxLength: 80 }),
    /** Centre of the control, in screenshot pixels. */
    x: Px,
    y: Px,
    /** Size, to tell which control a point lands on. */
    w: Type.Optional(Px),
    h: Type.Optional(Px),
    /** Text in a field, editor or page, read exactly instead of from the picture. Never for password fields. */
    value: Type.Optional(Type.String({ maxLength: 3000 })),
  },
  strict,
);
export type ScreenElement = Static<typeof ScreenElementSchema>;

/** Desktop agent → core. Screenshots stay on the device unless policy allows sending them; digests are always sent. */
export const AgentMessageSchema = Type.Union([
  Type.Object(
    {
      type: Type.Literal('hello'),
      deviceId: Id,
      /** Ed25519 signature (base64url) of `wingman-device-v1|<deviceId>|<nonce>`. */
      signature: Type.String({ pattern: '^[A-Za-z0-9_-]{86}$' }),
    },
    strict,
  ),
  Type.Object(
    {
      type: Type.Literal('result'),
      id: Id,
      ok: Type.Boolean(),
      error: Type.Union([Type.String({ maxLength: 200 }), Type.Null()]),
      frontmostApp: Type.Union([AppId, Type.Null()]),
      screen: Type.Union([
        Type.Object(
          {
            width: Type.Integer({ minimum: 1 }),
            height: Type.Integer({ minimum: 1 }),
            sha256: Type.String({ pattern: '^[0-9a-f]{64}$' }),
          },
          strict,
        ),
        Type.Null(),
      ]),
      /** Base64 PNG of the screen after masking; only when the action asked for `capture`. */
      pixels: Type.Optional(Type.String({ minLength: 8, maxLength: 8_000_000 })),
      /** T5.05: the focused control is a password field (UI Automation IsPassword); typing there is handed back. */
      secureField: Type.Optional(Type.Boolean()),
      /** The control that has the keyboard, when the app in front is visible to this session. */
      focus: Type.Optional(
        Type.Object({ role: Type.String({ maxLength: 20 }), name: Type.String({ maxLength: 80 }) }, strict),
      ),
      /** Controls of the app in front, when it is visible to this session. */
      elements: Type.Optional(Type.Array(ScreenElementSchema, { maxItems: 200 })),
    },
    strict,
  ),
  Type.Object(
    {
      type: Type.Literal('stopped'),
      sessionId: Id,
      by: Type.Union([Type.Literal('hotkey'), Type.Literal('button'), Type.Literal('takeover')]),
    },
    strict,
  ),
]);
export type AgentMessage = Static<typeof AgentMessageSchema>;

/** The exact bytes a device signs to authenticate the channel. */
export const deviceProof = (deviceId: string, nonce: string) => `wingman-device-v1|${deviceId}|${nonce}`;

import { sha256 } from '@wingman/shared';

export type ActionKind =
  | 'screenshot'
  | 'move'
  | 'click'
  | 'drag'
  | 'scroll'
  | 'type'
  | 'key'
  | 'wait'
  | 'open_app'
  | 'focus_app'
  | 'close_app';

export type DesktopAction =
  | { kind: 'screenshot' }
  | { kind: 'move'; x: number; y: number }
  | { kind: 'click'; x: number; y: number; button: 'left' | 'right' | 'middle'; count: number }
  | { kind: 'drag'; x: number; y: number; toX: number; toY: number }
  | { kind: 'scroll'; x: number; y: number; dx: number; dy: number }
  | { kind: 'type'; text: string }
  | { kind: 'key'; keys: string[] }
  | { kind: 'wait'; ms: number }
  | { kind: 'open_app'; app: string }
  | { kind: 'focus_app'; app: string }
  | { kind: 'close_app'; app: string };

export const TIERS = ['none', 'view', 'click', 'full'] as const;
export type AppTier = (typeof TIERS)[number];

const REQUIRED_TIER: Record<ActionKind, AppTier> = {
  screenshot: 'view',
  wait: 'view',
  focus_app: 'view',
  move: 'click',
  click: 'click',
  drag: 'click',
  scroll: 'click',
  type: 'full',
  key: 'full',
  open_app: 'full',
  close_app: 'full',
};

export interface ScreenBounds {
  width: number;
  height: number;
}

export function isTierAllowed(tier: AppTier, action: DesktopAction): boolean {
  return TIERS.indexOf(tier) >= TIERS.indexOf(REQUIRED_TIER[action.kind]);
}

export function isActionInBounds(action: DesktopAction, screen: ScreenBounds | null): boolean {
  if (action.kind === 'screenshot' || action.kind === 'wait' || action.kind === 'type' || action.kind === 'key') {
    return true;
  }
  if (action.kind === 'open_app' || action.kind === 'focus_app' || action.kind === 'close_app') {
    return true;
  }
  if (!screen) return false;
  if (action.kind === 'drag') {
    return (
      action.x >= 0 &&
      action.y >= 0 &&
      action.x < screen.width &&
      action.y < screen.height &&
      action.toX >= 0 &&
      action.toY >= 0 &&
      action.toX < screen.width &&
      action.toY < screen.height
    );
  }
  return action.x >= 0 && action.y >= 0 && action.x < screen.width && action.y < screen.height;
}

/**
 * Agent-side deterministic safety gate (T5.03 / T5.05): checks frontmost-app tier
 * and last-screenshot pixel bounds before touching any OS input API.
 */
export function checkAgentActionSafety(params: {
  action: DesktopAction;
  frontmostApp: string | null;
  appTiers: ReadonlyMap<string, AppTier>;
  defaultTier?: AppTier;
  lastScreen: ScreenBounds | null;
}): { ok: true } | { ok: false; reason: string } {
  // Screenshots and waits change nothing; what they show is masked to the granted apps by the driver.
  if (params.action.kind === 'screenshot' || params.action.kind === 'wait') return { ok: true };
  if (params.action.kind === 'key' && params.action.keys.includes('meta'))
    return { ok: false, reason: 'Windows-key shortcuts are not allowed' };
  const targetApp =
    params.action.kind === 'open_app' || params.action.kind === 'focus_app' || params.action.kind === 'close_app'
      ? params.action.app
      : params.frontmostApp;

  const tier = (targetApp ? params.appTiers.get(targetApp) : undefined) ?? params.defaultTier ?? 'none';
  if (!isTierAllowed(tier, params.action)) {
    return {
      ok: false,
      reason: `tier "${tier}" for ${targetApp ?? 'desktop'} does not allow "${params.action.kind}"`,
    };
  }
  if (!isActionInBounds(params.action, params.lastScreen)) {
    return {
      ok: false,
      reason: `action "${params.action.kind}" coordinates are outside the last screenshot bounds`,
    };
  }
  return { ok: true };
}

/** Computes the local SHA-256 screen digest (raw pixels never leave the device). */
export function digestScreenshot(pixels: Buffer | Uint8Array): string {
  return sha256(Buffer.from(pixels).toString('base64'));
}

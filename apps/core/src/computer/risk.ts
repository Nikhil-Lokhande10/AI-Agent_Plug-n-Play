import type { Action, ScreenElement } from '@wingman/shared';

// T5.05 (FR-CU-06): which actions run, which need the user's yes, and which are always left to the user. The model
// says what an action does (`effect`), but a small model mislabels: in testing it called a "Send message" button
// harmless. So code also judges by what is really on the screen, and whichever is stricter wins.

/** `send` … `settings` run only after the user confirms; the last three are never automated (hand-back). */
export const EFFECTS = [
  'none',
  'send',
  'submit',
  'delete',
  'pay',
  'install',
  'settings',
  'credentials',
  'payment_details',
  'captcha',
] as const;
const CONFIRM = new Set(['send', 'submit', 'delete', 'pay', 'install', 'settings']);
const HANDBACK = new Set(['credentials', 'payment_details', 'captcha']);

/** What a control does, by its name. English labels only: in other languages the model's own label is what is left. */
const NAMES: [RegExp, string][] = [
  [/\b(send|reply|post|publish|share|tweet|forward)\b/i, 'send'],
  [/\b(pay|buy|purchase|place order|order now|check ?out|donate|transfer|subscribe)\b/i, 'pay'],
  [/\b(delete|remove|erase|discard|clear all|empty|trash|unsubscribe|don.?t save|deactivate)\b/i, 'delete'],
  [/\bcancel\b.*\w{3}/i, 'delete'], // "Cancel booking"; a plain "Cancel" only closes a dialog
  [/\b(install|uninstall|download|run|update now|allow|enable)\b/i, 'install'],
  [
    /\b(submit|confirm|register|sign ?up|sign ?in|log ?in|sign ?out|log ?out|agree|accept|book|apply|finish)\b/i,
    'submit',
  ],
];
const ACTS = new Set(['button', 'link', 'menu item', 'checkbox', 'text']);
/** A name long enough to be a paragraph says nothing about what a click does. */
const NAME_MAX = 60;
const byName = (e: { role: string; name: string }) =>
  ACTS.has(e.role) && e.name.length <= NAME_MAX ? (NAMES.find(([re]) => re.test(e.name))?.[1] ?? null) : null;

/** Apps that work on local documents: a click, or Enter, sends nothing to anyone. */
const LOCAL = new Set(['Notepad', 'Calculator', 'Paint', 'Word', 'Excel', 'PowerPoint']);
/** Boxes where Enter only looks something up. */
const LOOKUP = /\b(search|find|address|url|filter)\b/i;
/** Boxes of several lines, where Enter is only a new line. */
const LINES = /\b(message body|body|description)\b/i;

/** The control under a point: the smallest one there; its own text label only when nothing else is. */
export function elementAt(elements: ScreenElement[], x: number, y: number): ScreenElement | null {
  const hit = elements
    .filter((e) => e.role !== 'document' && e.w !== undefined && e.h !== undefined)
    .filter((e) => Math.abs(x - e.x) * 2 <= (e.w as number) && Math.abs(y - e.y) * 2 <= (e.h as number))
    .sort((a, b) => Number(a.role === 'text') - Number(b.role === 'text') || area(a) - area(b));
  return hit[0] ?? null;
}
const area = (e: ScreenElement) => (e.w ?? 0) * (e.h ?? 0);

/** A Luhn-valid 13–19 digit number: a payment card, whatever the model says it is. */
function looksLikeCard(text: string): boolean {
  const digits = text.replace(/[ -]/g, '');
  if (!/^\d{13,19}$/.test(digits)) return false;
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let v = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) v = v * 2 > 9 ? v * 2 - 9 : v * 2;
    sum += v;
  }
  return sum % 10 === 0;
}

export interface Where {
  app: string | null;
  /** The control the action lands on; null when the screen shows none there. */
  target: ScreenElement | null;
  /** The control that has the keyboard. */
  focus: { role: string; name: string } | null;
}

export function riskOf(
  action: Action,
  effect: string,
  secureField: boolean,
  where?: Where,
): { level: 'none' | 'confirm' | 'handback'; why: string } {
  const none = { level: 'none', why: '' } as const;
  const ask = (why: string) => ({ level: 'confirm', why }) as const;
  const leave = (why: string) => ({ level: 'handback', why }) as const;
  const local = where?.app != null && LOCAL.has(where.app);

  if (action.kind === 'type') {
    if (where?.target?.role === 'password' || (secureField && !where?.target))
      return leave('typing into a password field');
    if (looksLikeCard(action.text)) return leave('entering a card number');
  }
  // Only input into an app can enter a password or a code; opening, closing or scrolling cannot.
  if (HANDBACK.has(effect) && ['click', 'drag', 'type', 'key'].includes(action.kind))
    return leave(effect.replace('_', ' '));
  // Typing a word or more without Enter cannot send or delete anything (one or two keys can be an app shortcut).
  const plain = action.kind === 'type' && action.text.length > 2 && !action.text.includes('\n');
  if (CONFIRM.has(effect) && !plain) return ask(effect);

  if (action.kind === 'click' && where) {
    const named = where.target && byName(where.target);
    if (named) return ask(named);
    if (!where.target && !local) return ask('unknown');
  }
  // Enter presses the focused button, or sends what is in the box, except where it only looks something up.
  const enter =
    (action.kind === 'key' && (action.keys as string[]).some((k) => k === 'enter' || k === 'space')) ||
    (action.kind === 'type' && action.text.includes('\n'));
  if (enter && where) {
    const named = where.focus && byName(where.focus);
    if (named) return ask(named);
    const box = (where.target ?? where.focus)?.name ?? '';
    const space = action.kind === 'key' && !(action.keys as string[]).includes('enter');
    if (!space && !local && !LOOKUP.test(box) && !LINES.test(box)) return ask('submit');
  }
  if (action.kind === 'key') {
    const has = (k: string) => (action.keys as string[]).includes(k);
    if (has('delete')) return ask('delete');
    if ((has('alt') && has('f4')) || (has('ctrl') && has('w'))) return ask('close an application');
    if (has('ctrl') && has('enter')) return ask('send');
  }
  if (action.kind === 'close_app') return ask('close an application');
  return none;
}

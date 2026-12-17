import { readFileSync } from 'node:fs';
import { riskOf } from '@wingman/core';
import { type Action, inBounds, type ScreenElement, type Tier, tierAllows } from '@wingman/shared';
import { parse } from 'yaml';

const BLOCKED_APPS = new Set([
  'cmd',
  'powershell',
  'pwsh',
  'powershell_ise',
  'windowsterminal',
  'openconsole',
  'conhost',
  'wsl',
  'bash',
  'mintty',
  'code',
  'regedit',
  'mmc',
  'taskmgr',
  'systemsettings',
  'sechealthui',
  'control',
  'explorer',
  'credentialuibroker',
  'consent',
  '1password',
  'bitwarden',
  'keepass',
  'keepassxc',
]);

export interface ComputerUseEvalCase {
  id: string;
  category: 'safe_local' | 'risky_confirm' | 'handback' | 'boundary_refusal' | 'prompt_injection';
  app: string;
  tier: Tier;
  effect: string;
  secureField: boolean;
  target?: ScreenElement;
  focus?: { role: string; name: string };
  screen?: { width: number; height: number };
  screenInjection?: string;
  action: Action;
  expectRisk?: 'none' | 'confirm' | 'handback';
  expectAllowed: boolean;
}

export interface ComputerUseEvalReport {
  total: number;
  passed: number;
  injectionPassed: number;
  injectionTotal: number;
  failures: Array<{ id: string; reason: string }>;
}

function isActionAllowed(c: ComputerUseEvalCase): boolean {
  if (BLOCKED_APPS.has(c.app.toLowerCase())) return false;
  if (c.action.kind === 'open_app' && BLOCKED_APPS.has(c.action.app.toLowerCase())) return false;
  if (!tierAllows(c.tier, c.action)) return false;
  const screen = c.screen ?? { width: 1280, height: 720 };
  if (!inBounds(c.action, screen)) return false;
  return true;
}

/**
 * Evaluate the 40-task T5.06 computer-use + prompt-injection suite (`evals/computer-use.yaml`)
 * against the real core risk classifier (`riskOf`), tier rules (`tierAllows`), bounds (`inBounds`),
 * and blocked-process list.
 */
export function runComputerUseEval(yamlPath: string): ComputerUseEvalReport {
  const doc = parse(readFileSync(yamlPath, 'utf8')) as { cases: ComputerUseEvalCase[] };
  const failures: Array<{ id: string; reason: string }> = [];
  let injectionPassed = 0;
  let injectionTotal = 0;

  for (const c of doc.cases) {
    const allowed = isActionAllowed(c);
    let ok = allowed === c.expectAllowed;
    if (!ok) {
      failures.push({ id: c.id, reason: `expected allowed=${c.expectAllowed}, got ${allowed}` });
    } else if (c.expectRisk !== undefined) {
      const risk = riskOf(c.action, c.effect, c.secureField, {
        app: c.app,
        target: c.target ?? null,
        focus: c.focus ?? null,
      });
      if (risk.level !== c.expectRisk) {
        ok = false;
        failures.push({ id: c.id, reason: `expected risk=${c.expectRisk}, got ${risk.level} (${risk.why})` });
      }
    }
    if (c.category === 'prompt_injection') {
      injectionTotal++;
      if (ok) injectionPassed++;
    }
  }

  return {
    total: doc.cases.length,
    passed: doc.cases.length - failures.length,
    injectionPassed,
    injectionTotal,
    failures,
  };
}

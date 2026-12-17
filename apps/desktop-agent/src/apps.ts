// The apps the agent can open, by the name the policy and the chat app use. A name is only ever a key into this
// table (or the process name of a window that is already open), so nothing the model writes becomes a path.
export interface KnownApp {
  process: string;
  open: string;
}
export const APPS: Readonly<Record<string, KnownApp>> = {
  Notepad: { process: 'Notepad', open: 'notepad.exe' },
  Calculator: { process: 'CalculatorApp', open: 'calc.exe' },
  Paint: { process: 'mspaint', open: 'mspaint.exe' },
  'Microsoft Edge': { process: 'msedge', open: 'msedge.exe' },
  'Google Chrome': { process: 'chrome', open: 'chrome.exe' },
  Word: { process: 'WINWORD', open: 'winword.exe' },
  Excel: { process: 'EXCEL', open: 'excel.exe' },
  PowerPoint: { process: 'POWERPNT', open: 'powerpnt.exe' },
  Outlook: { process: 'olk', open: 'olk.exe' },
};

/** Never controlled, whatever the core asks: shells (Explorer's address bar is one), system tools, password managers and the agent's own screens. */
const BLOCKED = new Set(
  [
    'cmd',
    'powershell',
    'pwsh',
    'powershell_ise',
    'WindowsTerminal',
    'OpenConsole',
    'conhost',
    'wsl',
    'bash',
    'mintty',
    'Code',
    'regedit',
    'mmc',
    'Taskmgr',
    'SystemSettings',
    'SecHealthUI',
    'control',
    'explorer',
    'CredentialUIBroker',
    'consent',
    '1Password',
    'Bitwarden',
    'KeePass',
    'KeePassXC',
  ].map((s) => s.toLowerCase()),
);

export const isBlocked = (process: string) => BLOCKED.has(process.toLowerCase());

/** The app name for a window's process: our name when known, else the process name, else null. */
export function appName(process: string): string | null {
  const known = Object.entries(APPS).find(([, a]) => a.process.toLowerCase() === process.toLowerCase());
  if (known) return known[0];
  const clean = process.replace(/[^A-Za-z0-9._ -]/g, '').slice(0, 128);
  return clean === '' ? null : clean;
}

/** The process behind an app name; refuses blocked ones. */
export function processOf(app: string): string {
  const process = (Object.hasOwn(APPS, app) ? APPS[app]?.process : undefined) ?? app;
  if (isBlocked(process)) throw new Error(`${app} is never controlled by Wingman`);
  return process;
}

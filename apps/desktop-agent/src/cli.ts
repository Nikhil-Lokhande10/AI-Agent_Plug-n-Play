import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir, hostname } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { DesktopAgent, pairDesktopDevice } from './agent.js';
import { chromeProfileFolder } from './apps.js';
import { generateDeviceKeys, loadDeviceKeys, saveDeviceKeys } from './crypto.js';
import { buildDriver, WindowsDriver } from './windows-driver.js';

// `pnpm pc --core <url> --code ABCD-EF23` pairs this PC and connects; afterwards `pnpm pc` just connects.
const { values } = parseArgs({
  options: {
    core: { type: 'string' },
    code: { type: 'string' },
    name: { type: 'string' },
    'chrome-profile': { type: 'string' },
  },
});
if (process.platform !== 'win32') {
  console.error('PC control runs on Windows only for now.');
  process.exit(1);
}
const home = join(homedir(), '.wingman');
const keyFile = join(home, 'device-key.json');
const configFile = join(home, 'agent.json');

if (values.code) {
  const core = values.core ?? 'http://127.0.0.1:8443';
  const u = new URL(core);
  // Screenshots and actions cross this connection, so plain HTTP is for this machine only.
  if (u.protocol !== 'https:' && !['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname)) {
    console.error('Use an https:// address for a Wingman server on another machine.');
    process.exit(1);
  }
  const keys = generateDeviceKeys();
  const { deviceId } = await pairDesktopDevice({
    baseUrl: u.origin,
    code: values.code,
    name: values.name ?? hostname(),
    publicKey: keys.publicKey,
  });
  mkdirSync(home, { recursive: true });
  saveDeviceKeys(keyFile, keys);
  writeFileSync(configFile, JSON.stringify({ core: u.origin, deviceId }));
  console.log('This PC is paired.');
}
if (!existsSync(configFile)) {
  console.error('This PC is not paired yet. In Wingman, open "Use my PC" and copy the command it shows.');
  process.exit(1);
}
interface AgentConfig {
  core: string;
  deviceId: string;
  chromeProfile?: string;
}
const config = JSON.parse(readFileSync(configFile, 'utf8')) as AgentConfig;
const { core, deviceId } = config;
if (values['chrome-profile']) {
  config.chromeProfile = values['chrome-profile'];
  writeFileSync(configFile, JSON.stringify(config));
}
const chromeProfile = config.chromeProfile ? chromeProfileFolder(config.chromeProfile) : null;

const driver = await WindowsDriver.start(
  buildDriver(fileURLToPath(new URL('../native/WingmanDriver.cs', import.meta.url)), join(home, 'bin')),
);
driver.chromeProfile = chromeProfile;
if (config.chromeProfile) console.log(`Chrome tasks open a new window in your "${config.chromeProfile}" profile.`);
const agent = new DesktopAgent({
  deviceId,
  privateKeyPem: loadDeviceKeys(keyFile).privateKeyPem,
  driver,
  // The core applies the policy and the apps granted per task; this PC adds its own block list (apps.ts).
  appTiers: new Map(),
  defaultTier: 'full',
  onStatusChange: (s) => {
    if (s === 'ready' && !connected) {
      connected = true;
      wait = 1000;
      console.log(`Connected to ${core}. Leave this window open. Esc twice stops a task at any time.`);
    }
    if (s === 'disconnected') {
      if (connected) console.log('Disconnected; trying again…');
      connected = false;
      setTimeout(connect, wait);
      wait = Math.min(wait * 2, 15_000);
    }
  },
});
let connected = false;
let wait = 1000;
driver.onStop = (by) => agent.triggerStop(by);
const connect = () => agent.connect(`${core.replace(/^http/, 'ws')}/device/v1/channel`);
connect();
process.on('SIGINT', () => {
  driver.close();
  process.exit(0);
});

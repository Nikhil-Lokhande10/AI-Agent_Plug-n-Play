import { WingmanError } from './errors.js';

/** Parse comma-separated extra local model hosts from `WINGMAN_LOCAL_MODEL_HOSTS`. */
export function parseLocalModelHosts(envValue?: string): string[] {
  if (!envValue) return [];
  return envValue
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

function isLocalIpv4(host: string): boolean {
  const parts = host.split('.');
  if (parts.length !== 4) return false;
  const nums = parts.map((p) => (/^\d+$/.test(p) ? Number(p) : -1));
  if (nums.some((n) => n < 0 || n > 255)) return false;
  const [a, b] = nums as [number, number, number, number];
  if (a === 127) return true; // loopback 127.0.0.0/8
  if (a === 10) return true; // RFC 1918 10.0.0.0/8
  if (a === 172 && b >= 16 && b <= 31) return true; // RFC 1918 172.16.0.0/12
  if (a === 192 && b === 168) return true; // RFC 1918 192.168.0.0/16
  if (a === 169 && b === 254) return true; // link-local 169.254.0.0/16
  return false;
}

function isLocalIpv6(host: string): boolean {
  const bare =
    host
      .replace(/^\[|\]$/g, '')
      .split('%')[0]
      ?.toLowerCase() ?? '';
  if (bare === '::1') return true;
  if (bare.startsWith('::ffff:')) {
    const v4 = bare.slice('::ffff:'.length);
    if (isLocalIpv4(v4)) return true;
  }
  // Link-local fe80::/10 (fe80..febf) or ULA fc00::/7 (fc.. / fd..)
  if (/^fe[89ab][0-9a-f]:/.test(bare)) return true;
  if (/^f[cd][0-9a-f]{2}:/.test(bare)) return true;
  return false;
}

/**
 * 11 §10.2: true if `baseUrl` resolves to loopback, RFC 1918 private, link-local,
 * `host.docker.internal`, `.local` / `.internal`, or `WINGMAN_LOCAL_MODEL_HOSTS`.
 */
export function isLocalModelHost(baseUrl: string, extraAllowedHosts: readonly string[] = []): boolean {
  let hostname: string;
  try {
    hostname = new URL(baseUrl).hostname.toLowerCase();
  } catch {
    return false;
  }
  if (!hostname) return false;
  const bare = hostname.replace(/^\[|\]$/g, '');
  if (bare === 'localhost' || bare === 'host.docker.internal') return true;
  if (bare.endsWith('.local') || bare.endsWith('.internal')) return true;
  if (isLocalIpv4(bare) || isLocalIpv6(hostname)) return true;
  const extra = new Set(extraAllowedHosts.map((h) => h.trim().toLowerCase()).filter(Boolean));
  if (extra.has(bare) || extra.has(hostname)) return true;
  return false;
}

export interface ModelAllowanceCheck {
  provider: string;
  baseUrl: string;
  allowRemoteModels: boolean;
  confidential?: boolean | undefined;
  extraAllowedHosts?: readonly string[] | undefined;
  context?: string | undefined;
}

/**
 * 11 §10.2: enforce local-model locality whenever `allowRemoteModels: false` or `confidential: true`.
 */
export function assertModelAllowed(opts: ModelAllowanceCheck): void {
  if (opts.provider === 'scripted') return;
  const mustBeLocal = !opts.allowRemoteModels || Boolean(opts.confidential);
  if (!mustBeLocal) return;
  if (opts.provider === 'anthropic' || !isLocalModelHost(opts.baseUrl, opts.extraAllowedHosts)) {
    const scope = opts.context ?? (opts.confidential ? 'confidential source' : 'source with allowRemoteModels: false');
    throw new WingmanError(
      'REMOTE_MODEL_FORBIDDEN',
      `Refusing remote model provider (${opts.provider} at ${opts.baseUrl}) for ${scope}`,
    );
  }
}

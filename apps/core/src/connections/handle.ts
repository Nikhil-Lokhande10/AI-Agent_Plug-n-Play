import type { ConnectorHandle, PackManifest } from '@wingman/pack-kit';
import { WingmanError } from '@wingman/shared';
import { egressFetch } from './egress.js';
import { accessToken, type OAuthDeps } from './oauth.js';

const FORBIDDEN_HEADERS = new Set(['authorization', 'host', 'cookie', 'proxy-authorization']);

/** The ConnectorHandle a pack gets (T4.04): its own connectors and egress hosts only; the token stays here. */
export function connectorHandle(
  d: OAuthDeps,
  manifest: PackManifest,
  owner: { tenantId: string; userRef: string },
): ConnectorHandle {
  const connectors = new Set(manifest.permissions.oauth ?? []);
  const hosts = new Set(manifest.permissions.egress);
  return {
    async request(connector, url, init) {
      if (!connectors.has(connector)) throw new WingmanError('FORBIDDEN', `the pack may not use ${connector}`);
      const token = await accessToken(d, { ...owner, connector });
      const extra = Object.fromEntries(
        Object.entries(init.headers ?? {}).filter(([k]) => !FORBIDDEN_HEADERS.has(k.toLowerCase())),
      );
      const r = await egressFetch(url, hosts, d.devMode, {
        method: init.method,
        headers: {
          ...extra,
          authorization: `Bearer ${token}`,
          accept: 'application/json',
          ...(init.body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      });
      return { status: r.status, json: await r.json().catch(() => null) };
    },
  };
}

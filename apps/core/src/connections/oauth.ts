import { createHash, randomBytes } from 'node:crypto';
import { appendAudit } from '@wingman/audit';
import { decryptSecret, encryptSecret, type Keyring } from '@wingman/secrets';
import { type Clock, sha256, WingmanError } from '@wingman/shared';
import { and, eq, gt, lt } from 'drizzle-orm';
import type pg from 'pg';
import { type CoreDb, schema } from '../db/index.js';
import { egressFetch } from './egress.js';
import { deleteToken, getToken, putToken, type TokenOwner } from './tokens.js';

// T4.04: OAuth 2.0 authorisation code + PKCE (S256), single-use state bound to the user, exact redirect URI,
// the connector's minimal scopes; refresh, revoke and disconnect. Tokens go only to the vault (T4.03).
export interface ConnectorConfig {
  id: string;
  name: string;
  authorizeUrl: string;
  tokenUrl: string;
  revokeUrl: string | null;
  clientId: string;
  clientSecret: string | null;
  scopes: string[];
  authorizeParams?: Record<string, string>;
}

export interface OAuthDeps {
  db: CoreDb;
  corePool: pg.Pool;
  clock: Clock;
  ring: Keyring;
  publicUrl: string;
  devMode: boolean;
  connectors: Map<string, ConnectorConfig>;
}

const STATE_TTL_S = 600;
const S = schema.oauthStates;
const b64url = (b: Buffer) => b.toString('base64url');
const hostsOf = (c: ConnectorConfig) =>
  new Set([c.tokenUrl, ...(c.revokeUrl ? [c.revokeUrl] : [])].map((u) => new URL(u).host));
export const redirectUri = (d: Pick<OAuthDeps, 'publicUrl'>, id: string) =>
  `${d.publicUrl.replace(/\/+$/, '')}/runtime/v1/connections/${id}/callback`;

function connector(d: OAuthDeps, id: string): ConnectorConfig {
  const c = d.connectors.get(id);
  if (!c) throw new WingmanError('NOT_FOUND', 'unknown connector');
  return c;
}

async function audit(d: OAuthDeps, o: TokenOwner, action: string, payload: Record<string, unknown>) {
  await appendAudit(
    d.corePool,
    {
      tenantId: o.tenantId,
      actor: `user:${o.userRef}`,
      action,
      runId: null,
      payload: { connector: o.connector, ...payload },
    },
    d.clock,
  );
}

/** Begin a connection: a fresh state and PKCE verifier, kept (verifier sealed) for 10 minutes. */
export async function startConnection(d: OAuthDeps, o: TokenOwner): Promise<{ authorizeUrl: string }> {
  const c = connector(d, o.connector);
  const state = b64url(randomBytes(32));
  const verifier = b64url(randomBytes(32));
  const now = d.clock.now();
  await d.db.delete(S).where(lt(S.expiresAt, now.toString()));
  await d.db.insert(S).values({
    stateHash: sha256(state),
    tenantId: o.tenantId,
    userRef: o.userRef,
    connector: o.connector,
    verifierSealed: encryptSecret(d.ring, verifier, `pkce|${sha256(state)}`),
    expiresAt: now.add({ seconds: STATE_TTL_S }).toString(),
  });
  const u = new URL(c.authorizeUrl);
  u.search = new URLSearchParams({
    response_type: 'code',
    client_id: c.clientId,
    redirect_uri: redirectUri(d, c.id),
    scope: c.scopes.join(' '),
    state,
    code_challenge: b64url(createHash('sha256').update(verifier).digest()),
    code_challenge_method: 'S256',
    ...c.authorizeParams,
  }).toString();
  return { authorizeUrl: u.toString() };
}

async function tokenRequest(d: OAuthDeps, c: ConnectorConfig, params: Record<string, string>) {
  const body = new URLSearchParams({ client_id: c.clientId, ...params });
  if (c.clientSecret) body.set('client_secret', c.clientSecret);
  const r = await egressFetch(c.tokenUrl, hostsOf(c), d.devMode, {
    method: 'POST',
    body,
    headers: { accept: 'application/json' },
  }).catch((e) => {
    if (e instanceof WingmanError) throw e;
    throw new WingmanError('SOURCE_UNAVAILABLE', 'the connector could not be reached');
  });
  const j = (await r.json().catch(() => null)) as Record<string, unknown> | null;
  if (!r.ok || !j || typeof j.access_token !== 'string')
    throw new WingmanError('UNAUTHENTICATED', 'the connector refused the sign-in');
  return j;
}

const stored = (d: OAuthDeps, j: Record<string, unknown>, previousRefresh?: string) =>
  JSON.stringify({
    access_token: j.access_token,
    refresh_token: typeof j.refresh_token === 'string' ? j.refresh_token : (previousRefresh ?? null),
    expires_at: d.clock.now().epochMilliseconds + Number(j.expires_in ?? 3600) * 1000,
    scope: typeof j.scope === 'string' ? j.scope : null,
  });

/** The IdP's redirect back: consume the state (single use, unexpired), exchange the code, store the tokens. */
export async function finishConnection(
  d: OAuthDeps,
  connectorId: string,
  code: string,
  state: string,
): Promise<TokenOwner> {
  const c = connector(d, connectorId);
  const now = d.clock.now().toString();
  const hash = sha256(state);
  const [row] = await d.db
    .delete(S)
    .where(and(eq(S.stateHash, hash), eq(S.connector, c.id), gt(S.expiresAt, now)))
    .returning();
  if (!row) throw new WingmanError('UNAUTHENTICATED', 'the sign-in link has expired or was already used');
  const verifier = decryptSecret(d.ring, row.verifierSealed, `pkce|${hash}`);
  const j = await tokenRequest(d, c, {
    grant_type: 'authorization_code',
    code,
    redirect_uri: redirectUri(d, c.id),
    code_verifier: verifier,
  });
  const owner = { tenantId: row.tenantId, userRef: row.userRef, connector: c.id };
  await putToken(d.db, d.ring, d.clock, owner, stored(d, j));
  await audit(d, owner, 'connection.connected', { scopes: c.scopes });
  return owner;
}

/** A valid access token for a tool, refreshed when it expires within a minute. Never logged or returned to the browser. */
export async function accessToken(d: OAuthDeps, o: TokenOwner): Promise<string> {
  const c = connector(d, o.connector);
  const raw = await getToken(d.db, d.ring, o);
  if (!raw) throw new WingmanError('UNAUTHENTICATED', `connect ${c.name} first`);
  const t = JSON.parse(raw) as { access_token: string; refresh_token: string | null; expires_at: number };
  if (t.expires_at - 60_000 > d.clock.now().epochMilliseconds) return t.access_token;
  if (!t.refresh_token) throw new WingmanError('UNAUTHENTICATED', `connect ${c.name} again`);
  const j = await tokenRequest(d, c, { grant_type: 'refresh_token', refresh_token: t.refresh_token });
  await putToken(d.db, d.ring, d.clock, o, stored(d, j, t.refresh_token));
  return j.access_token as string;
}

/** Disconnect: revoke at the provider when it supports it (best effort), then delete the tokens. */
export async function disconnect(d: OAuthDeps, o: TokenOwner): Promise<void> {
  const c = connector(d, o.connector);
  const raw = await getToken(d.db, d.ring, o);
  if (raw && c.revokeUrl) {
    const t = JSON.parse(raw) as { refresh_token: string | null; access_token: string };
    await egressFetch(c.revokeUrl, hostsOf(c), d.devMode, {
      method: 'POST',
      body: new URLSearchParams({ token: t.refresh_token ?? t.access_token, client_id: c.clientId }),
    }).catch(() => undefined);
  }
  await deleteToken(d.db, o);
  if (raw) await audit(d, o, 'connection.disconnected', {});
}

export async function connectedTo(d: OAuthDeps, o: Omit<TokenOwner, 'connector'>): Promise<Set<string>> {
  const rows = await d.db
    .select({ connector: schema.connectorTokens.connector })
    .from(schema.connectorTokens)
    .where(and(eq(schema.connectorTokens.tenantId, o.tenantId), eq(schema.connectorTokens.userRef, o.userRef)));
  return new Set(rows.map((r) => r.connector));
}

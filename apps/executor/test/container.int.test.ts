import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// T3.01 escape tests: the executor image under its hardening flags (keep in step with the "executor"
// service in infrastructure/dev/compose.yml). Needs Docker, like the Testcontainers suites.
const IMAGE = 'wingman-executor:test';
const HARDENING = [
  '--network=none',
  '--read-only',
  '--cap-drop=ALL',
  '--security-opt=no-new-privileges',
  '--user=10001:10001',
  '--pids-limit=64',
  '--memory=1g',
  '--tmpfs=/run/wingman:uid=10001,gid=10001,mode=0770,size=1m',
];
const root = join(import.meta.dirname, '../../..');
const docker = (args: string[], timeout = 120_000, input?: string) =>
  spawnSync('docker', args, { encoding: 'utf8', timeout, cwd: root, ...(input ? { input } : {}) });

const PROBE = `
import { readFileSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { lookup } from 'node:dns/promises';
import { networkInterfaces } from 'node:os';
const out = { uid: process.getuid(), gid: process.getgid() };
const st = readFileSync('/proc/self/status', 'utf8');
const field = (k) => st.split(String.fromCharCode(10)).find((l) => l.startsWith(k + ':')).slice(k.length + 1).trim();
out.capEff = field('CapEff');
out.noNewPrivs = field('NoNewPrivs');
for (const p of ['/app/x', '/etc/x', '/tmp/x', '/run/wingman/x']) {
  try { writeFileSync(p, 'x'); out[p] = 'written'; } catch (e) { out[p] = e.code; }
}
try { await lookup('example.com'); out.dns = 'resolved'; } catch (e) { out.dns = e.code; }
out.tcp = await new Promise((r) => {
  const s = connect({ host: '1.1.1.1', port: 443 });
  s.setTimeout(2000, () => { s.destroy(); r('timeout'); });
  s.on('connect', () => { s.destroy(); r('connected'); });
  s.on('error', (e) => r(e.code));
});
out.interfaces = Object.keys(networkInterfaces());
out.secretEnv = Object.keys(process.env).filter((k) => /PASSWORD|SECRET|TOKEN|KEY|_URL$/.test(k));
const ex = await import('/app/dist/index.js');
const sock = '/run/wingman/t.sock';
const srv = await ex.startExecutor({ socketPath: sock });
const t = { name: 't', columns: [{ name: 'a', type: 'DOUBLE' }], rows: [[1], [2]] };
out.query = (await ex.executorQuery(sock, { op: 'query', tables: [t], sql: 'SELECT sum(a) AS s FROM t', maxRows: 10 })).rows;
out.readPasswd = await ex.executorQuery(sock, { op: 'query', tables: [], sql: "SELECT * FROM read_text('/etc/passwd')", maxRows: 10 }).then(() => 'read', (e) => e.code);
srv.close();
console.log(JSON.stringify(out));
`;

const dockerUp = docker(['info'], 20_000).status === 0;

describe.skipIf(!dockerUp)('executor container hardening (T3.01)', () => {
  beforeAll(() => {
    const b = docker(['build', '-q', '-f', 'apps/executor/Dockerfile', '-t', IMAGE, '.'], 600_000);
    if (b.status !== 0) throw new Error(`image build failed: ${b.stderr.slice(-2000)}`);
  }, 600_000);
  afterAll(() => {
    docker(['rmi', '-f', IMAGE]);
  });

  it('runs as its own user with no capabilities, no network, no writable file system, no secrets', () => {
    // The probe goes in on stdin: command-line arguments do not keep backslashes intact on Windows.
    const args = ['run', '--rm', '-i', ...HARDENING, '--entrypoint', 'node', IMAGE, '--input-type=module', '-'];
    const r = docker(args, 120_000, PROBE);
    expect(r.status, r.stderr).toBe(0);
    const out = JSON.parse(r.stdout.trim().split('\n').at(-1) as string);
    expect(out).toMatchObject({ uid: 10001, gid: 10001, capEff: '0000000000000000', noNewPrivs: '1' });
    expect([out['/app/x'], out['/etc/x'], out['/tmp/x']]).toEqual(['EROFS', 'EROFS', 'EROFS']);
    expect(out['/run/wingman/x']).toBe('written'); // the socket directory only
    expect(out.dns).not.toBe('resolved');
    expect(out.tcp).not.toBe('connected');
    expect(out.interfaces).toEqual(['lo']);
    expect(out.secretEnv).toEqual([]);
    expect(out.query).toEqual([[3]]); // DuckDB's musl build works inside
    expect(out.readPasswd).toBe('QUERY_FAILED');
  });

  it('refuses to start when given anything that looks like a secret', () => {
    const r = docker(['run', '--rm', ...HARDENING, '-e', 'WINGMAN_CORE_DB_URL=postgres://x@y/z', IMAGE]);
    expect(r.status).not.toBe(0);
    expect(r.stdout + r.stderr).toContain('executor.secrets_in_environment');
    expect(r.stdout + r.stderr).not.toContain('postgres://x@y/z');
  });
});

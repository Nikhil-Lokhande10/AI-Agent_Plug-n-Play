import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

export type HostFramework = 'nextjs' | 'react-vite' | 'react' | 'html';

export interface DetectedHostProject {
  framework: HostFramework;
  typescript: boolean;
  srcDir: string;
}

export interface PlannedFileChange {
  path: string;
  action: 'create' | 'skip';
  content: string;
  reason: string;
}

export interface WidgetInitPlan {
  projectDir: string;
  detected: DetectedHostProject;
  coreOrigin: string;
  changes: PlannedFileChange[];
}

export function detectFramework(projectDir: string): DetectedHostProject {
  const pkgPath = join(projectDir, 'package.json');
  const typescript = existsSync(join(projectDir, 'tsconfig.json'));
  const srcDir = existsSync(join(projectDir, 'src')) ? 'src' : '.';
  if (!existsSync(pkgPath)) {
    return { framework: 'html', typescript, srcDir };
  }
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as {
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };
  const deps = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) };
  if ('next' in deps) return { framework: 'nextjs', typescript, srcDir };
  if ('react' in deps && 'vite' in deps) return { framework: 'react-vite', typescript, srcDir };
  if ('react' in deps) return { framework: 'react', typescript, srcDir };
  return { framework: 'html', typescript, srcDir };
}

function reactWidgetSnippet(coreOrigin: string, ts: boolean): string {
  const typeImport = ts ? ', type WingmanWidgetElement' : '';
  const refType = ts ? '<WingmanWidgetElement | null>' : '';
  const propsType = ts ? ': { conversationId?: string }' : '';
  return `import { createElement, useEffect, useRef } from 'react';
import { registerWingmanWidget${typeImport} } from '@wingman/web';

registerWingmanWidget();

export function WingmanAssistant({ conversationId }${propsType}) {
  const ref = useRef${refType}(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const onReady = () => {
      void el.refreshAssertionFromEndpoint('/api/wingman/assertion');
    };
    el.addEventListener('wingman-ready', onReady);
    return () => el.removeEventListener('wingman-ready', onReady);
  }, []);

  return createElement('wingman-widget', {
    ref,
    'core-origin': ${JSON.stringify(coreOrigin)},
    'assertion-endpoint': '/api/wingman/assertion',
    ...(conversationId ? { 'conversation-id': conversationId } : {}),
    height: '640px',
    title: 'Wingman Assistant',
  });
}
`;
}

function htmlWidgetSnippet(coreOrigin: string): string {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>Wingman Widget</title>
  </head>
  <body>
    <wingman-widget
      core-origin="${coreOrigin}"
      assertion-endpoint="/api/wingman/assertion"
      height="640px"
      title="Wingman Assistant"
    ></wingman-widget>
    <script type="module">
      import { registerWingmanWidget } from '@wingman/web';
      registerWingmanWidget();
    </script>
  </body>
</html>
`;
}

function identityBridgeSnippet(ts: boolean): string {
  const handlerSig = ts ? '(user: { sub: string; tenant: string; roles: string[] })' : '(user)';
  return `import { randomUUID } from 'node:crypto';
import { importPKCS8, SignJWT } from 'jose';

/**
 * Host identity-bridge endpoint (T3.04 / T3.12).
 * Call this ONLY after verifying the user's session in your host backend; never trust tenant/roles from the request body.
 */
export async function mintWingmanAssertion${handlerSig} {
  const pem = process.env.WINGMAN_BRIDGE_PRIVATE_KEY_PEM;
  const kid = process.env.WINGMAN_BRIDGE_KEY_ID ?? 'k1';
  const issuer = process.env.WINGMAN_ID_ISSUER;
  const audience = process.env.WINGMAN_ID_AUDIENCE;
  if (!pem || !issuer || !audience) {
    throw new Error('Missing WINGMAN_BRIDGE_PRIVATE_KEY_PEM, WINGMAN_ID_ISSUER, or WINGMAN_ID_AUDIENCE');
  }
  const key = await importPKCS8(pem, 'EdDSA');
  return new SignJWT({ tenant: user.tenant, roles: user.roles })
    .setProtectedHeader({ alg: 'EdDSA', kid, typ: 'wingman-assertion+jwt' })
    .setIssuer(issuer)
    .setAudience(audience)
    .setSubject(user.sub)
    .setJti(randomUUID())
    .setIssuedAt()
    .setExpirationTime('5m')
    .sign(key);
}
`;
}

export function planWidgetInit(projectDir: string, options: { coreOrigin: string }): WidgetInitPlan {
  const root = resolve(projectDir);
  const detected = detectFramework(root);
  const ext = detected.typescript ? 'ts' : 'js';
  const reactExt = detected.typescript ? 'tsx' : 'jsx';

  const widgetRel =
    detected.framework === 'html'
      ? 'wingman-widget.html'
      : join(detected.srcDir, `WingmanAssistant.${reactExt}`).replace(/\\/g, '/');
  const bridgeRel =
    detected.framework === 'nextjs'
      ? join(detected.srcDir, `lib/wingman-bridge.${ext}`).replace(/\\/g, '/')
      : join(detected.srcDir, `wingman-bridge.${ext}`).replace(/\\/g, '/');

  const candidates: Array<{ rel: string; content: string; reason: string }> = [
    {
      rel: widgetRel,
      content:
        detected.framework === 'html'
          ? htmlWidgetSnippet(options.coreOrigin)
          : reactWidgetSnippet(options.coreOrigin, detected.typescript),
      reason: `Embeds <wingman-widget> for ${detected.framework}`,
    },
    {
      rel: bridgeRel,
      content: identityBridgeSnippet(detected.typescript),
      reason: 'Server-side identity-bridge helper minting 5-minute wingman-assertion+jwt tokens',
    },
  ];

  const changes: PlannedFileChange[] = candidates.map((c) => {
    const abs = join(root, c.rel);
    return {
      path: c.rel,
      action: existsSync(abs) ? 'skip' : 'create',
      content: c.content,
      reason: existsSync(abs) ? `${c.rel} already exists (left untouched)` : c.reason,
    };
  });

  return {
    projectDir: root,
    detected,
    coreOrigin: options.coreOrigin,
    changes,
  };
}

export function formatInitDiff(plan: WidgetInitPlan): string {
  const lines: string[] = [
    `Framework: ${plan.detected.framework} (${plan.detected.typescript ? 'TypeScript' : 'JavaScript'})`,
    `Core origin: ${plan.coreOrigin}`,
    '',
  ];
  for (const ch of plan.changes) {
    if (ch.action === 'skip') {
      lines.push(`# skip ${ch.path} — ${ch.reason}`);
      continue;
    }
    lines.push(`--- /dev/null`);
    lines.push(`+++ b/${ch.path}`);
    for (const l of ch.content.trimEnd().split('\n')) {
      lines.push(`+${l}`);
    }
    lines.push('');
  }
  return lines.join('\n');
}

export function applyWidgetInit(
  plan: WidgetInitPlan,
  options: { yes?: boolean } = {},
): { written: string[]; skipped: string[] } {
  if (!options.yes) {
    throw new Error(
      'Refusing to write files before diff review: pass { yes: true } after showing formatInitDiff(plan).',
    );
  }
  const written: string[] = [];
  const skipped: string[] = [];
  for (const ch of plan.changes) {
    if (ch.action === 'skip') {
      skipped.push(ch.path);
      continue;
    }
    const abs = join(plan.projectDir, ch.path);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, ch.content, 'utf8');
    written.push(ch.path);
  }
  return { written, skipped };
}

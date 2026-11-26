import { toProblem } from '@wingman/shared';
import { createCore } from './boot.js';
import { loadConfig } from './config.js';

try {
  const config = loadConfig(process.env);
  const core = await createCore(config);
  await core.app.listen({ host: config.host, port: config.port });
  core.deps.logger.info(
    { host: config.host, port: config.port, packs: config.packs, llm: config.llm.provider },
    'core.listening',
  );
  if (config.devMode) console.log(`Wingman dev playground: http://${config.host}:${config.port}/dev/playground`);
  const stop = async () => {
    await core.app.close();
    await core.close();
    process.exit(0);
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
} catch (e) {
  const p = toProblem(e);
  console.error(`wingman core refused to start: [${p.code}] ${p.detail ?? p.title}`);
  // Boot failures are operator-facing; in dev mode show the underlying cause too.
  if (process.env.WINGMAN_DEV_MODE === 'true' && p.code === 'INTERNAL') console.error(e);
  process.exit(1);
}

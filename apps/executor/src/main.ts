// The executor process (docs/contracts/executor-v1.md). Run in its hardened container: no network,
// no secrets, read-only file system, its own user.
import { createLogger, WingmanError } from '@wingman/shared';
import { secretLikeEnv } from './env.js';
import { startExecutor } from './server.js';

const env = process.env;
const logger = createLogger({ level: env.WINGMAN_LOG_LEVEL ?? 'info' });
const leaked = secretLikeEnv(env);
if (leaked.length > 0) {
  logger.fatal({ names: leaked }, 'executor.secrets_in_environment');
  throw new WingmanError('CONFIG_INVALID', 'the executor must not receive secrets');
}
const socketPath = env.WINGMAN_EXECUTOR_SOCKET ?? '/run/wingman/executor.sock';
const server = await startExecutor({
  socketPath,
  logger,
  limits: {
    ...(env.WINGMAN_EXECUTOR_TIMEOUT_MS ? { timeoutMs: Number(env.WINGMAN_EXECUTOR_TIMEOUT_MS) } : {}),
    ...(env.WINGMAN_EXECUTOR_MEMORY ? { memoryLimit: env.WINGMAN_EXECUTOR_MEMORY } : {}),
  },
});
logger.info({ socketPath }, 'executor.listening');
for (const sig of ['SIGTERM', 'SIGINT'] as const) process.on(sig, () => server.close(() => process.exit(0)));

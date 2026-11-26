import { defineConfig } from 'drizzle-kit';

// Generate forward-only migrations: pnpm --filter @wingman/core db:generate
export default defineConfig({
  dialect: 'postgresql',
  schema: './src/db/schema.ts',
  out: './src/db/migrations',
  schemaFilter: ['wingman'],
});

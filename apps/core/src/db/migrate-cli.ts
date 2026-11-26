import { createCoreDb, migrateCore } from './index.js';

// pnpm db:migrate — forward-only migrations for wingman_core (the core also migrates on boot).
const url = process.env.WINGMAN_CORE_DB_URL;
if (!url) throw new Error('WINGMAN_CORE_DB_URL is required');
const { pool, db } = createCoreDb(url);
await migrateCore(db);
await pool.end();
console.log('wingman_core migrated');

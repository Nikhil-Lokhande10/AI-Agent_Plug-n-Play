// Run inside the core image (CI, T6.03): every first-party pack loads from /app.
const core = await import('/app/dist/index.js');
const registry = await core.loadRegistry(['sql', 'charts', 'calc'], '/app', { charts: {}, calc: {} });
if (registry.packs.length !== 3) process.exit(1);
console.log(`ok: ${registry.packs.map((p) => p.manifest.id).join(', ')}`);

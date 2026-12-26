---
'omni-svelte': patch
---

fix: run auto-migrations only in dev and push the full schema

Auto-migration no longer runs during `vp build`, `svelte-kit sync` (install `prepare` hooks), or CI unless explicitly enabled. Migrations now go through `drizzle-kit` with the project's `drizzle.config.ts`, so user tables are included alongside auth tables, failures surface the underlying cause, and no postgres-js client is left open on error.

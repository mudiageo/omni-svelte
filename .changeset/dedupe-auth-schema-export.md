---
'omni-svelte': minor
---

breaking: stop re-exporting `.omni/auth-schema` from generated single-file Drizzle schemas; `drizzle.config.ts` is now the single registration point to prevent duplicate table and relation entries

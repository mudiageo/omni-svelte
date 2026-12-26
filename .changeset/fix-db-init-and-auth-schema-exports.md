---
'omni-svelte': patch
---

fix: await async database setup in $db and keep auth tables exported

The `$db` virtual module now awaits `configureDatabase()` before reading the handle, so importing `{ db } from '$db'` no longer throws during SSR or prerendering. Single-file Drizzle schemas re-export `.omni/auth-schema.ts` again (without duplicate Drizzle Kit registration), generated read-only auth models import auth tables directly from `.omni/auth-schema`, and `initDb()` awaits database initialization.

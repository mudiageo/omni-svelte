# omni-svelte

## 0.4.0-next.13

### Patch Changes

- fix: resolve database drivers from installed omni-svelte package for pnpm-strict SSR builds ([#171](https://github.com/mudiageo/omni-svelte/pull/171))

## 0.4.0-next.12

### Minor Changes

- feat: add read replica and connection pool config for database runtime ([#168](https://github.com/mudiageo/omni-svelte/pull/168))

### Patch Changes

- fix: isolate generated auth config tests from shared filesystem writes ([#166](https://github.com/mudiageo/omni-svelte/pull/166))

- fix: pass DATABASE_AUTH_TOKEN through drizzle config and db switch for remote Turso/libsql ([#167](https://github.com/mudiageo/omni-svelte/pull/167))

## 0.4.0-next.11

### Minor Changes

- feat: add `omni db switch` to back up generated schemas and switch database dialect ([#164](https://github.com/mudiageo/omni-svelte/pull/164))

- feat: add opt-in Valibot validation via `schema.validation.library: 'valibot'` alongside the Zod default ([#163](https://github.com/mudiageo/omni-svelte/pull/163))

## 0.4.0-next.10

### Patch Changes

- fix: keep auth tables exported for generated models and `$schema` ([#155](https://github.com/mudiageo/omni-svelte/pull/155))

- fix: surface underlying drizzle-kit migration errors ([#156](https://github.com/mudiageo/omni-svelte/pull/156))

- fix: push the full project schema via drizzle-kit during auto-migration ([#156](https://github.com/mudiageo/omni-svelte/pull/156))

- fix: await async database initialization in `$db` ([#155](https://github.com/mudiageo/omni-svelte/pull/155))

- fix: print captured drizzle-kit output instead of "No output was captured" ([#159](https://github.com/mudiageo/omni-svelte/pull/159))

- fix: list unresolved tables and columns when drizzle-kit needs hints ([#159](https://github.com/mudiageo/omni-svelte/pull/159))

- fix: externalize optional database drivers in SSR builds ([#158](https://github.com/mudiageo/omni-svelte/pull/158))

- fix: hand off interactive drizzle-kit prompts to the CLI in a TTY ([#159](https://github.com/mudiageo/omni-svelte/pull/159))

- fix: resolve drizzle-orm when auth schema introspection runs from bundled SSR output ([#158](https://github.com/mudiageo/omni-svelte/pull/158))

- fix: skip auto-migration during builds, sync, and CI ([#156](https://github.com/mudiageo/omni-svelte/pull/156))

- refactor: centralize generated auth and schema path constants ([#162](https://github.com/mudiageo/omni-svelte/pull/162))

## 0.4.0-next.9

### Minor Changes

- breaking: stop re-exporting `.omni/auth-schema` from generated single-file Drizzle schemas; `drizzle.config.ts` is now the single registration point to prevent duplicate table and relation entries ([#146](https://github.com/mudiageo/omni-svelte/pull/146))

- breaking: default SQL table and column identifiers to `snake_case` singular with a framework-wide `naming` config, and normalize auth registry keys to canonical camelCase singular (fixes `auth.twoFactor` naming drift) ([#143](https://github.com/mudiageo/omni-svelte/pull/143))

## 0.4.0-next.8

### Minor Changes

- feat: make query builder, migrations table, seeder truncate, and pivot tables dialect-agnostic ([#140](https://github.com/mudiageo/omni-svelte/pull/140))

- feat: make generated `drizzle.config.ts` and Vite auto-migrations dialect-aware ([#139](https://github.com/mudiageo/omni-svelte/pull/139))

- feat: propagate resolved database dialect in `vite/schema.ts` and scaffold dialect-appropriate `id` fields in `omni generate` ([#140](https://github.com/mudiageo/omni-svelte/pull/140))

- feat: make omni-svelte database-agnostic (Postgres, MySQL, SQLite/libsql) with zero-config SQLite fallback ([#139](https://github.com/mudiageo/omni-svelte/pull/139))

- feat: detect database dialect mismatches and report resolved dialect details in `omni doctor` ([#139](https://github.com/mudiageo/omni-svelte/pull/139))

- feat: unify database dialect configuration under `database.dialect` while keeping `database.connection.dialect` and `schema.generation.drizzle.dialect` as fallback aliases ([#140](https://github.com/mudiageo/omni-svelte/pull/140))

## 0.4.0-next.7

### Patch Changes

- fix: pass the generated Drizzle auth schema module to the adapter in production so runtime schema validation succeeds ([`3f5728d`](https://github.com/mudiageo/omni-svelte/commit/3f5728dc9b995a4afe4b68daa91cb07f0514b8ed))

## 0.4.0-next.6

### Minor Changes

- feat: upgrade better-auth to 1.7.31 ([#127](https://github.com/mudiageo/omni-svelte/pull/127))

- feat: generate auth Drizzle schemas with `@better-auth/drizzle-adapter/relations-v2` (keeping `defineRelationsPart` relations) and add `auth.camelCase` option (default `true`) ([#127](https://github.com/mudiageo/omni-svelte/pull/127))

### Patch Changes

- fix: import apiKey plugin from `@better-auth/api-key` for better-auth 1.7 ([#127](https://github.com/mudiageo/omni-svelte/pull/127))

- fix: omit genericOAuthClient from generated client config for better-auth 1.7 ([#127](https://github.com/mudiageo/omni-svelte/pull/127))

- fix: update glob to 15.x and refresh the Vercel file-tracing dependency so installs no longer emit glob deprecation warnings ([#125](https://github.com/mudiageo/omni-svelte/pull/125))

## 0.4.0-next.5

### Patch Changes

- fix: generate matching Better Auth client plugins (including `twoFactorClient`) from enabled server plugins ([#122](https://github.com/mudiageo/omni-svelte/pull/122))

- fix: emit `emailAndPassword.sendResetPassword` and `emailVerification.sendVerificationEmail` in generated Better Auth config with destructured `{ user, url }` and fire-and-forget (`void`) email sending to avoid timing attacks ([#122](https://github.com/mudiageo/omni-svelte/pull/122))

- fix(cli): allow `esbuild` build scripts in `pnpm-workspace.yaml` during `init` and `migrate`, and fix `execa` output capture so `ERR_PNPM_IGNORED_BUILDS` warnings display ([#120](https://github.com/mudiageo/omni-svelte/pull/120))

- fix(cli): keep partially created project directories on init failure and print next steps instead of deleting the scaffold ([#120](https://github.com/mudiageo/omni-svelte/pull/120))

## 0.4.0-next.4

### Minor Changes

- feat: support invite-only registration via `emailAndPassword.disableSignUp` and document scoped session cookie prefixes with `advanced.cookiePrefix` ([#105](https://github.com/mudiageo/omni-svelte/pull/105))

- feat: support partial and filtered indexes with a serializable `where` DSL (object shorthand + Drizzle-mirroring predicate helpers) plus a raw SQL string escape hatch ([#104](https://github.com/mudiageo/omni-svelte/pull/104))

- feat: add `uuid`, `jsonb`, and `timestamptz` field builders, `.defaultRandom()`, and `timestamp({ withTimezone: true })` support to the schema API ([#103](https://github.com/mudiageo/omni-svelte/pull/103))

## 0.4.0-next.3

### Patch Changes

- fix: handle drizzle-kit SDK process exits and report error details so `omni db` reliably reports completion or failure ([#116](https://github.com/mudiageo/omni-svelte/pull/116))

## 0.4.0-next.2

### Patch Changes

- fix: restore Drizzle Kit SDK for `omni db` commands and report clear command results/errors ([#114](https://github.com/mudiageo/omni-svelte/pull/114))

## 0.4.0-next.1

### Patch Changes

- fix: load project env files for `omni db` and preserve drizzle-kit CLI output ([#112](https://github.com/mudiageo/omni-svelte/pull/112))

- fix: preserve `omni-svelte/*` imports in generated code and virtual modules after build ([#113](https://github.com/mudiageo/omni-svelte/pull/113))

## 0.4.0-next.0

### Minor Changes

- feat: run `omni db push|pull|generate|check|migrate` through the Drizzle Kit programmatic API instead of shelling out to a project-local `drizzle-kit` binary ([#101](https://github.com/mudiageo/omni-svelte/pull/101))

- feat: add pkg.pr.new preview package publishing for pull requests and `next`/`main` pushes so users can install and test unreleased changes ([#102](https://github.com/mudiageo/omni-svelte/pull/102))

### Patch Changes

- fix: preserve TypeScript user hook files when loading virtual hook modules ([#108](https://github.com/mudiageo/omni-svelte/pull/108))

## 0.3.1

### Patch Changes

- fix(cache): preserve TTL when incrementing Redis cache keys ([#98](https://github.com/mudiageo/omni-svelte/pull/98))

## 0.3.0

### Minor Changes

- feat: add additionalFields mapping and file watcher triggers for auth schemas ([#83](https://github.com/mudiageo/omni-svelte/pull/83))

- feat: add inverse relations support for auth tables in belongsTo and manyToMany ([#81](https://github.com/mudiageo/omni-svelte/pull/81))

- feat: add policy-based authorization with definePolicy, can, and authorize ([#58](https://github.com/mudiageo/omni-svelte/pull/58))

- feat: generate read-only models for auth tables and guard resource writes ([#80](https://github.com/mudiageo/omni-svelte/pull/80))

- feat(schema): add auth reference api supporting auth schema and string references ([#78](https://github.com/mudiageo/omni-svelte/pull/78))

- feat: add caching and distributed locking ([#67](https://github.com/mudiageo/omni-svelte/pull/67))

- feat: add omni-svelte/drizzle barrel exports for pg, mysql, and sqlite and update schema generators ([#48](https://github.com/mudiageo/omni-svelte/pull/48))

- breaking: upgrade drizzle-orm and drizzle-kit to 1.0.0-rc.4 ([#46](https://github.com/mudiageo/omni-svelte/pull/46))

- breaking: migrate to SvelteKit 3 stable ([#70](https://github.com/mudiageo/omni-svelte/pull/70))

- feat(cli): detect `ERR_PNPM_IGNORED_BUILDS` output and display actionable guidance to run `approve-builds` ([#73](https://github.com/mudiageo/omni-svelte/pull/73))

- feat: re-export `drizzle-kit` from `omni-svelte/drizzle/kit` and update generated drizzle config to use it, preventing module resolution errors ([#72](https://github.com/mudiageo/omni-svelte/pull/72))

- feat(schema): introduce new relations API (field.reference and relation.*) to support Drizzle 1.0 ([#47](https://github.com/mudiageo/omni-svelte/pull/47))

- feat: pass fetched record to resource authorize context ([#61](https://github.com/mudiageo/omni-svelte/pull/61))

- feat(auth): add auth registry to introspect better-auth drizzle schema ([#76](https://github.com/mudiageo/omni-svelte/pull/76))

- breaking: replace `$lib` with `#lib` imports ([#70](https://github.com/mudiageo/omni-svelte/pull/70))

- feat: add framework-level rate limiting for remote functions and routes ([#68](https://github.com/mudiageo/omni-svelte/pull/68))

- feat(schema): infer foreign key column types from target primary keys ([#78](https://github.com/mudiageo/omni-svelte/pull/78))

### Patch Changes

- fix: provide default table types for auth references ([#86](https://github.com/mudiageo/omni-svelte/pull/86))

- fix: change default schema parsing strategy from regex to ast to prevent nested object truncation ([#55](https://github.com/mudiageo/omni-svelte/pull/55))

- fix(database): migrate to Drizzle 1.0 connection API to fix silent postgres-js fallback bugs ([#56](https://github.com/mudiageo/omni-svelte/pull/56))

- fix(drizzle): avoid duplicate timestamp columns when explicitly defined in schema fields ([#86](https://github.com/mudiageo/omni-svelte/pull/86))

- fix(schema): import isSystemRef and propagate non-AUTH002 diagnostics in reference fallback ([#84](https://github.com/mudiageo/omni-svelte/pull/84))

- fix(cli): automatically configure `allowBuilds` in `pnpm-workspace.yaml` for `@prisma/client` and `better-sqlite3` during `omni init` and `omni migrate` ([#73](https://github.com/mudiageo/omni-svelte/pull/73))

- fix: include .omni/auth-schema in drizzle config and per-schema imports ([#79](https://github.com/mudiageo/omni-svelte/pull/79))

- fix: synchronize persisted updated_at timestamp with in-memory model attributes on update ([#61](https://github.com/mudiageo/omni-svelte/pull/61))

- fix(remote): add browser export condition to prevent importing server-only modules in client bundles ([#78](https://github.com/mudiageo/omni-svelte/pull/78))

- fix: instantiate model before applying resource updates or deletes ([#61](https://github.com/mudiageo/omni-svelte/pull/61))

- fix: defer relationship evaluation in dynamic models to support circular schemas ([#62](https://github.com/mudiageo/omni-svelte/pull/62))

- fix(schema): append static hooks initialization to all generated model classes to prevent crashes on Model.create() ([#53](https://github.com/mudiageo/omni-svelte/pull/53))

- fix(schema): update model generator to use schema.relations instead of field.relationship to support eager loading ([#49](https://github.com/mudiageo/omni-svelte/pull/49))

- fix: inject relationships and declaration merging into generated models ([`654aee3`](https://github.com/mudiageo/omni-svelte/commit/654aee38029ab78f4fe95f58810f1e199411a168))

- fix(schema): generate inline index definitions inside pgTable callback ([#46](https://github.com/mudiageo/omni-svelte/pull/46))

- fix: register and export the Redis cache driver by default ([#88](https://github.com/mudiageo/omni-svelte/pull/88))

- fix(schema): resolve unknown relation target and double nesting in drizzle generator ([#55](https://github.com/mudiageo/omni-svelte/pull/55))

- fix: allow AST and Regex parsers to statically parse fluent field.* and relation.* APIs correctly and ignore comments ([#47](https://github.com/mudiageo/omni-svelte/pull/47))

- feat: support reusable field helper functions in schema parsers ([#86](https://github.com/mudiageo/omni-svelte/pull/86))

- refactor: move `drizzle-kit`, `@sveltejs/sv-utils`, and `empathic` to dependencies and directly export `defineConfig` in `./drizzle/kit` ([`63efd7f`](https://github.com/mudiageo/omni-svelte/commit/63efd7f3d7f8c55471f49a60affec442e38245f3))

## 0.3.0-next.9

### Patch Changes

- fix: register and export the Redis cache driver by default ([#88](https://github.com/mudiageo/omni-svelte/pull/88))

## 0.3.0-next.8

### Minor Changes

- feat: add additionalFields mapping and file watcher triggers for auth schemas ([#83](https://github.com/mudiageo/omni-svelte/pull/83))

- feat: add inverse relations support for auth tables in belongsTo and manyToMany ([#81](https://github.com/mudiageo/omni-svelte/pull/81))

### Patch Changes

- fix: provide default table types for auth references ([#86](https://github.com/mudiageo/omni-svelte/pull/86))

- fix(drizzle): avoid duplicate timestamp columns when explicitly defined in schema fields ([#86](https://github.com/mudiageo/omni-svelte/pull/86))

- fix(schema): import isSystemRef and propagate non-AUTH002 diagnostics in reference fallback ([#84](https://github.com/mudiageo/omni-svelte/pull/84))

- feat: support reusable field helper functions in schema parsers ([#86](https://github.com/mudiageo/omni-svelte/pull/86))

## 0.3.0-next.7

### Minor Changes

- feat: generate read-only models for auth tables and guard resource writes ([#80](https://github.com/mudiageo/omni-svelte/pull/80))

- feat(schema): add auth reference api supporting auth schema and string references ([#78](https://github.com/mudiageo/omni-svelte/pull/78))

- feat(auth): add auth registry to introspect better-auth drizzle schema ([#76](https://github.com/mudiageo/omni-svelte/pull/76))

- feat(schema): infer foreign key column types from target primary keys ([#78](https://github.com/mudiageo/omni-svelte/pull/78))

### Patch Changes

- fix: include .omni/auth-schema in drizzle config and per-schema imports ([#79](https://github.com/mudiageo/omni-svelte/pull/79))

- fix(remote): add browser export condition to prevent importing server-only modules in client bundles ([#78](https://github.com/mudiageo/omni-svelte/pull/78))

## 0.3.0-next.6

### Patch Changes

- refactor: move `drizzle-kit`, `@sveltejs/sv-utils`, and `empathic` to dependencies and directly export `defineConfig` in `./drizzle/kit` ([`63efd7f`](https://github.com/mudiageo/omni-svelte/commit/63efd7f3d7f8c55471f49a60affec442e38245f3))

## 0.3.0-next.5

### Minor Changes

- feat(cli): detect `ERR_PNPM_IGNORED_BUILDS` output and display actionable guidance to run `approve-builds` ([#73](https://github.com/mudiageo/omni-svelte/pull/73))

- feat: re-export `drizzle-kit` from `omni-svelte/drizzle/kit` and update generated drizzle config to use it, preventing module resolution errors ([#72](https://github.com/mudiageo/omni-svelte/pull/72))

### Patch Changes

- fix(cli): automatically configure `allowBuilds` in `pnpm-workspace.yaml` for `@prisma/client` and `better-sqlite3` during `omni init` and `omni migrate` ([#73](https://github.com/mudiageo/omni-svelte/pull/73))

## 0.3.0-next.4

### Minor Changes

- breaking: migrate to SvelteKit 3 stable ([#70](https://github.com/mudiageo/omni-svelte/pull/70))

- breaking: replace `$lib` with `#lib` imports ([#70](https://github.com/mudiageo/omni-svelte/pull/70))

## 0.3.0-next.3

### Minor Changes

- feat: add policy-based authorization with definePolicy, can, and authorize ([#58](https://github.com/mudiageo/omni-svelte/pull/58))

- feat: add caching and distributed locking ([#67](https://github.com/mudiageo/omni-svelte/pull/67))

- feat: pass fetched record to resource authorize context ([#61](https://github.com/mudiageo/omni-svelte/pull/61))

- feat: add framework-level rate limiting for remote functions and routes ([#68](https://github.com/mudiageo/omni-svelte/pull/68))

### Patch Changes

- fix: synchronize persisted updated_at timestamp with in-memory model attributes on update ([#61](https://github.com/mudiageo/omni-svelte/pull/61))

- fix: instantiate model before applying resource updates or deletes ([#61](https://github.com/mudiageo/omni-svelte/pull/61))

## 0.3.0-next.2

### Patch Changes

- fix: defer relationship evaluation in dynamic models to support circular schemas ([#62](https://github.com/mudiageo/omni-svelte/pull/62))

- fix: inject relationships and declaration merging into generated models ([`654aee3`](https://github.com/mudiageo/omni-svelte/commit/654aee38029ab78f4fe95f58810f1e199411a168))

## 0.3.0-next.1

### Patch Changes

- fix: change default schema parsing strategy from regex to ast to prevent nested object truncation ([#55](https://github.com/mudiageo/omni-svelte/pull/55))

- fix(database): migrate to Drizzle 1.0 connection API to fix silent postgres-js fallback bugs ([#56](https://github.com/mudiageo/omni-svelte/pull/56))

- fix(schema): resolve unknown relation target and double nesting in drizzle generator ([#55](https://github.com/mudiageo/omni-svelte/pull/55))

## 0.3.0-next.0

### Minor Changes

- feat: add omni-svelte/drizzle barrel exports for pg, mysql, and sqlite and update schema generators ([#48](https://github.com/mudiageo/omni-svelte/pull/48))

- breaking: upgrade drizzle-orm and drizzle-kit to 1.0.0-rc.4 ([#46](https://github.com/mudiageo/omni-svelte/pull/46))

- feat(schema): introduce new relations API (field.reference and relation.*) to support Drizzle 1.0 ([#47](https://github.com/mudiageo/omni-svelte/pull/47))

### Patch Changes

- fix(schema): append static hooks initialization to all generated model classes to prevent crashes on Model.create() ([#53](https://github.com/mudiageo/omni-svelte/pull/53))

- fix(schema): update model generator to use schema.relations instead of field.relationship to support eager loading ([#49](https://github.com/mudiageo/omni-svelte/pull/49))

- fix(schema): generate inline index definitions inside pgTable callback ([#46](https://github.com/mudiageo/omni-svelte/pull/46))

- fix: allow AST and Regex parsers to statically parse fluent field.* and relation.* APIs correctly and ignore comments ([#47](https://github.com/mudiageo/omni-svelte/pull/47))

## 0.2.3

### Patch Changes

- fix: inject relationships and declaration merging into generated models ([#59](https://github.com/mudiageo/omni-svelte/pull/59))

## 0.2.2

### Patch Changes

- fix(remote): correctly detect read-only stack on prototype chain (AggregateError) ([#42](https://github.com/mudiageo/omni-svelte/pull/42))

- fix: resolve runtime import error by using getDatabase() instead of missing database named export in virtual module ([#35](https://github.com/mudiageo/omni-svelte/pull/35))

- fix: automatically pass user hooks (handleError, handleFetch, etc) through using wildcard exports ([#40](https://github.com/mudiageo/omni-svelte/pull/40))

- fix(remote): prevent crash on escaping errors with read-only stacks and preserve rich error fields ([#42](https://github.com/mudiageo/omni-svelte/pull/42))

- fix(remote): remove redundant throw keyword before SvelteKit error calls ([#42](https://github.com/mudiageo/omni-svelte/pull/42))

## 0.2.2-next.4

### Patch Changes

- fix: automatically pass user hooks (handleError, handleFetch, etc) through using wildcard exports ([#40](https://github.com/mudiageo/omni-svelte/pull/40))

## 0.2.2-next.3

### Patch Changes

- fix(remote): remove redundant throw keyword before SvelteKit error calls ([#39](https://github.com/mudiageo/omni-svelte/pull/39))

## 0.2.2-next.2

### Patch Changes

- fix(remote): correctly detect read-only stack on prototype chain (AggregateError) ([`8240ee4`](https://github.com/mudiageo/omni-svelte/commit/8240ee40e34dd73be0a59af530992358da8a91a6))

## 0.2.2-next.1

### Patch Changes

- fix(remote): prevent crash on escaping errors with read-only stacks and preserve rich error fields ([`383303e`](https://github.com/mudiageo/omni-svelte/commit/383303eac15a5f103a61e9fa2cc3db23dea53c7e))

## 0.2.2-next.0

### Patch Changes

- fix: resolve runtime import error by using getDatabase() instead of missing database named export in virtual module ([#35](https://github.com/mudiageo/omni-svelte/pull/35))

## 0.2.1

### Patch Changes

- docs: update references from svelte.config.js to vite.config.ts to reflect SvelteKit 3 / OmniSvelte v0.2 configuration model ([#28](https://github.com/mudiageo/omni-svelte/pull/28))

- fix(vite): throw a clear error when sveltekit() and omniSvelte() are used together in vite.config.ts ([#29](https://github.com/mudiageo/omni-svelte/pull/29))

- fix(cli): explicitly inject omni-svelte version during init to respect --skip-install without triggering package resolution ([#26](https://github.com/mudiageo/omni-svelte/pull/26))

- fix(cli): replace sveltekit plugin with omniSvelte and preserve options during migration and initialization ([#27](https://github.com/mudiageo/omni-svelte/pull/27))

## 0.2.0

### Minor Changes

- breaking: move configuration from svelte.config.js to `omniSvelte()` in vite.config.ts with SvelteKit options under the `kit` namespace ([#21](https://github.com/mudiageo/omni-svelte/pull/21))

- breaking: restructure CLI commands — `omni add` repurposed, `omni migrate` moved to `omni db migrate` ([#12](https://github.com/mudiageo/omni-svelte/pull/12))

  > **Migration guide:** See [CLI reference](/docs/cli) for the updated command structure.

- feat: add `resource()` function to auto-generate remote functions (list, get, create, update, remove) ([#24](https://github.com/mudiageo/omni-svelte/pull/24))

- feat: add `formSchema()` helper to derive Zod object schemas from model definitions ([#24](https://github.com/mudiageo/omni-svelte/pull/24))

- feat: add `fromURL` helper for syncing URL query parameters with remote list queries. ([#24](https://github.com/mudiageo/omni-svelte/pull/24))

- feat: add `getModel` utility to retrieve model classes dynamically by name from the registry ([#24](https://github.com/mudiageo/omni-svelte/pull/24))

- feat(cli): add full `omni` CLI command suite ([#11](https://github.com/mudiageo/omni-svelte/pull/11))

- feat: add `omni generate remote` CLI command to scaffold remote function files ([#24](https://github.com/mudiageo/omni-svelte/pull/24))

- feat(cli): add `--package-manager` flag to the `add` command ([#12](https://github.com/mudiageo/omni-svelte/pull/12))

- feat(cli): add Vite+ (vp) and Deno package manager support ([#12](https://github.com/mudiageo/omni-svelte/pull/12))

- feat: auto-enable experimental remoteFunctions and async compiler flags ([#22](https://github.com/mudiageo/omni-svelte/pull/22))

- feat: export standalone `omni()` Vite plugin ([#23](https://github.com/mudiageo/omni-svelte/pull/23))

- chore(deps): bump deps to @sveltejs/kit@3.0.0-next.11, svelte@5.56.7, vite@8.1.5, and @sveltejs/vite-plugin-svelte@7.2.0 ([`ccc20a6`](https://github.com/mudiageo/omni-svelte/commit/ccc20a6128e81a6b629bf7c9fc5ef1da5e93ed36))

### Patch Changes

- fix: exclude primary key from Zod create schema ([`0582b4a`](https://github.com/mudiageo/omni-svelte/commit/0582b4a92dc1a26b225dc97b0429d456414ad03e))

- fix: add string-based model resolution for relationships to prevent circular dependency issues between models, and add fallback to `ownerKey` / `localKey` during relation loading. ([#24](https://github.com/mudiageo/omni-svelte/pull/24))

- fix: add recursive `toJSON` method to BaseRecord to fix serialization for Date, JSON, and relationship fields. ([#24](https://github.com/mudiageo/omni-svelte/pull/24))

- fix: wrap database export in a lazy proxy to prevent top-level initialization errors in some contexts ([#21](https://github.com/mudiageo/omni-svelte/pull/21))

## 0.1.1

### Patch Changes

- 934ab6c: fix: export Factory and Faker from database entrypoint
- 03d70b0: fix: remove unpublished `@omni-svelte/shared` dependency from core package to prevent installation errors

## 0.1.0

### Minor Changes

- 7413d4c: feat(db): `drizzle.config.ts` is now auto-generated from your schema config

  omni-svelte will automatically create and keep `drizzle.config.ts` in sync with your schema output configuration. You no longer need to manually maintain the schema path in two places.

- fe0330f: feat: Initial release of the omni-svelte framework! 🎉

  **Batteries Included Framework for SvelteKit**

  Transform any SvelteKit app into a production-ready powerhouse with enterprise-grade features out of the box.

  ### Features Included in v0.1.0:

  🗄️ **Database & ORM (powered by Drizzle)** (4615134, #6)
  - ActiveRecord-style `Model` class and `createModel` helper
  - Model relationships: `hasMany`, `belongsTo`, `hasOne`, `belongsToMany`
  - Lifecycle hooks: `creating`, `created`, `updating`, `updated`, `deleted`
  - Integrated test data generation via `Factory` & `Faker` classes

  🔐 **Authentication (powered by Better-Auth)** (#7)
  - First-class support for email/password, magic links, 2FA, passkeys, and OAuth
  - Auto-generated BetterAuth server config from `svelte.config.js`

  📋 **Central Schema & Code Generation** (#4)
  - Define your entire data model in a single schema file (`defineSchema`)
  - Auto-generates Drizzle tables, Zod validators, and typed model files
  - Zero-config Vite plugin for on-the-fly code generation

  📦 **Virtual Modules & Path Aliases** (779be17)
  - `$auth/server` & `$auth/client` for instant Better-Auth instances
  - `$db` for raw Drizzle database access
  - `$models/*` auto-generated typed model classes
  - `$schema` all generated Drizzle table definitions
  - `$validation/*` auto-generated Zod schemas

  🔌 **Extensible Plugin System** (71e4388)
  - Full `OmniPlugin` architecture to extend the framework
  - First-party packages included: `@omni-svelte/shared`, `@omni-svelte/plugins`

  🛠️ **Core Infrastructure Stubs** (71e4388)
  - Initial framework foundations laid out for: Mail, Job Queues, Caching, Event Bus, File Storage, Notifications, and CLI scaffolds.

- e110854: feat(schema): `field.*` fluent field-definition builder

  You can now define your schema fields using a chainable builder API instead of raw object literals.

### Patch Changes

- a5cdc7c: ## Fix: DrizzleGenerator now correctly serialises object and JSON defaults

  Previously, setting `default: {}` (or any object) on a JSON/array field caused the generated Drizzle schema to emit invalid code like `.default([object Object])` or `.default(''{')`.

  **Root cause**: `generateColumnDefinition` used plain template interpolation (`${field.default}`) for non-string values, which coerced objects to `[object Object]`.

  **Fixed behaviour**:

  | Default value        | Before (broken)             | After (correct)        |
  | -------------------- | --------------------------- | ---------------------- |
  | `{}` (object)        | `.default([object Object])` | `.default('{}')`       |
  | `"{}"` (JSON string) | `.default('{}')` ✓          | `.default('{}')` ✓     |
  | `[]` (array)         | `.default()`                | `.default('[]')`       |
  | `null`               | `.default(null)` ✓          | `.default(null)` ✓     |
  | `true` / `42`        | `.default(true)` ✓          | `.default(true)` ✓     |
  | `'active'` (string)  | `.default('active')` ✓      | `.default('active')` ✓ |

- Updated dependencies [057020f]
  - @omni-svelte/shared@0.1.0

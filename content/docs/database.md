---
title: Database
description: Using the Drizzle-powered database layer in omni-svelte.
---

# Database

omni-svelte wraps [Drizzle ORM](https://orm.drizzle.team) and extends it with auto-generated models, typed query builders, and schema-driven code generation.

## Setup

omni-svelte automatically infers your database dialect from `DATABASE_URL` and falls back to a zero-config local SQLite database (`file:./.omni/local.db` via `@libsql/client`) when no URL is set:

| `DATABASE_URL`                                                    | Dialect             | Driver                                     |
| ----------------------------------------------------------------- | ------------------- | ------------------------------------------ |
| _(unset)_                                                         | `sqlite` (fallback) | `@libsql/client` (`file:./.omni/local.db`) |
| `file:./dev.db`, `sqlite:...`, `libsql://...`, `*.db`, `*.sqlite` | `sqlite`            | `@libsql/client`                           |
| `postgres://...`, `postgresql://...`                              | `pg`                | `postgres`                                 |
| `mysql://...`                                                     | `mysql`             | `mysql2` (install with `pnpm add mysql2`)  |

Resolution precedence is: **unified config (`database.dialect`) → legacy aliases (`schema.generation.drizzle.dialect` / `database.connection.dialect`) → `DATABASE_URL` inference → SQLite fallback**.

For remote libsql / Turso databases, set `DATABASE_AUTH_TOKEN` alongside your `libsql://` `DATABASE_URL`. Bare file paths (`./dev.db`) and `sqlite:` URLs are automatically normalized to `file:` for `@libsql/client`.

Enable the database integration in `vite.config.ts` (required even when using the default SQLite fallback):

```js
omni: {
  database: {
    enabled: true,
    connection: { url: process.env.DATABASE_URL }
  }
}
```

### Read replicas and connection pooling

Configure read replicas and pool options in `vite.config.ts`:

```ts
omniSvelte({
	database: {
		enabled: true,
		connection: {
			url: process.env.DATABASE_URL,
			pool: { max: 10 } // passed to the driver (postgres/mysql)
		},
		replicas: [process.env.DATABASE_REPLICA_URL!]
		// or: replicas: [{ url: process.env.DATABASE_REPLICA_URL!, authToken: process.env.DATABASE_REPLICA_TOKEN }]
	}
});
```

When replicas are configured, omni-svelte creates a Drizzle `withReplicas(primary, replicas)` instance. Use `db.$primary` for writes (default) and `db.$replicas`/read routing as provided by Drizzle. Replicas use the same resolved dialect as the primary; for remote libsql/Turso replicas you can pass `authToken` per replica. This requires a `drizzle-orm` version that exports `withReplicas()`.

### Dialect mismatch guard

If the resolved dialect disagrees with your `DATABASE_URL`, existing generated schema files, or `.omni/auth-schema.ts`, omni-svelte logs a clear warning and **pauses auto-migrations** so it never silently pushes the wrong dialect's DDL. Run `omni doctor` to inspect the resolved dialect, source (`config` / `env` / `fallback`), masked URL, driver package, and any detected mismatches (note: `omni doctor` reads `process.env.DATABASE_URL` directly without loading Vite config).

## Schema files

Define your tables in files ending with `.schema.ts`:

```ts
// src/lib/posts.schema.ts
import { defineSchema, field } from 'omni-svelte/schema';

export default defineSchema('posts', {
	id: field.uuid().primaryKey().defaultRandom(),
	title: field.string().notNull(),
	content: field.string(),
	published: field.boolean().default(false),
	createdAt: field.timestamp().defaultNow()
});
```

omni-svelte watches these files and generates:

- A Drizzle schema (`src/lib/db/server/schema.ts`)
- Zod validators (`src/lib/db/validation/`)
- Typed model classes with CRUD methods (`src/lib/db/models/`)

## Using generated models

```ts
// +page.server.ts
import { PostModel } from '#lib/db/models/posts';

export async function load() {
	const posts = await PostModel.findMany({
		where: { published: true },
		orderBy: { createdAt: 'desc' }
	});

	return { posts };
}
```

## Migrations

```bash
# Push schema changes directly to the database (dev)
pnpm db:push

# Generate and run migration files (production)
pnpm db:migrate

# Open Drizzle Studio
pnpm db:studio
```

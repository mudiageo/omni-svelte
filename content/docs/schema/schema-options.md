---
title: Schema Options
description: Table-level options for defineSchema — timestamps, soft deletes, indexes, realtime, fillable, and hidden.
section: Schema
order: 4
---

# Schema Options

The third argument to `defineSchema` controls table-level behaviour.

```ts
defineSchema('posts', fields, {
	// Auto-add createdAt / updatedAt timestamp columns
	timestamps: true,

	// Soft deletes — adds deletedAt column, filters queries automatically
	softDeletes: false,

	// Indexes — string = single column, array = composite
	indexes: ['slug', ['userId', 'published']],

	// Mass-assignable fields (default: 'auto' = all non-PK, non-timestamp)
	fillable: 'auto',

	// Fields hidden from .toJSON() (default: 'auto' = password fields)
	hidden: 'auto',

	// Real-time push events
	realtime: {
		enabled: true,
		events: ['created', 'updated', 'deleted'],
		channels: (record) => [`posts`, `users.${record.userId}`]
	}
});
```

## `timestamps`

When `true`, OmniSvelte adds `createdAt` and `updatedAt` columns and keeps `updatedAt` current automatically.

## `softDeletes`

When `true`, adds a `deletedAt` nullable timestamp. `Posts.query()` automatically filters out soft-deleted rows; use `.withTrashed()` to include them.

## `indexes`

```ts
indexes: [
	'slug', // single-column index on `slug`
	['userId', 'published'] // composite index
];
```

For unique, named, or partial (filtered) indexes, use the object form:

```ts
import { and, eq, isNull } from 'omni-svelte/schema';

indexes: [
	{ fields: ['orgId', 'userId'], unique: true },

	// Shorthand object -> isNull/eq/and helpers
	{ fields: ['orgId', 'userId'], unique: true, where: { deletedAt: null, status: 'active' } },

	// Drizzle-mirroring predicate helpers (serializable, codegen'd to real Drizzle helpers)
	{
		name: 'active_memberships',
		fields: ['orgId', 'userId'],
		unique: true,
		where: and(isNull('deletedAt'), eq('status', 'active'))
	},

	// Raw SQL escape hatch (emitted as sql`...`)
	{ fields: ['orgId', 'userId'], unique: true, where: 'deleted_at IS NULL' }
];
```

| Property | Type                                | Description                                                                                                                                                             |
| -------- | ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`   | `string`                            | Custom index name (defaults to `<table>_<fields...>_idx`)                                                                                                               |
| `fields` | `string[]`                          | Columns to index, in order (composite indexes supported)                                                                                                                |
| `unique` | `boolean`                           | Create a unique index instead of a regular one                                                                                                                          |
| `where`  | `string \| object \| helper`        | Partial-index predicate. Prefer shorthand object (`{ deletedAt: null }`) or helpers (`isNull/eq/and/or/...`) for common cases; use a raw SQL string for escape hatches. |
| `type`   | `'btree' \| 'hash' \| 'gin' \| ...` | Index access method (where supported by the database)                                                                                                                   |

Helper predicates are schema-field based (use field names like `'deletedAt'`, not table columns). Supported helpers: `isNull`, `isNotNull`, `eq`, `ne`, `gt`, `gte`, `lt`, `lte`, `and`, `or`.

> Raw SQL `where` strings are emitted directly as Drizzle `sql` template fragments. Do not interpolate untrusted input.

## `realtime`

Requires the realtime feature (planned). When enabled, OmniSvelte broadcasts WebSocket events on model changes to the specified channels.

## `hidden`

Fields excluded from `.toJSON()` and client-side serialization:

```ts
hidden: ['password', 'internalNotes'];
// or
hidden: 'auto'; // automatically hides fields of type field.password()
```

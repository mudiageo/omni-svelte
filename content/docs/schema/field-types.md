---
title: Field Types
description: Complete reference for all field.* builder types and chainable modifiers.
section: Schema
order: 3
---

# Field Types

Complete reference for the `field.*` builder API.

## Core types

| Builder                           | Drizzle column              | TypeScript type |
| --------------------------------- | --------------------------- | --------------- |
| `field.serial()`                  | `serial()`                  | `number`        |
| `field.string(length?)`           | `varchar(n)` / `text()`     | `string`        |
| `field.integer()`                 | `integer()`                 | `number`        |
| `field.boolean()`                 | `boolean()`                 | `boolean`       |
| `field.timestamp()`               | `timestamp()`               | `Date`          |
| `field.timestamp({withTimezone})` | `timestamp({withTimezone})` | `Date`          |
| `field.timestamptz()`             | `timestamp({withTimezone})` | `Date`          |
| `field.date()`                    | `timestamp()`               | `Date`          |
| `field.json()`                    | `json()`                    | `unknown`       |
| `field.jsonb()`                   | `jsonb()`                   | `unknown`       |
| `field.money()`                   | `decimal(10,2)`             | `string`        |
| `field.richtext()`                | `text()`                    | `string`        |
| `field.enum(...values)`           | `pgEnum()`                  | `union`         |

## Relation field type

### `field.reference(target)`

Creates a foreign-key column with a database-level constraint pointing at the target schema or auth table's primary key. The column type is **automatically inferred from the target primary key**:

- `text` primary key &rarr; `text()` / `varchar(255)`
- `uuid` primary key &rarr; `uuid()` / `varchar(36)` / `text()`
- `serial` / `integer` primary key &rarr; `integer()` / `int()`
- `bigint` primary key &rarr; `bigint()`

#### Referencing Other Schemas

```ts
import { defineSchema, field } from 'omni-svelte/schema';
import authorSchema from './author.schema.js';

export const postSchema = defineSchema('posts', {
	id: field.serial().primaryKey(),
	title: field.string().required(),
	authorId: field.reference(() => authorSchema).required()
});
```

#### Referencing Auth Tables

You can reference Better Auth tables using the typed `auth` reference proxy or by string key:

```ts
import { defineSchema, field, auth } from 'omni-svelte/schema';

export const postSchema = defineSchema('posts', {
	id: field.serial().primaryKey(),
	title: field.string().required(),
	// Type-safe reference to auth 'user' table
	authorId: field.reference(() => auth.user).required()
	// Or using string key:
	// authorId: field.reference('user').required(),
});
```

Modifiers:

- `.required()` adds a `NOT NULL` constraint.
- `.unsigned()` can be applied to integer/serial references (throws if applied to non-integer targets).
- `.default(...)` specifies a column default.

| Parameter | Type                                                               | Description                                                                  |
| --------- | ------------------------------------------------------------------ | ---------------------------------------------------------------------------- |
| `target`  | `(() => Schema \| SystemSchemaRef) \| (keyof AuthTables & string)` | Target schema thunk, `auth.<table-name>` reference, or auth table string key |

> See the [Relations](/docs/schema/relations) page for the full pattern including `relation.belongsTo`, `manyToMany`, and polymorphic associations.

## Semantic types

These map to underlying column types but also configure model validation and hooks:

| Builder                           | Column                              | Extra behaviour                                                          |
| --------------------------------- | ----------------------------------- | ------------------------------------------------------------------------ |
| `field.email()`                   | `text()`                            | Zod `.email()` validation                                                |
| `field.password()`                | `text()`                            | Auto-bcrypt via `.hash()` modifier                                       |
| `field.url()`                     | `text()`                            | Zod `.url()` validation                                                  |
| `field.slug()`                    | `text()`                            | Zod slug-format validation                                               |
| `field.uuid()`                    | `uuid()`                            | Supports DB-generated `gen_random_uuid()` default via `.defaultRandom()` |
| `field.timestamptz()`             | `timestamp({ withTimezone: true })` | Timezone-aware timestamp (Postgres `timestamptz`)                        |
| `field.timestamp({withTimezone})` | `timestamp({ withTimezone: true })` | Timezone-aware timestamp via option                                      |

## Modifiers (chainable)

All modifiers return the same `FieldDefinition` and can chain in any order:

```ts
// Column constraints
.required()          // .notNull()
.optional()          // removes .notNull()
.unique()            // .unique()
.primaryKey()        // .primaryKey()
.default(value)      // .default(value)
.defaultRandom()     // .defaultRandom() — DB-generated random default (e.g. UUID PKs)
.references(col)     // foreign key — 'table.column'

// String-specific
.minLength(n)        // Zod .min(n)
.maxLength(n)        // Zod .max(n)

// Password-specific
.requireUppercase()  // Zod custom validation
.requireNumbers()    // Zod custom validation
.hash()              // bcrypt on create/update

// Number-specific
.min(n)
.max(n)
.positive()
.integer()           // Zod .int()
```

## Examples

```ts
// UUID primary key
id: field.uuid().primaryKey().defaultRandom(),

// Required varchar with unique constraint
email: field.email().required().unique(),

// Auto-hashed password
password: field.password().required().minLength(8).hash(),

// Enum with default
role: field.enum('user', 'admin', 'moderator').default('user'),

// Foreign key column (pair with relation.belongsTo — see Relations)
authorId: field.reference(() => userSchema).required(),

// Optional rich text
bio: field.richtext().optional(),

// JSON blob
metadata: field.json().optional(),

// Binary JSON (Postgres jsonb)
settings: field.jsonb().optional(),

// Timezone-aware timestamps
createdAt: field.timestamptz().required(),
updatedAt: field.timestamp({ withTimezone: true }).required(),
```

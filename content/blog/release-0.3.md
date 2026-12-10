---
title: 'OmniSvelte v0.3: Auth, Caching, and Core Foundations'
description: 'v0.3 brings auth schema integration, typed policies, cache-backed rate limiting, and a real cache manager — plus SvelteKit 3 and Drizzle 1.0 upgrades.'
date: 2026-12-09
author: 'Mudiaga Arharhire'
tags: ['announcement', 'release']
featured: true
draft: false
---

# OmniSvelte v0.3: Auth, Caching, and Core Foundations

I'm happy to release the next version of OmniSvelte. It's been in the works for a while, and I had to push some planned features to the next release, but this one ships a solid set of new primitives and brings OmniSvelte in line with SvelteKit 3.

This release focuses on the app foundations you build on after CRUD: auth schema integration, typed authorization, rate limiting, and caching.

## Install / upgrade

```bash
npm install omni-svelte@latest
# or
pnpm add omni-svelte@latest
```

## Upgrade notes

### SvelteKit 3

OmniSvelte now fully targets SvelteKit 3. As part of this, we switched our internal imports from `$lib` to `#lib`, aligning with the SvelteKit 3 direction.

SvelteKit 3 is the supported path going forward. I considered supporting both SvelteKit 2+, but it wasn't worth the maintenance cost. In practice, there may not be a hard blocker for SvelteKit 2 projects if you already have the `#lib` subpath alias set up, but it isn't tested or officially supported.

### Drizzle 1.0 RC

Good times — Drizzle finally hit 1.0 RC (yes, really), and we've upgraded. The most notable change for OmniSvelte is the move from the Drizzle 0.x API to Drizzle 1.0's Relational Queries v2 API, along with the related schema/query updates on our side.

OmniSvelte now re-exports Drizzle from `omni-svelte/drizzle` (and `omni-svelte/drizzle/pg`, `mysql`, `sqlite`) plus `omni-svelte/drizzle/kit`. The goal is to reduce the need to install `drizzle-orm`/`drizzle-kit` separately for the common setup. Eventually you wouldnt need to install them altogether.

> **Known issue:** `omni db *` currently shells out to the `drizzle-kit` CLI and may still require `drizzle-orm` to be installed in your project. I'm looking into improving this (possibly with the Drizzle Kit programmatic API) so the CLI setup is smoother.

## Auth schema integration

If you've tried wiring auth into an OmniSvelte schema, you've probably hit the awkward part: there wasn't a clean way to reference auth tables from your own models.

This release fixes that with typed [`auth.*` references](/docs/authentication/auth-schema-integration) and generated [read-only auth models](/docs/schema/auth-tables#querying-read-only-auth-models), so your app schema and auth schema can live in one migration stream.

```ts
import { defineSchema, field, relation, auth } from 'omni-svelte/schema';

export const postSchema = defineSchema('posts', {
	id: field.serial().primaryKey(),
	title: field.string(255).required(),

	authorId: field.reference(() => auth.user).required(),
	author: relation.belongsTo(() => auth.user, {
		via: 'authorId',
		inverse: { name: 'posts', kind: 'hasMany' }
	})
});
```

`field.reference()` infers the foreign-key type from the target auth table's primary key (for example, auth tables which usually default to text IDs stay text). OmniSvelte also generates read-only models for auth tables like `User` and `Session`, so you can query them through the normal model APIs, but writes are guarded. Auth mutations should go through Better Auth's APIs.

```ts
import { User } from '$models/auth';

const user = await User.find(userId);
const userWithPosts = await User.with(['posts']).find(userId);
```

### Inverse relations

Because auth tables are managed by internally (not by your `defineSchema`), you declare the [inverse relation](/docs/schema/auth-tables#inverse-relations-on-auth-tables) on your app-side relation with `inverse`. OmniSvelte registers that virtual relation on the auth model, which makes eager loading from the auth side work (like `User.with(['posts'])` above).

### Additional fields

If you need extra columns on auth tables, such as a `role` or `newsletter` flag on `user`, you can add an [additional fields mapping](/docs/schema/auth-tables#adding-custom-data-profile-pattern-vs-additionalfields) in your `omniSvelte()` config using Omni field builders (or regular additionalFields object):

```ts
// vite.config.ts
import { defineConfig } from 'vite';
import { omniSvelte } from 'omni-svelte/vite';
import { field } from 'omni-svelte/schema';

export default defineConfig({
	plugins: [
		omniSvelte({
			auth: {
				enabled: true,
				user: {
					additionalFields: {
						role: field.string().default('user'),
						newsletter: field.boolean().default(false)
					}
				}
			}
		})
	]
});
```

OmniSvelte maps these into the generated auth schema and types, so the extra fields stay in sync without a separate manual schema.

We'd like feedback on this design: does the field builder pattern feel natural here, or would you prefer a plain object config?

For the full setup, see the [auth schema integration](/docs/authentication/auth-schema-integration) and [auth tables](/docs/schema/auth-tables) docs.

## Typed authorization

We've added composable, reusable [authorization policies](/docs/authentication/policies). You define a policy once with `definePolicy()` and use it anywhere. Use `can()` when you want to check access, or `authorize()` when you want to enforce it (it throws a `ForbiddenError`).

```ts
import { definePolicy, can, authorize } from 'omni-svelte/auth';
import { Post } from '$models';

export const postPolicy = definePolicy(Post, {
	before: (user) => ((user as any)?.role === 'admin' ? true : undefined),
	update: (user, post) => user?.id === post?.authorId,
	remove: (user, post) => user?.id === post?.authorId
});

const allowed = await can(locals.user, 'update', post, postPolicy);

await authorize(locals.user, 'update', post, postPolicy); // throws ForbiddenError if denied
```

Policies default to deny when no rule matches, so access is explicit. You can also plug them into `resource()` via the `authorize` hook.

## Rate limiting

Like auth, v0.3 includes a [global rate-limit hook](/docs/authentication/rate-limiting) and a `rateLimit()` wrapper. It's backed by the [cache API](/docs/caching/introduction), uses a fixed-window counter, and returns a `Retry-After` header when a request is limited.

```ts
// vite.config.ts
import { defineConfig } from 'vite';
import { omniSvelte } from 'omni-svelte/vite';

export default defineConfig({
	plugins: [
		omniSvelte({
			rateLimit: {
				window: '1m',
				max: 60
			}
		})
	]
});
```

For per-handler limits, wrap the handler with `rateLimit()`:

```ts
import { rateLimit } from 'omni-svelte/auth';

export const sendMessage = rateLimit({ window: '30s', max: 10 }, async (data, event) => {
	// handle request
});
```

This is intentionally a foundation: the current implementation is fixed-window only, and per-remote limiting is manual right now. We plan to expand to sliding windows and other rate-limiting strategies/configuration, and to explore a declarative per-remote rate-limit option

## Caching

We've implemented a [caching API](/docs/caching/introduction) with in-memory and Redis drivers. It's a small cache manager with the quality-of-life pieces you'd expect: named stores, tags, namespacing, `remember()`, invalidation, TTLs, and locks.

```ts
import { cache } from '$omni/cache';

const post = await cache.remember(`post:${id}`, () => Post.find(id), { ttl: 600 });

await cache.tags('posts', `user:${userId}`).set(`post:${post.id}`, post);
await cache.tags('posts').flush();
```

```ts
await cache.lock('generate:report', { ttl: 30 }).block(async () => {
	return await buildReport();
});
```

The Redis driver is registered and exported by default (you can still `extend()` manually for custom wiring). We also plan to ship `cache:clear`/`cache:stats` CLI commands soon.

## Docs & SEO polish

We also gave the docs site a proper SEO pass: meta tags, Open Graph/Twitter metadata, JSON-LD, a prerendered sitemap, `robots.txt`, and OG image assets across the main pages. We also fixed sitemap base URL resolution so generated URLs use the real site origin (`SITE_URL` / request origin / configured fallback) instead of the wrong canonical host. More visible online — yay.

## Also in this release

A few smaller changes worth calling out:

- Switched [schema parsing](/docs/schema/define-schema) to the AST parser by default because it's more accurate (regex was getting brittle). We plan to look into faster parsing options, possibly OXC.
- Schema/parser fixes: fluent field/relation parsing, relation/nesting fixes, timestamp deduplication, and reusable field helpers.
- Auth/schema fixes: `additionalFields` mapping, inverse relations for auth tables, and default auth table handling.
- Fixed remote browser exports to avoid server-only imports leaking into client bundles.
- Model/resource fixes: instantiate before update/delete, `updated_at` sync, and pass the fetched record to `authorize()`.
- DX/tooling: Vite+ migration and better pnpm ignored-builds (`allowBuilds`) guidance.

## To be continued

I would have loved to complete the full planned feature set for this release, but I didn't want to delay it further. The other platform APIs are still coming: real mail providers (console works today), real queue workers/drivers, storage drivers, DB-backed notifications, and row-level multi-tenancy.

The same goes for some of the foundations in this post, like Redis auto-registration + cache CLI and a declarative per-remote rate-limit option. The [roadmap](/docs/roadmap) has the up-to-date status.

## What's next

Try `omni-svelte@latest`, read the docs, and tell me where it feels rough. If you hit pain points or missing pieces, open an [issue](https://github.com/mudiageo/omni-svelte/issues) or send feedback — even small papercuts help. I can't wait to hear what you build with it.

---
title: Quick Start
description: Build your first end-to-end omni-svelte blog with a schema, generated models, and remote functions.
---

# Quick Start

This guide walks you through building a working blog app with omni-svelte — from scaffolding and defining your schema to listing and creating posts with SvelteKit remote functions.

## 1. Scaffold a new project

```bash
pnpx omni-svelte init my-blog
cd my-blog
```

The CLI creates a SvelteKit project with TypeScript and Tailwind, installs `omni-svelte`, and configures `vite.config.ts` in one step.

## 2. Configure omni-svelte

Pass omni-svelte options at the top level of `omniSvelte(...)` and SvelteKit options under `kit`:

```ts
// vite.config.ts
import adapter from '@sveltejs/adapter-auto';
import { vitePreprocess } from '@sveltejs/vite-plugin-svelte';
import { omniSvelte } from 'omni-svelte/vite';
import { defineConfig } from 'vite';

export default defineConfig({
	plugins: [
		omniSvelte({
			preprocess: vitePreprocess(),
			kit: { adapter: adapter() },
			database: {
				enabled: true,
				connection: { url: process.env.DATABASE_URL }
			},
			auth: {
				enabled: true,
				secret: process.env.BETTER_AUTH_SECRET
			}
		})
	]
});
```

## 3. Set up environment variables

```env
# .env
# Optional — omit to use zero-config local SQLite (file:./.omni/local.db via @libsql/client)
# DATABASE_URL=postgres://user:password@localhost:5432/my-blog
BETTER_AUTH_SECRET=your-secret-here
BETTER_AUTH_URL=http://localhost:5173
```

## 4. Define the `posts` schema

```bash
pnpx omni-svelte generate schema posts
```

Edit `src/lib/db/schemas/posts.schema.ts`:

```ts
import { defineSchema, field } from 'omni-svelte/schema';

export default defineSchema('posts', {
	id: field.string().primaryKey(),
	title: field.string().notNull(),
	content: field.string(),
	published: field.boolean().default(false),
	createdAt: field.timestamp().defaultNow()
});
```

## 5. Push the schema and start the dev server

```bash
pnpm db:push
pnpm dev
```

omni-svelte generates your Drizzle table, Zod validators, typed `PostModel`, and auth config on first start.

## 6. Create remote functions for posts

Add `src/lib/posts.remote.ts` to query and create posts using the generated model:

```ts
// src/lib/posts.remote.ts
import { query, command } from '$app/server';
import { PostModel } from '#lib/db/models/posts';
import * as z from 'zod';

export const getPosts = query(async () => {
	return await PostModel.findMany({
		orderBy: { createdAt: 'desc' }
	});
});

export const createPost = command(
	z.object({
		title: z.string().min(1),
		content: z.string().optional()
	}),
	async ({ title, content }) => {
		const post = await PostModel.create({
			id: crypto.randomUUID(),
			title,
			content: content ?? '',
			published: true
		});
		await getPosts().refresh();
		return post;
	}
);
```

## 7. Render and create posts in `+page.svelte`

```svelte
<!-- src/routes/+page.svelte -->
<script lang="ts">
	import { getPosts, createPost } from '#lib/posts.remote';

	const posts = getPosts();
	let title = $state('');
	let content = $state('');

	async function handleSubmit(event: SubmitEvent) {
		event.preventDefault();
		if (!title.trim()) return;
		await createPost({ title, content });
		title = '';
		content = '';
	}
</script>

<h1>My Blog</h1>

<form onsubmit={handleSubmit}>
	<input bind:value={title} placeholder="Post title" required />
	<textarea bind:value={content} placeholder="Write something..."></textarea>
	<button type="submit">Publish</button>
</form>

{#if posts.loading}
	<p>Loading posts...</p>
{:else if posts.current?.length}
	<ul>
		{#each posts.current as post (post.id)}
			<li>
				<h2>{post.title}</h2>
				<p>{post.content}</p>
			</li>
		{/each}
	</ul>
{:else}
	<p>No posts yet. Publish your first one above!</p>
{/if}
```

Open `http://localhost:5173`, publish a post, and see it persisted and rendered immediately.

---

## Using an existing SvelteKit project?

Skip step 1 and run:

```bash
pnpx omni-svelte migrate sveltekit
```

See the [Installation guide](/docs/getting-started/installation) for full details.

---
title: $validation
description: Import auto-generated Zod or Valibot schemas for create and update operations.
section: Virtual Modules
order: 6
---

# `$validation`

`$validation` is a barrel export of all generated validation schemas. **Universal — safe in both server and client code.**

By default, generated schemas use [Zod](https://zod.dev). Set `schema.validation.library: 'valibot'` in your OmniSvelte config to generate [Valibot](https://valibot.dev) schemas instead:

```js
omniSvelte({
	schema: {
		validation: { library: 'valibot' }
	}
});
```

Both libraries are supported by `formSchema()` and SvelteKit remote functions through Standard Schema. The generated import changes accordingly (`z` from `omni-svelte/validation` for Zod, `v` from `omni-svelte/validation` for Valibot).

## Import

```ts
// Barrel
import { createPostSchema, updatePostSchema } from '$validation';

// Direct
import { createPostSchema, updatePostSchema } from '$validation/posts.validation';
```

## Generated schemas

For a schema with required fields `title`, `content`, `userId` and optional `published`:

### Zod (default)

```ts
// $validation/posts.validation
import { z } from 'omni-svelte/validation';

export const postsCreateSchema = z.object({
	title: z.string().max(255),
	content: z.string(),
	userId: z.number().int(),
	published: z.boolean().optional()
});

export const postsUpdateSchema = z.object({
	title: z.string().max(255).optional(),
	content: z.string().optional(),
	userId: z.number().int().optional(),
	published: z.boolean().optional()
});

export type PostsCreate = z.infer<typeof postsCreateSchema>;
export type PostsUpdate = z.infer<typeof postsUpdateSchema>;
```

### Valibot

```ts
// $validation/posts.validation
import { v } from 'omni-svelte/validation';

export const postsCreateSchema = v.object({
	title: v.pipe(v.string(), v.maxLength(255)),
	content: v.string(),
	userId: v.pipe(v.number(), v.integer()),
	published: v.optional(v.boolean())
});

export const postsUpdateSchema = v.object({
	title: v.optional(v.pipe(v.string(), v.maxLength(255))),
	content: v.optional(v.string()),
	userId: v.optional(v.pipe(v.number(), v.integer())),
	published: v.optional(v.boolean())
});

export type PostsCreate = v.InferOutput<typeof postsCreateSchema>;
export type PostsUpdate = v.InferOutput<typeof postsUpdateSchema>;
```

For Valibot, use `v.safeParse(schema, input)` and `v.ValiError` (or `safeParse` from `omni-svelte/validation`, which returns a normalized `error` for either library).

## In form actions

```ts
// +page.server.ts
import { postsCreateSchema } from '$validation/posts.validation';
import { safeParse } from 'omni-svelte/validation';
import { fail } from '@sveltejs/kit';

export const actions = {
	default: async ({ request }) => {
		const data = Object.fromEntries(await request.formData());
		const result = safeParse(postsCreateSchema, data);

		if (!result.success) {
			return fail(400, {
				errors: result.error?.message
			});
		}

		const post = await Posts.create(result.data);
		return { success: true, postId: post.id };
	}
};
```

## In API routes

```ts
// src/routes/api/posts/+server.ts
import { postsCreateSchema } from '$validation/posts.validation';
import { safeParse } from 'omni-svelte/validation';
import { json, error } from '@sveltejs/kit';

export async function POST({ request }) {
	const body = await request.json();
	const result = safeParse(postsCreateSchema, body);

	if (!result.success) {
		error(400, { message: 'Validation failed', errors: result.error?.message });
	}

	const post = await Posts.create(result.data);
	return json(post, { status: 201 });
}
```

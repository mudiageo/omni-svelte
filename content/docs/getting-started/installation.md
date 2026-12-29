---
title: Installation
description: Create a new omni-svelte app or add it to an existing SvelteKit project.
section: Getting Started
order: 2
---

# Installation

## Prerequisites

- Node.js >= 22
- Any package manager (`pnpm` recommended, or `npm`, `yarn`, `bun`)
- No existing SvelteKit project required

## Recommended: Create with the CLI

The fastest way to start a new omni-svelte project:

```bash
pnpx omni-svelte init my-app
cd my-app
pnpm dev
```

This scaffolds a SvelteKit project with TypeScript and Tailwind, installs `omni-svelte`, and configures `vite.config.ts` automatically.

## Add to an existing SvelteKit project

```bash
pnpx omni-svelte migrate sveltekit
```

## Manual installation

**1. Install the package**

```bash
pnpm add omni-svelte
```

**2. Configure `vite.config.ts`**

Pass your omni-svelte options directly to `omniSvelte(...)`, and SvelteKit options under `kit`:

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
				secret: process.env.BETTER_AUTH_SECRET,
				emailAndPassword: { enabled: true }
			}
		})
	]
});
```

> `omniSvelte()` includes `sveltekit()` internally — you don't need both.

## Environment variables

Create a `.env` file at your project root:

```env
# Optional — omit to use zero-config local SQLite (file:./.omni/local.db via @libsql/client)
# DATABASE_URL=postgres://user:password@localhost:5432/mydb
BETTER_AUTH_SECRET=your-long-random-secret
BETTER_AUTH_URL=http://localhost:5173
```

## Start the dev server

```bash
pnpm dev
```

On first start, omni-svelte generates your hooks, schema, auth config, and `src/omni-env.d.ts` ambient type declarations. Create a `.schema.ts` file and watch omni-svelte generate your types, validators, and models on save.

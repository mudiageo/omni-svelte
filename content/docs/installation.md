---
title: Installation
description: Create a new omni-svelte app or add it to an existing SvelteKit project using the CLI or manually.
---

# Installation

## Prerequisites

- Node.js >= 22
- Any package manager (`pnpm` recommended, or `npm`, `yarn`, `bun`)
- No existing SvelteKit project required

---

## Recommended: New project via CLI

```bash
pnpx omni-svelte init my-app
cd my-app
pnpm dev
```

This creates a SvelteKit project with TypeScript and Tailwind, installs `omni-svelte`, and configures `vite.config.ts` automatically.

---

## Add to an existing SvelteKit project

```bash
pnpx omni-svelte migrate sveltekit
```

---

## Manual installation

**1. Install the package**

```bash
pnpm add omni-svelte
```

**2. Configure `vite.config.ts`**

Pass omni-svelte options directly at the top level of `omniSvelte(...)`, and SvelteKit options under `kit`:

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

> `omniSvelte()` includes `sveltekit()` internally — no need to add it separately.

**3. Set environment variables (optional for local SQLite)**

```env
# Optional — omit to use zero-config local SQLite (file:./.omni/local.db via @libsql/client)
# DATABASE_URL=postgres://user:password@localhost:5432/mydb
BETTER_AUTH_SECRET=your-secret-here
BETTER_AUTH_URL=http://localhost:5173
```

**4. Start the dev server**

```bash
pnpm dev
```

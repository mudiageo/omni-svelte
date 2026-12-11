# Contributing to omni-svelte

Thank you for your interest in contributing! This document covers how to get set up, the development workflow, and guidelines for submitting changes.

## Prerequisites

- Node.js ≥ 22
- pnpm ≥ 9
- A PostgreSQL instance (for playground testing)

## Setup

```bash
git clone https://github.com/mudiageo/omni-svelte
cd omni-svelte
pnpm install
cp apps/playground/.env.example apps/playground/.env
# Fill in DATABASE_URL and BETTER_AUTH_SECRET in apps/playground/.env
```

## Repo structure

See [AGENTS.md](./AGENTS.md) for a detailed map of every package, its responsibilities, and how they fit together.

| Location           | Package                | Purpose                             |
| ------------------ | ---------------------- | ----------------------------------- |
| `packages/core`    | `omni-svelte`          | Core library — the main npm package |
| `packages/shared`  | `@omni-svelte/shared`  | Shared types and utilities          |
| `packages/plugins` | `@omni-svelte/plugins` | Standalone plugin package           |
| `apps/playground`  | `playground`           | Dev sandbox for manual testing      |
| `apps/docs`        | `docs`                 | Documentation site                  |
| `content/docs/`    | —                      | Markdown source for the docs site   |

## Development

```bash
# Start the dev sandbox (hot-reloads playground + core changes)
pnpm dev

# Start the docs site
pnpm dev:docs

# Run all tests
pnpm test

# Lint
pnpm lint

# Format
pnpm format
```

## Testing your integration

### 1. Unit tests

Run the core package unit test suite (no database required):

```bash
cd packages/core
pnpm vitest run --reporter=verbose
```

Tests live in `packages/core/src/tests/unit/`. The suite covers the schema parser, code generators (`DrizzleGenerator`, `ZodGenerator`, `ModelGenerator`), the `field.*` builder API, and the Vite virtual-module plugin.

### 2. Type-checking

Verify the entire monorepo compiles cleanly:

```bash
# Core package
cd packages/core && pnpm tsc --noEmit

# Playground app
cd apps/playground && pnpm tsc --noEmit
```

### 3. Playground smoke test

The playground is the manual integration sandbox — it uses the real Vite plugin, schema generation, and (optionally) a live database.

```bash
# Copy env file and add your DATABASE_URL
cp apps/playground/.env.example apps/playground/.env

# Start the dev server
pnpm dev
# → http://localhost:5173
```

On first start, omni-svelte:

- Discovers `*.schema.ts` files
- Generates `src/lib/db/server/schema.ts`, `src/lib/db/validation/`, `src/lib/db/models/`
- Writes `src/omni-env.d.ts` (ambient type declarations)
- Runs pending database migrations (if a `DATABASE_URL` is set)

If you only want to test schema code-generation without a database, skip the `DATABASE_URL` — the generator still runs, migrations are simply skipped.

## Making changes

### Code changes

1. Create a feature branch: `git checkout -b feat/my-feature`
2. Make your changes in the appropriate package under `packages/` or `apps/`.
3. Add tests if applicable.
4. Run `pnpm lint && pnpm test` to verify.

### Adding a doc page

1. Create `content/docs/<slug>.md` with the following frontmatter:
   ```md
   ---
   title: My Page
   description: Short description.
   ---
   ```
2. Add the slug to `apps/docs/src/lib/nav.ts` under the correct section.

### Adding a plugin stub

1. Create `packages/core/src/plugins/<name>/index.ts` following the pattern in `logging/index.ts`.
2. Export the plugin from `packages/core/src/plugins/index.ts`.
3. Add an export entry in `packages/core/package.json` under `exports`.

## Submitting changes

### Pull Requests

- Target the `main` branch.
- Keep PRs focused — one feature or fix per PR.
- Write a clear description of **what** and **why**, not just **how**.
- Add a changeset (see below).

### Changeset (required for publishable package changes)

If your change affects `packages/core`, `packages/shared`, or `packages/plugins`:

```bash
pnpm changeset
```

Follow the interactive prompts to select the affected packages and write a changelog entry. The CI workflow will remind you if this is missing.

## Release process

Releases are fully automated via [Changesets](https://github.com/changesets/changesets) and GitHub Actions:

1. Changesets from merged PRs accumulate on `main` (or on a temporary prerelease branch like `next` during a prerelease cycle).
2. The release workflow opens a **"Version Packages"** PR.
3. When that PR is merged, all changed packages are published to npm.

Maintainers handle releases — contributors only need to add a changeset to their PR.

### Branch strategy

- **`main`**: stable branch and source of truth. Patch/minor stable releases are cut from `main` (`@latest`).
- **`next`**: temporary prerelease branch used only while actively preparing a prerelease line (for example `0.4.0-next.x`, published to `@next`). Merge back to `main` and delete it when the stable release is cut.
- **`version-<major>`** (e.g. `version-1`): long-lived maintenance branch only for a previous major line once a new major is in development.

### Maintainer prerelease workflow (`next` branch)

Use this when developing a future minor/major release in prerelease mode while keeping `main` available for stable patches.

#### Phase 1: Start a prerelease cycle

1. **Create the prerelease branch from `main`**

   ```bash
   git checkout main
   git pull origin main
   git checkout -b next
   ```

2. **Temporarily point Changesets at `next`**

   In `.changeset/config.json`, set `baseBranch` to `next` so `pnpm changeset` and the Version Packages PR target the prerelease branch:

   ```diff
   - "baseBranch": "main"
   + "baseBranch": "next"
   ```

3. **Update GitHub Actions to run on `next`**

   In `.github/workflows/release.yml`, add `next`:

   ```diff
     on:
       push:
         branches:
           - main
   +       - next
   ```

4. **Enter prerelease mode**

   ```bash
   pnpm changeset pre enter next
   ```

5. **Commit and push**

   ```bash
   git add .changeset/config.json .changeset/pre.json .github/workflows/release.yml
   git commit -m "chore: start next prerelease cycle"
   git push -u origin next
   ```

#### Phase 2: Concurrent development

**Stable patches / 0.3.x fixes**

- Target `main`.
- Normal flow: feature/fix branch -> PR to `main` -> merge Version Packages PR to publish `@latest`.

**Next prerelease features**

- Target `next`.
- Normal flow: feature/fix branch -> PR to `next` -> merge Version Packages PR to publish `-next.x` to `@next`.

> **Keep `next` in sync**
> When a fix lands on `main`, merge `main` into `next` so the prerelease line doesn't regress:
>
> ```bash
> git checkout next
> git pull origin next
> git merge origin/main
> git push origin next
> ```
>
> Do **not** merge `next` into `main` until you're ready for the stable release.

#### Phase 3: Release stable and retire `next`

1. **Exit prerelease mode on `next`**

   ```bash
   pnpm changeset pre exit
   ```

2. **Restore config to target `main`**

   In `.changeset/config.json`:

   ```diff
   - "baseBranch": "next"
   + "baseBranch": "main"
   ```

   Remove `next` from `.github/workflows/release.yml` unless you intentionally keep it for the next cycle.

3. **Commit and open a PR to `main`**

   ```bash
   git add .changeset .changeset/config.json .github/workflows/release.yml
   git commit -m "chore: exit prerelease mode"
   git push origin next
   ```

   Open a PR from `next` -> `main`.

4. **Publish stable**

   After merging to `main`, the Changesets action will open a stable Version Packages PR (no `-next.x` suffix). Merge it to publish to `@latest`.

5. **Delete `next`**

   Delete the temporary `next` branch after the stable release is merged/published. Recreate it only for the next prerelease cycle.

#### Major-version maintenance branches

If you need to maintain an older major while developing the next major (for example, maintaining `1.x` while preparing `2.0`), create a long-lived `version-1` branch for that major line. Use the same temporary `next`-branch prerelease flow for upcoming releases; do not create `version-0.x`/`version-1.2` branches for routine minor/patch cycles.

#### Common pitfalls

- **Forgetting `baseBranch`:** if `baseBranch` is wrong, `pnpm changeset` / Version Packages will diff against the wrong branch and can produce confusing release PRs.
- **Forgetting to sync `main` into `next`:** prerelease builds will miss stable hotfixes.

## Code style

- TypeScript everywhere (strict mode).
- Prettier + ESLint — run `pnpm format` before committing.
- No `any` unless unavoidable — prefer `unknown` with type guards.
- Prefer `async/await` over raw Promises.

## Questions?

Open a [GitHub Discussion](https://github.com/mudiageo/omni-svelte/discussions) or file an issue.

---

Built with ❤️ by the OmniSvelte team.

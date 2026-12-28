---
'omni-svelte': patch
---

fix: bundle active dialect database drivers into SSR output so serverless deployments (e.g. Vercel) work under pnpm-strict without relying on process.cwd()

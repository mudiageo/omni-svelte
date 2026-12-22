---
'omni-svelte': patch
---

fix: emit `emailAndPassword.sendResetPassword` and `emailVerification.sendVerificationEmail` in generated Better Auth config with destructured `{ user, url }` and fire-and-forget (`void`) email sending to avoid timing attacks

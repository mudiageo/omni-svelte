---
'omni-svelte': patch
---

fix(auth): emit `emailAndPassword.sendResetPassword` (and destructure `{ user, url }`) in generated Better Auth config so reset-password emails work

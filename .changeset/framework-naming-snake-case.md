---
'omni-svelte': minor
---

breaking: default SQL table and column identifiers to `snake_case` singular with a framework-wide `naming` config, and normalize auth registry keys to canonical camelCase singular (fixes `auth.twoFactor` naming drift)

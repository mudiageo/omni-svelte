---
title: Events
description: Typed events and listeners, with optional queued delivery via the queue system.
section: Business Logic
order: 1
---

# Events

OmniSvelte events provide a small typed pub/sub API for decoupling app logic.

- **Zero config** — in-memory event bus by default.
- **Typed** — `defineEvent<T>()` carries payload type.
- **Functional** — no class-based listeners.
- **Composable with Queue** — queued listeners run through `omni-svelte/queue`.

## Quick start

```ts
import { defineEvent, on, emit } from 'omni-svelte/events';

export const userRegistered = defineEvent<{ userId: string; email: string }>('user.registered');

on(userRegistered, async ({ userId }) => {
  console.log('registered', userId);
});

await emit(userRegistered, { userId: 'u1', email: 'a@example.com' });
```

## Next

- [Listeners](./listeners)
- [Queued listeners](./queued-listeners)

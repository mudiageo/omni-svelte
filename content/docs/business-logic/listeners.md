---
title: Listeners
description: Register typed event listeners and keep handlers isolated.
section: Business Logic
order: 2
---

# Listeners

Define listeners as plain objects.

```ts
import { defineEvent, defineListener, registerListeners } from 'omni-svelte/events';

const userRegistered = defineEvent<{ email: string }>('user.registered');

const sendWelcome = defineListener({
	name: 'send-welcome',
	event: userRegistered,
	async handle({ data, event }) {
		console.log(event, data.email);
	}
});

const unregister = registerListeners([sendWelcome]);
```

`registerListeners()` returns an unregister function.

## One-off listeners

```ts
import { on, once } from 'omni-svelte/events';

const sub = on('invoice.paid', (payload) => {
	/* ... */
});
sub.unsubscribe();

once('app.started', () => {
	/* runs once */
});
```

## Emit options

`emit()` accepts an optional options object for context and transactional flows:

```ts
await emit(
	userRegistered,
	{ email: 'a@b.com' },
	{
		meta: { tenantId: 't1', requestId: 'req_1' }
	}
);

// Run after your transaction commits
await emit(
	userRegistered,
	{ email: 'a@b.com' },
	{
		afterCommit: (run) => tx.onCommit(run)
	}
);
```

`meta` is passed to listeners as `ctx.meta`.

## Behavior

- Listeners run in registration order.
- Async listeners are awaited by `emit()`.
- A failing listener is logged and does not prevent other listeners from running (best-effort).
- `afterCommit` is app-controlled: Omni calls it with the emit callback; your app decides when to run it.

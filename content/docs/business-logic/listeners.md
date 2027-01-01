---
title: Listeners
description: Define typed event listeners, emit events, and handle failures predictably.
section: Business Logic
order: 2
---

# Listeners

`defineEvent()` and `defineListener()` give you a small typed event bus. Events are in-memory by default and require no configuration.

## Quick start

    import { defineEvent, defineListener, registerListeners, emit } from 'omni-svelte/events';

    const userRegistered = defineEvent<{ email: string }>('user.registered');

    const sendWelcome = defineListener({
      name: 'send-welcome',
      event: userRegistered,
      async handle({ data, event, meta }) {
        console.log(event, data.email, meta?.tenantId);
      }
    });

    const unregister = registerListeners([sendWelcome]);

    await emit(userRegistered, { email: 'a@b.com' }, { meta: { tenantId: 't1' } });

`registerListeners()` returns an unregister function.

## One-off listeners

    import { on, once } from 'omni-svelte/events';

    const sub = on('invoice.paid', (payload) => {
      // ...
    });
    sub.unsubscribe();

    once('app.started', () => {
      // runs once
    });

## Emit options

`emit()` accepts an optional options object for context and transactional flows:

    await emit(userRegistered, { email: 'a@b.com' }, {
      meta: { tenantId: 't1', requestId: 'req_1' }
    });

    // Run after your transaction commits
    await emit(userRegistered, { email: 'a@b.com' }, {
      afterCommit: (run) => tx.onCommit(run)
    });

| Option             | Description                                                                          |
| ------------------ | ------------------------------------------------------------------------------------ |
| `meta`             | Context passed to listeners as `ctx.meta`.                                           |
| `afterCommit`      | App-controlled hook. Omni calls `afterCommit(run)`; your app decides when to run it. |
| `mode`             | `'best-effort'` (default) or `'fail-fast'`.                                          |
| `id` / `dedupeKey` | Forwarded to queued listeners when they dispatch queue jobs.                         |
| `db` / `tx`        | Forwarded to queued listeners for DB-backed queue enqueue.                           |

## Behavior

- Listeners run in registration order.
- Async listeners are awaited by `emit()`.
- A failing listener is logged and does not prevent other listeners from running (best-effort default).
- `mode: 'fail-fast'` throws after logging the failing listener.
- Once listeners are removed before awaiting, so concurrent/re-entrant emits do not double-call them.
- Handlers removed during an in-flight emit are skipped.

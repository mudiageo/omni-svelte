---
title: Queued listeners
description: Run event listeners in the background through the queue.
section: Business Logic
order: 3
---

# Queued listeners

Queued listeners use the same Queue system as jobs. When an event is emitted, the listener is enqueued instead of running inline. Retries, backoff, timeout, and delays work the same way as jobs.

## Quick start

    import { defineEvent, defineListener, registerListeners } from 'omni-svelte/events';

    const orderPlaced = defineEvent<{ orderId: string }>('order.placed');

    const notifyWarehouse = defineListener({
      name: 'notify-warehouse',
      event: orderPlaced,
      queue: 'default',
      delay: '30s',
      attempts: 3,
      async handle({ data, event, meta }) {
        await notify(data.orderId);
      }
    });

    registerListeners([notifyWarehouse]);

When `orderPlaced` is emitted, the listener is enqueued instead of running inline.

## Context and idempotency

Emit options are forwarded to queued listeners:

    await emit(orderPlaced, { orderId: 'o1' }, {
      meta: { tenantId: 't1' },
      id: 'order-placed:o1:notify-warehouse',
      dedupeKey: 'order-placed:o1:notify-warehouse',
      tx
    });

Behavior:

- `meta` is available as `ctx.meta` in the listener handler.
- `id` / `dedupeKey` / `db` / `tx` are passed through to queue dispatch for queued listeners.
- Use `afterCommit` when the event should enqueue only after a DB transaction commits.

## Notes

- Requires no extra queue setup in development (memory queue is default).
- For real background workers, configure a durable queue driver (`database` or `redis`).
- Use normal (non-queued) listeners for fast in-process side effects.

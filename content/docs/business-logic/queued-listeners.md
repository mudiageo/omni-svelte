---
title: Queued listeners
description: Run event listeners in the background through the queue.
section: Business Logic
order: 3
---

# Queued listeners

Queued listeners use the same Queue system as jobs. This means retries, backoff, timeout, and delays work the same way.

```ts
import { defineEvent, defineListener, registerListeners } from 'omni-svelte/events';

const orderPlaced = defineEvent<{ orderId: string }>('order.placed');

const notifyWarehouse = defineListener({
	name: 'notify-warehouse',
	event: orderPlaced,
	queue: 'default',
	delay: '30s',
	attempts: 3,
	async handle({ data }) {
		await notify(data.orderId);
	}
});

registerListeners([notifyWarehouse]);
```

When `orderPlaced` is emitted, the listener is enqueued instead of running inline.

## Notes

- Requires no extra queue setup in development (memory queue is default).
- For real background workers, configure a durable queue driver (`database` or `redis`).
- Use normal (non-queued) listeners for fast in-process side effects.

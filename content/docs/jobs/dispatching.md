---
title: Dispatching jobs
description: Dispatch jobs now or later, with retries, delays, dedupe, and priority.
section: Jobs
order: 3
---

# Dispatching jobs

`defineJob()` returns a handle with `dispatch()` and `dispatchMany()`.

```ts
await resizeImage.dispatch({ fileId: 'img_1', width: 800 });
```

## Dispatch options

Per-dispatch options override job defaults:

```ts
await resizeImage.dispatch(
	{ fileId: 'img_1', width: 800 },
	{
		queue: 'critical',
		delay: '5m',
		priority: 10,
		attempts: 5,
		backoff: { type: 'exponential', delay: '2s' },
		timeout: '1m',
		uniqueFor: '1h'
	}
);
```

| Option      | Description                                                                                             |
| ----------- | ------------------------------------------------------------------------------------------------------- |
| `queue`     | Override target queue.                                                                                  |
| `delay`     | Delay before running (`ms` number or `'5s'`, `'2m'`, `'1h'`, `'1d'`).                                   |
| `priority`  | Higher runs first (default `0`).                                                                        |
| `attempts`  | Max attempts for this dispatch.                                                                         |
| `backoff`   | Retry delay/backoff strategy.                                                                           |
| `timeout`   | Per-attempt timeout.                                                                                    |
| `uniqueFor` | Skip enqueue if an identical job (same name + payload) is already pending/processing within the window. |
| `id`        | Deterministic job id. If a job with this id already exists, the existing record is returned.            |
| `dedupeKey` | Explicit deduplication key. Alias: `uniqueKey`. Use when payload identity is not the right dedupe key.  |
| `meta`      | Arbitrary metadata/context carried with the job (for example `tenantId`, `requestId`, `actorId`).       |
| `db` / `tx` | Database adapter/transaction handle to use for this enqueue (database driver).                          |

### Idempotency and context

Use `id` or `dedupeKey` when the caller may retry (webhooks, cron scans, after-commit hooks):

```ts
await sendWelcome.dispatch(
	{ userId: user.id },
	{
		id: `welcome:${user.id}`,
		dedupeKey: `welcome:${user.id}`,
		meta: { tenantId: user.tenantId, requestId }
	}
);
```

When using the database driver, pass a transaction/adapter so the job write participates in your app transaction:

```ts
await db.transaction(async (tx) => {
	await tx.insert(orders).values(order);
	await sendReceipt.dispatch({ orderId: order.id }, { tx, dedupeKey: `receipt:${order.id}` });
});
```

`meta` is persisted on the job record and available to handlers as `ctx.meta`.

## Bulk dispatch

```ts
await resizeImage.dispatchMany([
	{ fileId: 'a', width: 400 },
	{ fileId: 'b', width: 400 }
]);
```

## Low-level dispatch

For dynamic job names, use `dispatch(name, data, options)`:

```ts
import { dispatch } from 'omni-svelte/queue';

await dispatch('resize-image', { fileId: 'img_1', width: 800 });
```

Prefer typed handles (`defineJob`) when possible.

## Status

```ts
import { getQueueStatus } from 'omni-svelte/queue';

const status = getQueueStatus();
// { pending, processing, completed, failed }
```

For tests, you can await in-memory processing:

```ts
import { drainQueue } from 'omni-svelte/queue';
await drainQueue();
```

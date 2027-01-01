---
title: Dispatching jobs
description: Dispatch jobs now or later, with retries, delays, dedupe, metadata, and transaction-safe enqueue.
section: Jobs
order: 3
---

# Dispatching jobs

`defineJob()` returns a handle with `dispatch()` and `dispatchMany()`. Dispatch is async: it validates the payload (when a schema is provided), enqueues the job, and returns a `JobRecord`.

## Quick start

    await resizeImage.dispatch({ fileId: 'img_1', width: 800 });

## Dispatch options

Per-dispatch options override job defaults:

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

| Option      | Description                                                                                             |
| ----------- | ------------------------------------------------------------------------------------------------------- |
| `queue`     | Override target queue.                                                                                  |
| `delay`     | Delay before running (ms number or `'5s'`, `'2m'`, `'1h'`, `'1d'`).                                     |
| `priority`  | Higher runs first (default `0`).                                                                        |
| `attempts`  | Max attempts for this dispatch.                                                                         |
| `backoff`   | Retry delay/backoff strategy.                                                                           |
| `timeout`   | Per-attempt timeout.                                                                                    |
| `uniqueFor` | Skip enqueue if an identical job (same name + payload) is already pending/processing within the window. |
| `id`        | Deterministic job id. If a job with this id already exists, the existing record is returned.            |
| `dedupeKey` | Explicit deduplication key. Alias: `uniqueKey`. Use when payload identity is not the right dedupe key.  |
| `meta`      | Arbitrary metadata/context carried with the job (for example `tenantId`, `requestId`, `actorId`).       |
| `db` / `tx` | Database adapter/transaction handle to use for this enqueue (database driver).                          |

## Idempotency and dedupe

Use `id` or `dedupeKey` when the caller may retry (webhooks, cron scans, after-commit hooks):

    await sendWelcome.dispatch(
      { userId: user.id },
      {
        id: `welcome:${user.id}`,
        dedupeKey: `welcome:${user.id}`,
        meta: { tenantId: user.tenantId, requestId }
      }
    );

Behavior:

- `id` is checked first; if found, the existing record is returned.
- Then `dedupeKey`/`uniqueKey` is checked (or a payload-derived key when `uniqueFor` is set).
- Dedupe is global by key by default. Include tenant/app scope in the key when you need tenant-scoped dedupe.

## Transaction-safe enqueue

When using the database driver, pass a transaction/adapter so the job write participates in your app transaction:

    await db.transaction(async (tx) => {
      await tx.insert(orders).values(order);
      await sendReceipt.dispatch({ orderId: order.id }, { tx, dedupeKey: `receipt:${order.id}` });
    });

`tx`/`db` is meaningful for the database driver. Redis/memory drivers do not use SQL transaction adapters.

## Bulk dispatch

    await resizeImage.dispatchMany([
      { fileId: 'a', width: 400 },
      { fileId: 'b', width: 400 }
    ]);

## Low-level dispatch

For dynamic job names, use `dispatch(name, data, options)`:

    import { dispatch } from 'omni-svelte/queue';

    await dispatch('resize-image', { fileId: 'img_1', width: 800 });

Prefer typed handles (`defineJob`) when possible.

## Inspecting and retrying jobs

    import { getJob, listJobs, listFailedJobs, retryJob } from 'omni-svelte/queue';

    const job = await getJob(id);
    const failed = await listFailedJobs({ queue: 'default', limit: 50 });
    await retryJob(id);

`retryJob(id)` resets a failed job to pending and wakes the worker.

## Status

    import { getQueueStatus } from 'omni-svelte/queue';

    const status = getQueueStatus();
    // { pending, processing, completed, failed }

For tests, you can await in-memory processing:

    import { drainQueue } from 'omni-svelte/queue';
    await drainQueue();

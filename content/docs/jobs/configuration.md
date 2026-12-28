---
title: Configuration & drivers
description: Configure the queue driver and defaults. Memory works with zero config.
section: Jobs
order: 4
---

# Configuration & drivers

Queue works with zero config. The default is the in-memory driver.

## Default (zero config)

```ts
import { defineJob } from 'omni-svelte/queue';

export const job = defineJob({
	name: 'example',
	handle: async ({ data }) => data
});
```

## Configure queue

```ts
import { configureQueue } from 'omni-svelte/queue';

configureQueue({
	default: 'default',
	driver: 'memory',
	concurrency: 1
});
```

`configureQueue()` is optional. Call it at app startup if you need to change defaults.

## Drivers

| Driver           | Status    | Notes                                        |
| ---------------- | --------- | -------------------------------------------- |
| `memory`         | Available | In-process, zero config. Best for dev/tests. |
| `database`       | Planned   | Durable jobs in your app database.           |
| `redis` / BullMQ | Planned   | Production worker/throughput.                |

## Durations

Duration values accept milliseconds (`5000`) or strings:

- `ms` (milliseconds)
- `s` (seconds)
- `m` (minutes)
- `h` (hours)
- `d` (days)

Examples: `'500ms'`, `'10s'`, `'5m'`, `'1h'`, `'1d'`.

## Coming next

- Worker process (`startWorker`) and graceful shutdown
- Redis/BullMQ and database drivers
- Job chains/batches
- Cron/scheduled jobs
- Dev inspector/test fake helpers

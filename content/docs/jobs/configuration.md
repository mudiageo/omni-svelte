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

| Driver           | Status    | Notes                                                     |
| ---------------- | --------- | --------------------------------------------------------- |
| `memory`         | Available | In-process, zero config. Best for dev/tests.              |
| `database`       | Available | SQL-backed jobs via an `execute(sql)` adapter; see below. |
| `redis` / BullMQ | Planned   | Production worker/throughput.                             |

### Database driver

Pass any database adapter exposing `execute(sql)` (for example, a Drizzle `db.execute` wrapper or `node:sqlite`). The driver creates an `omni_queue_jobs` table automatically and uses atomic `UPDATE ... RETURNING *` claiming where supported.

```ts
import { configureQueue } from 'omni-svelte/queue';
import { DatabaseSync } from 'node:sqlite';

const sqlite = new DatabaseSync('./jobs.sqlite');

configureQueue({
	driver: 'database',
	database: {
		execute: (sql) => sqlite.prepare(sql).all()
	},
	pollIntervalMs: 1000
});
```

Run a worker with `startWorker()` (from `omni-svelte/queue/worker`) to poll due jobs and persist attempts, retries, completion, and failures. `recoverStuck()` on `DatabaseQueueDriver` resets jobs left in `processing` past a stale threshold.

## Durations

Duration values accept milliseconds (`5000`) or strings:

- `ms` (milliseconds)
- `s` (seconds)
- `m` (minutes)
- `h` (hours)
- `d` (days)

Examples: `'500ms'`, `'10s'`, `'5m'`, `'1h'`, `'1d'`.

## Coming next

- Redis/BullMQ driver and multi-worker heartbeats
- Full cron persistence, chain result passing, and batch callbacks
- Dev inspector/test fake helpers

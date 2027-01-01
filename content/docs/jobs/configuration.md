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

| Driver           | Status               | Notes                                                                  |
| ---------------- | -------------------- | ---------------------------------------------------------------------- |
| `memory`         | Available            | In-process, zero config. Best for dev/tests.                           |
| `database`       | Available            | SQL-backed jobs via an `execute(sql)` adapter; see below.              |
| `redis` / BullMQ | Available (optional) | Production worker/throughput via optional `bullmq` + Redis connection. |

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

Run a worker with `startWorker()` (from `omni-svelte/queue/worker`) to poll due jobs and persist attempts, retries, completion, and failures. The returned handle supports graceful shutdown and waits for in-flight jobs:

```ts
import { startWorker } from 'omni-svelte/queue/worker';

const worker = startWorker({ concurrency: 4, intervalMs: 500, staleMs: 10 * 60_000 });
process.on('SIGTERM', () => worker.stop());
```

A periodic heartbeat calls `recoverStuckJobs()` (also exported from `omni-svelte/queue`) to reset jobs left in `processing` past `staleMs` back to `pending`.

When using the database driver, cron ticks also persist their run slots in `omni_cron_runs` so multiple worker processes do not enqueue the same occurrence twice.

### Schema / migrations

Queue tables are auto-created at runtime. For migration-managed environments, export the SQL:

```ts
import { getQueueSchemaSQL } from 'omni-svelte/queue';

for (const stmt of getQueueSchemaSQL({ dialect: 'postgres', table: 'omni_queue_jobs' })) {
	await db.execute(stmt);
}
```

This returns the jobs table/index and the `omni_cron_runs` slot table.

## Durations

Duration values accept milliseconds (`5000`) or strings:

- `ms` (milliseconds)
- `s` (seconds)
- `m` (minutes)
- `h` (hours)
- `d` (days)

Examples: `'500ms'`, `'10s'`, `'5m'`, `'1h'`, `'1d'`.

## Coming next

- More Redis/BullMQ operational ergonomics (heartbeats/observability)
- Additional cron expression formats and per-job timezone overrides in UI
- Dev inspector/test fake helpers

### Redis / BullMQ driver

Install the optional `bullmq` (and `ioredis`) packages, then configure the connection:

```ts
import { configureQueue } from 'omni-svelte/queue';

configureQueue({
	driver: 'redis',
	default: 'default',
	redis: { connection: { host: 'localhost', port: 6379 }, prefix: 'omni' }
});
```

`startWorker()` starts BullMQ workers for the configured queues and `stop()` closes them
gracefully. Dependencies are loaded lazily, so zero-config apps never need Redis.

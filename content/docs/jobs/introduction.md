---
title: Jobs & Queue
description: Background jobs with a zero-config memory driver, typed payloads, retries, delays, timeouts, and durable drivers.
section: Jobs
order: 1
---

# Jobs & Queue

`defineJob()` gives you a typed, reusable background job API. Define a job once, dispatch it anywhere, and run it inline in development or through a durable worker in production.

- **Zero config by default** — the in-memory driver works out of the box in development and tests.
- **Typed payloads** — provide a schema (Zod/Standard Schema-like `parse`) and `data` is inferred.
- **Simple API** — define a job once, dispatch it anywhere.
- **Capable when needed** — retries, backoff, delays, timeouts, priority, dedupe, metadata, and transaction-safe enqueue.

## Quick start

Define a job:

    // src/lib/jobs/send-welcome-email.ts
    import { defineJob } from 'omni-svelte/queue';
    import { z } from 'zod';

    export const sendWelcomeEmail = defineJob({
      name: 'send-welcome-email',
      queue: 'emails',
      schema: z.object({
        userId: z.string(),
        email: z.email(),
        name: z.string()
      }),
      async handle({ data }) {
        // send the email
        console.log('Welcome', data.email);
      }
    });

Dispatch it:

    import { sendWelcomeEmail } from '$lib/jobs/send-welcome-email';

    await sendWelcomeEmail.dispatch({
      userId: user.id,
      email: user.email,
      name: user.name
    });

No queue config is required. By default jobs run with the in-memory driver.

## Configuring a driver

For real background workers, configure a durable driver at app startup:

    import { configureQueue } from 'omni-svelte/queue';

    configureQueue({
      driver: 'database', // 'memory' | 'database' | 'redis'
      default: 'default',
      concurrency: 5,
      pollIntervalMs: 1000,
      database: db // adapter: { execute(sql): Promise<any> }
    });

Defaults:

- `driver`: `'memory'`
- `default`: `'default'`
- `concurrency`: `1`

## Drivers

- **Memory driver (default):** runs jobs in-process. Great for local dev and tests.
- **Database driver:** persists jobs in SQL tables (`omni_queue_jobs`, `omni_cron_runs`) and claims work atomically for safe multi-worker processing.
- **Redis/BullMQ driver (optional):** uses BullMQ when `driver: 'redis'` is configured (lazy-loaded; no Redis dep required unless used).

## Next

- [Defining jobs](./defining-jobs)
- [Dispatching jobs](./dispatching)
- [Configuration & drivers](./configuration)

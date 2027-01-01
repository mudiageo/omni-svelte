# Platform APIs adoption brief (queue / events / mail / notifications)

Source brief for final docs. Covers the cross-cutting adoption features for real-app/MC integration: deterministic ids/dedupe, metadata/context, transaction passthrough, and configuration.

## Shared concepts

- `id`: deterministic job/notification id. Use when the caller may retry and you want the same logical record.
- `dedupeKey`: explicit deduplication key (alias of queue `uniqueKey`). Use when payload identity is not the right key.
- `meta`: arbitrary metadata/context carried with the record/job (for example `tenantId`, `orgId`, `requestId`, `actorId`, `source`). Not interpreted by core.
- `scope` (notifications): tenant/org isolation scope (`{ tenantId?, orgId? }`) used for storage filtering/reads.
- `db` / `tx`: database adapter/transaction handle with `execute(sql)` used for the write/enqueue when supported (database-backed flows). Pass your transaction handle so the enqueue/save participates in the same app transaction.
- `afterCommit(run)` (events): app-controlled commit hook. Omni calls it with the emit callback; your app runs it after commit.

---

## Queue (`omni-svelte/queue`)

### Configure

    import { configureQueue, getQueueSchemaSQL } from 'omni-svelte/queue';

    configureQueue({
      driver: 'database',        // 'memory' | 'database' | 'redis'
      default: 'default',
      concurrency: 5,
      pollIntervalMs: 1000,      // database worker poll interval
      database: db,              // adapter: { execute(sql): Promise<any> }
      // redis: { connection, prefix, queueName, bullmq }, // for redis driver
      hooks: {
        onEnqueue: async (job) => {},
        onComplete: async (job) => {},
        onFail: async (job, error) => {},
      }
    });

    // Create tables (SQL helper; also safe to run at startup)
    for (const sql of getQueueSchemaSQL({ dialect: 'postgres' })) {
      await db.execute(sql);
    }

Defaults: memory driver, `default` queue, concurrency 1. No config required for local/dev.

### Define job

    import { defineJob } from 'omni-svelte/queue';
    import { z } from 'zod';

    export const sendReceipt = defineJob({
      name: 'send-receipt',
      queue: 'mail',
      schema: z.object({ orderId: z.string() }),
      attempts: 3,
      backoff: { type: 'exponential', delay: '2s' },
      timeout: '30s',
      uniqueFor: '1h',

      async handle({ data, attempt, job, signal, meta }) {
        // meta is optional context passed at dispatch time
        // signal aborts on timeout
        return { ok: true };
      },

      completed: async ({ data, result, job }) => {},
      failed: async ({ data, error, attempts, job }) => {},
    });

### Dispatch / options

    await sendReceipt.dispatch(
      { orderId },
      {
        id: `receipt:${orderId}`,            // deterministic id; existing record returned if already known
        dedupeKey: `receipt:${orderId}`,     // explicit dedupe key (alias: uniqueKey)
        uniqueFor: '1h',                     // payload/window dedupe (used when dedupeKey not provided)
        delay: '5m',
        attempts: 5,
        backoff: { type: 'exponential', delay: '2s' },
        timeout: '30s',
        queue: 'default',
        priority: 10,
        meta: { tenantId, requestId, actorId },
        tx,                                  // or db; transaction/adapter for DB enqueue write
      }
    );

    await sendReceipt.dispatchMany([{ orderId: 'a' }, { orderId: 'b' }]);
    await dispatch('send-receipt', { orderId }, { dedupeKey: 'receipt:x' }); // low-level

Behavior:

- Idempotency: `id` is checked first (returns existing). Then `dedupeKey`/`uniqueKey` (or payload-derived key when `uniqueFor` is set). DB driver returns existing active/recent matching record.
- Transaction: pass `tx`/`db` on database driver so enqueue uses that adapter (same transaction as app writes).
- Meta: persisted on job record (`job.meta`) and passed to handler (`ctx.meta`).
- Validation: schema validates before enqueue.

### Inspect / retry (dead-letter)

    import { getJob, listJobs, listFailedJobs, retryJob } from 'omni-svelte/queue';

    const job = await getJob(id);
    const failed = await listFailedJobs({ queue: 'default', limit: 50, offset: 0 });
    const all = await listJobs({ status: 'failed', queue: 'default' });
    await retryJob(id); // resets failed job to pending and wakes worker

### Workers

    import { startWorker, stopWorker, drainQueue } from 'omni-svelte/queue';

    startWorker({ queues: ['default'], concurrency: 5 }); // DB/Redis polling or memory
    await drainQueue(); // tests / inline processing
    stopWorker();

---

## Events (`omni-svelte/events`)

### Configure / usage (zero-config)

No configuration required. Events are in-memory by default.

    import { defineEvent, defineListener, on, once, emit, registerListeners } from 'omni-svelte/events';

    const orderPlaced = defineEvent<{ orderId: string }>('order.placed');

    const sub = on(orderPlaced, (payload) => {});
    once(orderPlaced, (payload) => {});
    sub.unsubscribe();

### Emit options

    await emit(orderPlaced, { orderId: 'o1' }, {
      meta: { tenantId, requestId, actorId },
      id: 'evt:order:o1:notify-warehouse',      // queued listener dispatch id
      dedupeKey: 'evt:order:o1:notify-warehouse',
      tx,                                        // forwarded to queued listeners (db driver)
      db,
      mode: 'best-effort',                       // default; or 'fail-fast'
      afterCommit: (run) => tx.onCommit(run),    // generic app-controlled hook
    });

Behavior:

- Best-effort default: listener errors are logged and do not block other listeners.
- `fail-fast`: throws after logging the failing listener error.
- `afterCommit`: Omni does not know your transaction API. If provided, Omni calls `afterCommit(run)`; your app decides when to run `run()`.
- Context: listeners receive `{ data, event, meta }`.

### Queued listeners

    const notifyWarehouse = defineListener({
      name: 'notify-warehouse',
      event: orderPlaced,
      queue: 'default',
      delay: '30s',
      attempts: 3,
      backoff: { type: 'exponential', delay: '2s' },
      timeout: '30s',
      async handle({ data, event, meta }) {
        // meta comes from emit options
      }
    });

    registerListeners([notifyWarehouse]);

Behavior:

- Queued listeners are enqueued through the queue system (same retries/backoff/timeout/delay behavior).
- Emit options forwarded to queued listener dispatch: `meta`, `id`, `dedupeKey`, `db`, `tx`.
- Listener job names are scoped by event + listener name to avoid cross-event collisions.

---

## Mail (`omni-svelte/mail`)

### Configure

    import { configureMail } from 'omni-svelte/mail';

    configureMail({
      provider: 'console', // 'console' | 'log' | 'smtp' | 'resend' | 'sendgrid' | 'postmark' | 'ses'
      from: 'noreply@example.com',
      replyTo: 'support@example.com',
      // provider-specific:
      // apiKey, endpoint, smtp: { host, port, auth... }, ses: { region, credentials, ... }
      driver: async (message) => { /* custom transport override */ },
      renderTemplate: async (name, data) => ({ subject: '...', html: '...', text: '...' }),
    });

Defaults: console provider (safe for dev), `noreply@localhost`.

### Send / queue

    import { mail, defineMailable } from 'omni-svelte/mail';

    const welcomeEmail = defineMailable<{ name: string; email: string }>({
      name: 'welcome-email',
      build: ({ name, email }) => ({ to: email, subject: `Welcome ${name}`, html: `<h1>${name}</h1>` })
    });

    await mail().to('u@example.com').subject('Hi').html('<p>Hi</p>').send();
    await mail().send(welcomeEmail({ name: 'Mudia', email: 'm@example.com' }), { meta: { tenantId } });

    await mail().later(welcomeEmail({ name: 'Mudia', email: 'm@example.com' }), {
      delay: '1m',
      queue: 'mail',
      id: 'welcome:m@example.com',
      dedupeKey: 'welcome:m@example.com',
      meta: { tenantId, requestId },
      tx, // or db
    });

Behavior:

- `send()` deliv

- Queue: tx/db enqueue, deterministic id/dedupeKey, meta passed to handler/persisted, failed-job list/retry, hooks.
- Events: afterCommit, meta/context, queued listener pass-through, best-effort/fail-fast.
- Mail: later() queue options (tx/id/dedupe/meta), template render hook, send() accepts meta.
- Notifications: scope/meta/id/dedupeKey/tx options, scoped list/mark-read, store adapter hook, dedupe lookup. (DB unique constraint for dedupe is app/store responsibility when using custom table; default store does lookup + dedupe_key column.)
- Multi-tenancy runtime (automatic tenant DB resolution/worker context): intentionally deferred; APIs are tenant-ready via meta/scope.

# Platform docs writing brief (Queue / Events / Mail / Notifications)

Purpose: source brief for writing user docs in the same style/structure as content/docs/remote-functions/resource-api.md (clear opening, quick start, progressive sections, tables, behavior notes, examples, gotchas).

Do not remove docs/PLATFORM-ADOPTION-API-BRIEF.md (separate adoption-focused note).

## Style to emulate (resource-api.md)

- Frontmatter: title, description, section.
- Strong opening paragraph: what it is + why it matters.
- Quick Start first with a complete, copy-paste example.
- Then task-oriented sections with small examples.
- Tables for options/fields.
- Explicit behavior sections ("How X behaves", "Important notes").
- Practical examples (realistic payloads).
- End with related APIs / next steps where useful.

## Cross-cutting concepts (apply across APIs)

- Zero-config defaults: memory/console/in-memory defaults; no setup required for local dev.
- Functional/object-first API: no class-based public API.
- Typed definitions: defineJob / defineEvent / defineListener / defineMailable / defineNotification.
- Deterministic id (id): caller-supplied id for idempotent create/enqueue. If existing record/job is found, return existing (where supported).
- Dedupe key (dedupeKey): explicit dedupe key (queue also accepts uniqueKey alias). Use when payload is not the right dedupe identity.
- Metadata (meta): arbitrary context (tenantId/orgId/requestId/actorId/source etc.). Core does not interpret it; it is carried/persisted where supported.
- Scope (scope, notifications): tenant/org isolation scope { tenantId?, orgId?, ... } used for storage filtering/reads.
- Transaction/adapter passthrough (db / tx): adapter with execute(sql). For DB-backed writes/enqueues, passing tx/db makes the operation use that adapter (same transaction as app code).
- afterCommit(run) (events): generic hook. Omni calls afterCommit(run); app decides when to run run() after commit. Omni does not own transactions.

---

# Queue (omni-svelte/queue)

## What it is

Background jobs with typed definitions, retries/backoff, delays, dedupe, cron scheduling, and pluggable drivers. Default is in-memory (no config).

## Configure

    import { configureQueue, getQueueSchemaSQL } from 'omni-svelte/queue';

    configureQueue({
      driver: 'memory',      // 'memory' | 'database' | 'redis'
      default: 'default',    // default queue name
      concurrency: 1,        // worker concurrency
      pollIntervalMs: 1000,  // database polling interval
      database: db,          // adapter: { execute(sql): Promise<any> } (database driver)
      redis: {               // redis driver (BullMQ)
        connection: redisConnectionOrOptions,
        prefix: 'omni',
        queueName: 'default',
        bullmq: bullmqModule // optional preloaded module
      },
      hooks: {
        onEnqueue: async (job) => {},
        onComplete: async (job) => {},
        onFail: async (job, error) => {},
      }
    });

    // SQL schema helpers (database driver)
    const sqlStatements = getQueueSchemaSQL({ dialect: 'postgres' }); // also sqlite/mysql
    for (const sql of sqlStatements) await db.execute(sql);

Config notes:

- Defaults: { driver: 'memory', default: 'default', concurrency: 1 }.
- database is required when driver is database and no per-dispatch tx/db is used.
- Hooks are best-effort observability; hook errors should not break core job state transitions.

## Define a job

    import { defineJob } from 'omni-svelte/queue';
    import { z } from 'zod';

    export const resizeImage = defineJob({
      name: 'resize-image',
      queue: 'images',
      schema: z.object({ fileId: z.string(), width: z.number().int().positive() }),
      attempts: 3,
      backoff: { type: 'exponential', delay: '2s' }, // or number/'5s'
      timeout: '30s',
      uniqueFor: '1h',
      async handle({ data, attempt, job, signal, meta }) {
        // data typed from schema; signal aborts on timeout; meta from dispatch options
        return { ok: true };
      },
      async completed({ data, result, job }) {},
      async failed({ data, error, attempts, job }) {}
    });

Job definition options:

- name (required)
- schema (optional StandardSchema-like/Zod parse)
- queue, attempts (default 3), backoff, timeout, uniqueFor
- handle(ctx) required
- completed, failed optional hooks

Handler context: data, attempt (1-based), job, signal (AbortSignal), meta.

## Dispatch

    const record = await resizeImage.dispatch({ fileId: 'img_1', width: 800 }, options);
    await resizeImage.dispatchMany([{ fileId: 'a', width: 400 }]);
    await dispatch('resize-image', { fileId: 'img_1', width: 800 }, options); // low-level

Dispatch options (JobDispatchOptions):

- id?: string - deterministic id; existing record returned if found.
- dedupeKey?: string - explicit dedupe key. Alias: uniqueKey.
- uniqueFor?: Duration - windowed dedupe.
- delay?: Duration - ms number or string like '5s' | '2m' | '1h' | '1d'.
- queue?: string
- priority?: number (higher runs first)
- attempts?: number
- backoff?: number | { type?: 'fixed' | 'exponential'; delay: Duration }
- timeout?: Duration
- meta?: Record<string, unknown>
- db?: QueueDatabaseAdapter / tx?: QueueDatabaseAdapter - DB enqueue adapter/transaction handle.

Behavior:

- Validation runs before enqueue when schema is provided (throws ValidationError).
- Idempotency precedence: id lookup first; then dedupe key (dedupeKey/uniqueKey or payload-derived when uniqueFor set).
- DB driver persists meta JSON and can use tx/db adapter for enqueue.
- Redis/memory drivers do not use SQL tx adapter.
- dispatch() returns JobRecord.

## Workers / processing

    import { startWorker, stopWorker, drainQueue, processPendingJobsOnce, getQueueStatus } from 'omni-svelte/queue';
    startWorker(); // uses configured driver
    startWorker({ queues: ['default'], concurrency: 5 });
    stopWorker();
    await drainQueue(); // process in-memory pending jobs until settled (tests/dev)
    await processPendingJobsOnce();
    const status = getQueueStatus(); // { pending, processing, completed, failed }

## Inspection / retry / dead-letter helpers

    import { getJob, listJobs, listFailedJobs, retryJob } from 'omni-svelte/queue';
    const job = await getJob(id);
    const failed = await listFailedJobs({ queue: 'default', limit: 50, offset: 0 });
    const jobs = await listJobs({ status: 'failed', queue: 'default', limit: 50, offset: 0 });
    const retried = await retryJob(id); // resets to pending, clears error/timestamps, wakes worker

Notes:

- DB driver supports listing by status/queue.
- retryJob is intended for failed/dead-lettered jobs.

## Cron / schedules

    import { schedule, everyMinute, everyHour, daily, weekly, cron, removeSchedule } from 'omni-svelte/queue';
    schedule('cleanup', everyHour(), async () => {});
    cron('0 2 * * *', async () => {}); // parsed 5-field cron
    const stop = everyMinute(async () => {}, 'minute-task');
    removeSchedule('minute-task');

Behavior:

- Cron slots are claimed atomically in DB driver to prevent duplicate ticks across workers.
- Memory driver uses in-memory slot claims.

## Schema helpers

- getQueueJobsSchemaSQL({ dialect, table })
- getQueueCronSchemaSQL({ dialect, cronTable })
- getQueueSchemaSQL(...) convenience

---

# Events (omni-svelte/events)

## What it is

Typed in-process event bus with sync/async listeners, one-time listeners, and optional queued listeners (via queue). Default: in-memory, no config.

## Configure

No global config required.

## Define events

    import { defineEvent } from 'omni-svelte/events';
    const orderPlaced = defineEvent<{ orderId: string }>('order.placed');
    const appStarted = defineEvent<void>('app.started');

## Listen / subscribe

    import { on, once, registerListeners, defineListener } from 'omni-svelte/events';
    const sub = on(orderPlaced, (payload) => { /* payload typed */ });
    once('app.started', () => {});
    sub.unsubscribe();

    const listener = defineListener({
      name: 'notify-warehouse',
      event: orderPlaced,
      async handle({ data, event, meta }) { /* ... */ }
    });
    const unregister = registerListeners([listener]);

Listener definition options:

- name (required), event (required), handle (required)
- queued listener options: queue, delay, attempts, backoff, timeout

Handler context: data, event, meta?

## Emit

    await emit(orderPlaced, { orderId: 'o1' });
    await emit(appStarted);
    await emit('custom.event', { any: true });

    await emit(orderPlaced, { orderId: 'o1' }, {
      meta: { tenantId, requestId, actorId },
      id: 'evt:order:o1:notify-warehouse',
      dedupeKey: 'evt:order:o1:notify-warehouse',
      db,
      tx,
      mode: 'best-effort', // default | 'fail-fast'
      afterCommit: (run) => tx.onCommit(run)
    });

Emit options:

- meta?: Record<string, unknown>
- id?: string (forwarded to queued listeners)
- dedupeKey?: string (forwarded to queued listeners)
- db?: unknown / tx?: unknown (forwarded to queued listeners)
- afterCommit?: (run: () => void | Promise<void>) => void | Promise<void>
- mode?: 'best-effort' | 'fail-fast'

Behavior:

- Listeners run in registration order.
- Async listeners are awaited by emit().
- Best-effort default: listener error is logged, other listeners continue.
- fail-fast: throws after logging failing listener.
- Once listeners are removed before awaiting so concurrent/re-entrant emits do not double-call them.
- Handlers removed during emit are skipped.
- afterCommit is app-controlled; no transaction system is imposed.

## Queued listeners

When queued options are present (queue/delay/attempts/backoff/timeout), listener is enqueued through queue.

    const notifyWarehouse = defineListener({
      name: 'notify-warehouse',
      event: orderPlaced,
      queue: 'default',
      delay: '30s',
      attempts: 3,
      backoff: { type: 'exponential', delay: '2s' },
      timeout: '30s',
      async handle({ data, event, meta }) {}
    });

Behavior:

- Internal queue job name is scoped by event + listener name.
- Emit options meta/id/dedupeKey/db/tx are forwarded to queue dispatch.
- Durable/background execution uses configured queue driver (memory/database/redis).

---

# Mail (omni-svelte/mail)

## What it is

Zero-config mail API with console default, provider drivers, mailables, and queue-backed later delivery.

## Configure

    import { configureMail } from 'omni-svelte/mail';

    configureMail({
      provider: 'console', // 'console' | 'log' | 'smtp' | 'resend' | 'sendgrid' | 'postmark' | 'ses'
      from: 'noreply@example.com',
      replyTo: 'support@example.com',
      apiKey: process.env.RESEND_API_KEY, // provider-specific
      endpoint: 'https://...',             // provider-specific
      smtp: { host, port, secure, auth: { user, pass } },
      ses: { region, accessKeyId, secretAccessKey, sessionToken },
      driver: async (message) => { /* custom transport override */ },
      renderTemplate: async (name, data) => ({ subject, html, text })
    });

Defaults: provider console, from noreply@localhost.

## Message shape (MailMessage)

- to, subject, html?, text?
- from?, replyTo?, cc?, bcc?
- attachments? ({ filename, content, contentType? })
- headers?, tags?
- metadata?
- template? ({ name, data? }) when used with renderTemplate

## Send

    import { mail } from 'omni-svelte/mail';
    await mail().to('user@example.com').subject('Hi').html('<p>Hello</p>').send();
    await mail().send({ to: 'user@example.com', subject: 'Hi', text: 'Hello' }, { meta: { tenantId } });

API:

- mail() builder: .to() .cc() .bcc() .from() .replyTo() .subject() .html() .text() .send(input, options?) .later(input, options?)
- send(input, options?) options: { meta?: Record<string, unknown> } (accepted for context; immediate send not persisted)

## Mailables

    import { defineMailable, mail } from 'omni-svelte/mail';
    export const welcomeEmail = defineMailable<{ name: string; email: string }>({
      name: 'welcome-email',
      build: ({ name, email }) => ({ to: email, subject: `Welcome ${name}`, html: `<h1>${name}</h1>` })
    });
    await mail().send(welcomeEmail({ name: 'Mudia', email: 'm@example.com' }));

## Queue delivery (later)

    await mail().later(welcomeEmail({ name: 'Mudia', email: 'm@example.com' }), {
      delay: '1m',
      queue: 'mail',
      id: 'welcome:m@example.com',
      dedupeKey: 'welcome:m@example.com',
      meta: { tenantId, requestId },
      db, // or tx
    });

Behavior:

- later() enqueues through queue (uses mail queue job).
- For mailables, default queue may come from mailable queue; explicit option overrides.
- Queue options forwarded: delay, queue, id, dedupeKey, meta, db, tx.

## Templates

- sendTemplate({ to, subject, template, data }) does simple {{key}} replacement + escaping.
- renderTemplate config hook can render message.template ({name,data}) into message fields before delivery.

## Auth helpers

- sendResetPasswordEmail(user, url, request?)
- sendVerificationEmail(user, url, request?)
- sendMagicLink({ email, token, url }, request?)
- sendVerificationOTP({ email, otp, type }, request?)

Notes:

- Console/log provider is safe for dev and captured in memory (getSentMessages, __resetMailForTests).
- Drivers should avoid logging secrets; errors should be safe.

---

# Notifications (omni-svelte/notifications)

## What it is

Multi-channel notification system with database/in-memory feed, channel routing, preferences, retries/queue delivery, and scoped reads.

## Configure

    import { configureNotifications, getNotificationsSchemaSQL } from 'omni-svelte/notifications';

    configureNotifications({
      storage: 'memory', // 'memory' | 'database'
      database: db,      // { execute(sql) } for built-in SQL store
      table: 'omni_notifications',
      dialect: 'postgres', // sqlite/postgres/mysql

      // Custom store adapter (overrides built-in memory/SQL store)
      store: {
        save: async (record, { db } = {}) => {},
        get: async (id) => null,
        list: async (notifiableId, { page, perPage, unreadOnly, scope } = {}) => ({ data: [], total: 0, unreadCount: 0, page: 1, perPage: 20, lastPage: 1 }),
        markRead: async (id, { scope } = {}) => {},
        markAllRead: async (notifiableId, { scope } = {}) => {},
        findByDedupeKey: async (dedupeKey, { scope, notifiableId } = {}) => null,
      },

      channels: {
        sms: async ({ to, text, meta, scope, user }) => {},
        push: async ({ token, title, body, data, meta, scope, user }) => {},
        slack: async ({ webhookUrl, text, blocks, meta, scope, user }) => {},
        webhook: async ({ url, body, headers, meta, scope, user }) => {},
      },
      preferences: preferenceStore,
      routes: async ({ user, name, data, via, preference }) => via,
      attempts: 3,
      backoff: 1000,
      queue: 'default'
    });

Defaults: in-memory storage, database channel available by default.

## Define notification

    import { defineNotification } from 'omni-svelte/notifications';
    const orderShipped = defineNotification<{ orderId: string }, { id: string; email?: string; phone?: string }>({
      name: 'order-shipped',
      via: (user, data) => ['database', 'mail', 'sms'],
      database: ({ data, user, meta, scope }) => ({ title: `Order ${data.orderId} shipped`, actionUrl: `/orders/${data.orderId}` }),
      mail: ({ data, user, meta, scope }) => ({ to: user.email, subject: 'Shipped', html: '...' }),
      sms: ({ data, user, meta, scope }) => ({ to: user.phone, text: `Order ${data.orderId} shipped` }),
      push: ({ data }) => ({ title: 'Shipped', body: `Order ${data.orderId}` }),
      slack: ({ data }) => ({ webhookUrl: '...', text: `Order ${data.orderId} shipped` }),
      webhook: ({ data }) => ({ url: '...', body: { orderId: data.orderId } })
    });

Handler context: { data, user, meta?, scope? }.

## Send

    import { notify } from 'omni-svelte/notifications';
    await notify(user, orderShipped({ orderId: 'o1' }), {
      id: 'ship:o1:u1',
      dedupeKey: 'ship:o1:u1',
      meta: { tenantId: 't1', requestId },
      scope: { tenantId: 't1', orgId: 'org1' },
      db, // or tx
    });

    await notify.later(user, orderShipped({ orderId: 'o1' }), {
      delay: '5m',
      queue: 'default',
      id: 'ship:o1:u1',
      dedupeKey: 'ship:o1:u1',
      meta: { tenantId: 't1' },
      scope: { tenantId: 't1' },
      tx
    });

Options (notify / notify.later):

- id?, dedupeKey?
- meta?
- scope? (tenantId, orgId, extensible)
- db? / tx?
- delay?, queue? (later)

Behavior:

- Dedupe: when dedupeKey is provided, checks store findByDedupeKey (if available) and in-memory records in same scope before creating a new record.
- Retries: configured by attempts/backoff (queue-backed delivery). Delivery options/queue options forwarded.
- DB store save accepts tx/db adapter override.

## Read / mark read

    import { notifications, markRead, markAllRead } from 'omni-svelte/notifications';
    const feed = await notifications.for('u1', { tenantId: 't1' }).paginate({ page: 1, perPage: 20 });
    const unread = await notifications.for('u1', { tenantId: 't1' }).unread().get();
    const count = await notifications.for('u1', { tenantId: 't1' }).unreadCount();
    await markRead(notificationId, { scope: { tenantId: 't1' } });
    await markAllRead('u1', { scope: { tenantId: 't1' } });

Behavior:

- Scope filters reads and mark-read operations when provided.
- Built-in SQL store filters by scope_tenant_id / scope_org_id.

## Storage / schema

- Built-in SQL store table: omni_notifications (configurable table name).
- SQL helper: getNotificationsSchemaSQL({ dialect, table }).
- Built-in store columns include: id/type/notifiable_id/channels/title/body/action_url/metadata/read_at/created_at/meta/scope_tenant_id/scope_org_id/dedupe_key.
- For existing table shapes/column names, use custom store adapter (recommended).

## Preferences / routes

- preferences store can disable channels or override per-notification channels.
- routes(ctx) can override final channel list (return [] to suppress delivery).

---

# Implementation notes for doc writers

- Queue/events/mail/notifications are already implemented in code; docs should match current behavior, not planned behavior.
- Multi-tenancy runtime (automatic tenant DB resolution/worker context) is deferred; APIs are tenant-ready via meta/scope.
- Queue tx/db passthrough is meaningful for database driver. Redis/memory do not use SQL transaction adapters.
- Notification dedupe uses store lookup / in-memory lookup; custom stores should implement findByDedupeKey for durable dedupe. DB uniqueness constraints may be added by app schema when desired.
- Events afterCommit is intentionally generic (not tied to a specific DB transaction API).
- Mail send() accepts optional { meta } for context; later() forwards queue options (id/dedupeKey/meta/db/tx).

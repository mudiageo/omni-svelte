# Queue / Events / Mail / Notifications handoff

## Stack (pushed)

Stack: https://github.com/mudiageo/omni-svelte/stack/178

- #173 `feat: add queue jobs foundation` (base `next`) — https://github.com/mudiageo/omni-svelte/pull/173
- #176 `feat: add typed events foundation` (on #173) — https://github.com/mudiageo/omni-svelte/pull/176
- #177 `feat: add mail foundation` (on #176) — https://github.com/mudiageo/omni-svelte/pull/177
- #179 `feat: add notifications foundation` (on #177) — https://github.com/mudiageo/omni-svelte/pull/179

Worktree: `C:\Users\User\omni-svelte-queue` (currently on `feat/notifications`, top of stack).
Do not commit case-collision noise: `apps/docs/src/lib/components/docs/{Callout,Step,Steps}.svelte` (stashed as `temp-case-collision`).

## Implemented

### Queue (#173)
- Zero-config memory queue (`configureQueue` optional).
- Functional `defineJob({ name, schema?, handle, attempts?, backoff?, timeout?, uniqueFor?, queue?, cron?, cronInput? })`.
- Typed handle: `dispatch()`, `dispatchMany()`, `enqueue()`.
- Retries/backoff, timeout (`AbortSignal`), delay, priority, `uniqueFor` dedupe.
- Shared `parseDuration()` (`ms/s/m/h/d`) in `packages/core/src/utils/duration.ts`; auth rate-limit uses it.
- Queue errors in `packages/core/src/errors.ts`: `QueueError`, `JobTimeoutError`, `JobMaxAttemptsError`.
- Worker: `processPendingJobsOnce()` + `startWorker()` (`packages/core/src/queue/worker.ts`, export `omni-svelte/queue/worker`).
- Basic `chain()` and `batch()` helpers.
- Basic cron registration (`@every 5m` and `*/n * * * *`).
- Docs: `content/docs/jobs/{introduction,defining-jobs,dispatching,configuration}.md`.
- Tests: `packages/core/src/tests/unit/queue.test.ts`.

### Events (#176)
- Functional typed `defineEvent`, `defineListener`, `registerListeners`/`registerEvents`.
- Legacy `on/once/emit/off/listenerCount/eventNames` kept.
- Queued listeners dispatch through queue.
- Docs: `content/docs/business-logic/{introduction,listeners,queued-listeners}.md`.
- Tests: `packages/core/src/tests/unit/events.test.ts`.

### Mail (#177)
- Zero-config console mail provider.
- `mail()` builder + `defineMailable()`.
- `send()`, `sendTemplate()`, `mail().later()` via queue.
- Auth helpers (`sendResetPasswordEmail`, `sendVerificationEmail`, `sendMagicLink`, `sendVerificationOTP`) use mailer (safe default).
- Docs: `content/docs/email/{introduction,mailables,configuration}.md`.
- Tests: `packages/core/src/tests/unit/mail.test.ts`.

### Notifications (#179)
- Functional `defineNotification`/`notify`/`notify.later`.
- Channels: database (in-memory) + mail implemented; sms/push/slack/webhook basic handlers added (console/fetch).
- Feed helpers: `notifications.for(id).get/paginate/unread/unreadCount`, `markRead`, `markAllRead`.
- `configureNotifications({ storage, database })` hook added (not fully wired to DB persistence).
- Docs: `content/docs/notifications/{introduction,channels}.md`.
- Tests: `packages/core/src/tests/unit/notifications.test.ts`.

## Left to implement

### 1) Queue durable drivers/workers (DB/Redis/BullMQ)
Files: `packages/core/src/queue/index.ts`, `packages/core/src/queue/types.ts`, new `packages/core/src/queue/drivers/*`, `packages/core/src/queue/worker.ts`, `packages/core/package.json`
- Real driver interface: enqueue/claim/ack/fail/release/dead-letter.
- DB driver: durable table (e.g. `omni_queue_jobs`), atomic claim by dialect, persist attempts/backoff/available_at/errors, recover stuck jobs.
- Redis/BullMQ adapter: optional dep, map defineJob to BullMQ Queue/Worker; keep memory default.
- Worker: graceful shutdown, per-queue concurrency, polling interval config, heartbeats/stuck-job handling.
- Keep zero-config memory default.

### 2) Queue cron/chains/batches (complete)
- Cron: robust cron parsing + timezone + persisted last-run/dedupe (avoid duplicate ticks across workers).
- Chains: pass previous result to next step context, stop/cancel semantics, chain id/result.
- Batches: progress/counts, completion/failure callbacks, optional persistence.

### 3) Mail real providers
Files: `packages/core/src/mail/index.ts` (+ `packages/core/src/mail/drivers/*`)
- SMTP/Resend/SES/Postmark/SendGrid adapters as optional deps.
- Keep console/log default; config selects provider.

### 4) Notifications persisted storage
Files: `packages/core/src/notifications/index.ts` (+ storage/driver files)
- Fully wire `configureNotifications({storage:'database', database})`.
- Persist/read/markRead/markAllRead via DB table (dialect-aware) with memory fallback.
- Add schema/migration strategy for notifications table.

### 5) Notification channel adapters
- Real SMS/push/slack/webhook adapters/config; per-user routing (phone/pushTokens/webhookUrl).
- Error isolation per channel; retries via queue where appropriate.

### 6) Tests/docs
- Add tests for new drivers/workers/cron/chains/batches/channels/persistence.
- Update docs pages to match real behavior; keep zero-config examples first.

## Validation notes
- Targeted tests passed locally during implementation:
  - queue: 6 passed (`packages/core/src/tests/unit/queue.test.ts`)
  - events: 5 passed (`packages/core/src/tests/unit/events.test.ts`)
  - mail: 4 passed (`packages/core/src/tests/unit/mail.test.ts`)
  - notifications: 3 passed (`packages/core/src/tests/unit/notifications.test.ts`)
- Full CI not run locally in worktree.

## Design constraints
- Functional/object-first APIs (no class-based public API).
- Zero-config defaults (memory/console).
- One queueing mechanism for background work.
- Types inferred, named errors, composable APIs.
- Separate PRs/workstreams; this is a gh-stack.

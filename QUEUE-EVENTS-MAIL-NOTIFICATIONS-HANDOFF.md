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
- Functional `defineJob({ name, schema?, handle, attempts?, backoff?, timeout?, uniqueFor?, queue?, cron?, cronInput?, cronOptions? })`.
- Typed handle: `dispatch()`, `dispatchMany()`, `enqueue()`.
- Retries/backoff, timeout (`AbortSignal`), delay, priority, `uniqueFor`/`uniqueKey` dedupe.
- Shared `parseDuration()` (`ms/s/m/h/d`) in `packages/core/src/utils/duration.ts`; auth rate-limit uses it.
- Queue errors in `packages/core/src/errors.ts`: `QueueError`, `JobTimeoutError`, `JobMaxAttemptsError`.
- Database driver (`packages/core/src/queue/database-driver.ts`): `omni_queue_jobs` table, atomic `UPDATE ... RETURNING *` claim with conditional-update fallback, persist attempts/backoff/result/errors, `recoverStuck()`, persisted cron slots (`omni_cron_runs`) for multi-worker dedupe.
- Optional Redis/BullMQ driver (`packages/core/src/queue/redis-driver.ts`): lazily imports `bullmq`, maps `defineJob` to BullMQ Queue/Worker, graceful `stop()`.
- Worker: `processPendingJobsOnce()` (up to `concurrency` in parallel) + `startWorker()` returning `WorkerHandle` with graceful shutdown, heartbeat-based stuck-job recovery, and Redis worker support (`packages/core/src/queue/worker.ts`, export `omni-svelte/queue/worker`).
- `chain()` (result passing, function data builders, stop-on-failure, `ChainResult`), `batch()` (`progress()`, `wait()`, `onComplete`/`onFailure`), `getJob()`.
- Cron: real 5-field parser + aliases + `@every` + IANA timezone (`packages/core/src/queue/cron.ts`), tick dedupe with `uniqueKey`, persisted DB cron slots.
- Docs: `content/docs/jobs/{introduction,defining-jobs,dispatching,configuration}.md`.
- Tests: `packages/core/src/tests/unit/queue.test.ts` (21 tests, incl. SQLite and fake BullMQ).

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
- Real providers (`packages/core/src/mail/drivers.ts`): Resend, SendGrid, Postmark (`fetch`), optional SMTP (`nodemailer`) and SES (`@aws-sdk/client-ses`), custom `driver` override.
- Docs: `content/docs/email/{introduction,mailables,configuration}.md`.
- Tests: `packages/core/src/tests/unit/mail.test.ts`.

### Notifications (#179)

- Functional `defineNotification`/`notify`/`notify.later`.
- Channels: database, mail, sms, push, slack, webhook (console/fetch defaults; configurable adapters; per-channel error isolation).
- Per-user routing via `configureNotifications({ routes })`, queued delivery retries (`attempts`, `backoff`, `queue`) that skip already-delivered channels and keep stable database record ids.
- Feed helpers: `notifications.for(id).get/paginate/unread/unreadCount`, `markRead`, `markAllRead`.
- SQL persistence (`packages/core/src/notifications/database-store.ts`, `omni_notifications`) via `configureNotifications({ storage: 'database', database, table })` with memory fallback.
- Docs: `content/docs/notifications/{introduction,channels}.md`.
- Tests: `packages/core/src/tests/unit/notifications.test.ts`.

## Left to implement

1. **Schema/migration integration for `omni_notifications` and `omni_queue_jobs`** — optional Drizzle schema export or migration helper so users can pre-create tables in production databases (runtime auto-create remains).
2. **Real third-party channel adapters** — concrete SMS (Twilio/vonage), push (FCM/APNs), and Slack/Webhook auth/signing helpers via `configureNotifications({ channels })`, plus persisted per-user preferences.
3. **CI confirmation** — GitHub Actions `Lint, Build & Test (22.x/24.x)` on all four PRs after final push.

## Validation notes

- Targeted tests passed in worktree after final push: 41 tests across queue (21), events (5), mail (7), notifications (8).
- `vp check` clean on touched source/docs (committed blobs are LF; local Windows checkout uses CRLF).
- Full CI not run locally in worktree.

## Design constraints

- Functional/object-first APIs (no class-based public API).
- Zero-config defaults (memory/console).
- One queueing mechanism for background work.
- Types inferred, named errors, composable APIs.
- Separate PRs/workstreams; this is a gh-stack.

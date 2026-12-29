---
title: Core vs Plugins
description: What belongs in the OmniSvelte core runtime and what fits as plugins for queue, events, mail, and notifications.
section: Plugin System
order: 6
---

# Core vs Plugins

OmniSvelte keeps **primitives in core** and **integrations in plugins/presets**.

The goal is zero-config defaults with explicit extension points: you can use the built-in
memory/console/fetch implementations without setup, then swap in providers or infrastructure
without changing app code.

## What stays in core

Core should own stable APIs, types, defaults, and composition points:

- **Jobs/queue**: `defineJob()`, dispatch APIs, retries/backoff/timeout/delay/priority/dedupe,
  cron parsing/scheduling, worker runner, queue errors, `configureQueue()` contract, memory driver,
  database adapter contract, SQL schema helpers.
- **Events**: typed event/listener definitions, in-process bus (`on/once/emit/off`), queued
  listener dispatch contract, listener registration.
- **Mail**: `mail()`/mailable API, `send()`/`later()`/template hook, `configureMail()` contract,
  console default provider, provider-agnostic driver interface, auth-email helpers.
- **Notifications**: `defineNotification()`/`notify()` API, routing (`via`/`routes`), retry/delivery
  orchestration, preference contract/store interface, read/feed API, DB/memory storage contracts,
  SQL schema helpers, safe defaults.

These are core because other framework features compose around them (mail/events/notifications can
use the queue; auth helpers use mail).

## What fits as plugins

Plugins are a good fit for vendor integrations, infrastructure backends, and opinionated presets:

- **Queue drivers/workers**: Redis/BullMQ (already an optional driver), SQS/RabbitMQ/Cloudflare
  Queues, metrics/admin UI, dead-letter tooling.
- **Event transports**: Redis pub/sub, Kafka/NATS, webhook fan-out, audit/event-log persistence.
- **Mail providers/presets**: provider adapters/presets, template engines (React Email/MJML),
  preview/inbox devtools, bounce/complaint handlers.
- **Notification channels**: Twilio/Vonage SMS, FCM/APNs push, Slack/Teams/Discord adapters,
  vendor webhook signing formats, preference UIs/endpoints, digest/batching policies.
- **Cross-cutting**: env-based `configureXFromEnv()` presets, observability, admin panels, and
  app-specific conventions.

## Why runtime config uses `configureX()`

Queue/mail/notifications/events are **runtime services**. Their configuration lives in
`configureQueue()`, `configureMail()`, and `configureNotifications()` (events are currently
in-process by default) rather than the Vite plugin because:

- They run in server routes, hooks, workers, tests, scripts, and standalone Node processes.
- Queue workers may run outside Vite entirely.
- Zero-config defaults should work with no Vite/plugin setup.
- Explicit runtime config is easy to test and reset (`__reset*ForTests()`).
- Vite plugin config is still the right place for build-time concerns: aliases, codegen, virtual
  modules, middleware injection, and project structure.

When the plugin system grows, plugins can provide setup helpers/presets that call these runtime
config APIs, but the runtime contracts should remain usable without the Vite plugin.

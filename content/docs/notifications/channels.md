---
title: Channels
description: Route notifications to database, mail, sms, push, slack, and webhook channels.
section: Notifications
order: 2
---

# Channels

Channels control where a notification is delivered. Use `via()` to choose channels per user/data, or `configureNotifications({ routes })` to override routing globally.

## Quick start

    import { defineNotification, configureNotifications } from 'omni-svelte/notifications';

    const welcome = defineNotification<{}, { id: string; email: string }>({
      name: 'welcome',
      via: () => ['database', 'mail'],
      database: ({ data, user, meta, scope }) => ({ title: 'Welcome!', body: 'Thanks for joining.' }),
      mail: ({ user }) => ({ to: user.email, subject: 'Welcome', text: 'Thanks for joining.' })
    });

    configureNotifications({
      routes: ({ user, via }) => (user.emailVerified ? via : ['database'])
    });

`routes` runs after preference filtering. Return `[]` to suppress delivery for that user/notification.

## Available channels

- `database` — in-memory feed by default, or persisted via `configureNotifications({ storage: 'database', database })`
- `mail` — uses `omni-svelte/mail`
- `sms`, `push` — console output by default, or custom adapters
- `slack`, `webhook` — `fetch` POST by default, or custom adapters

Channel handlers receive `{ data, user, meta, scope }`.

Channel failures are isolated: a failing channel logs a warning and does not prevent other
channels from delivering (unless the delivery is being retried through the queue and ultimately fails).

## Configuring adapters

No extra dependencies — pass adapters to `configureNotifications({ channels })`:

    import {
      configureNotifications,
      twilioSms,
      vonageSms,
      slackWebhook,
      signedWebhook,
      fcmPush
    } from 'omni-svelte/notifications';

    configureNotifications({
      channels: {
        sms: twilioSms({ accountSid: 'AC...', authToken: '...', from: '+1555...' }),
        // or: sms: vonageSms({ apiKey, apiSecret, from: 'Omni' })
        slack: slackWebhook({ url: 'https://hooks.slack.com/...' }),
        webhook: signedWebhook({ secret: process.env.WEBHOOK_SECRET! }),
        push: fcmPush({ projectId: 'my-app', accessToken: () => getGoogleAccessToken() })
      }
    });

## Custom channel adapters

    configureNotifications({
      channels: {
        sms: async ({ to, text, meta, scope }) => smsProvider.send(to, text),
        push: async ({ token, title, body, data }) => pushProvider.send(token, title, body),
        webhook: async ({ url, body, headers }) => fetch(url, { method: 'POST', body: JSON.stringify(body) })
      }
    });

## User preferences

Persist or compute per-user channel preferences. Preferences run before `routes`:

    import { configureNotifications, createInMemoryPreferenceStore } from 'omni-svelte/notifications';

    configureNotifications({
      preferences: createInMemoryPreferenceStore({
        'user-1': { disabled: ['sms'] },
        'user-2': { channels: { 'order-shipped': ['mail'] } }
      })
    });

For database-backed preferences, use `DatabaseNotificationPreferenceStore` and
`getNotificationPreferencesSchemaSQL()`.

## Retries

Set `attempts` (and optional `backoff`, `queue`) to deliver failed channels through the queue.
Succeeded channels are skipped on retry and the database record keeps a stable id:

    configureNotifications({ attempts: 3, backoff: '2s', queue: 'default' });

`notify()`/`notify.later()` also accept `id`, `dedupeKey`, `meta`, `scope`, and `db`/`tx` for adoption/idempotent flows.

## Notes

- Provider-specific adapters can be extended further (APNs native helpers, richer Slack Block Kit builders, vendor webhook signatures) as needs arise.
- For tenant-scoped apps, pass `scope` when sending and when reading/marking notifications.

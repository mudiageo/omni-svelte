---
title: Channels
description: Route notifications to database, mail, sms, push, slack, and webhook channels.
section: Notifications
order: 2
---

# Channels

Use `via()` to choose channels per user/data, or `configureNotifications({ routes })` to
override routing globally (return `[]` to suppress a notification for a user).

```ts
import { defineNotification, configureNotifications } from 'omni-svelte/notifications';

const welcome = defineNotification<{}, { id: string; email: string }>({
	name: 'welcome',
	via: () => ['database', 'mail'],
	database: () => ({ title: 'Welcome!', body: 'Thanks for joining.' }),
	mail: ({ user }) => ({ to: user.email, subject: 'Welcome', text: 'Thanks for joining.' })
});

configureNotifications({
	routes: ({ user, via }) => (user.emailVerified ? via : ['database'])
});
```

## Available channels

- `database` — in-memory feed by default, or persisted via `configureNotifications({ storage: 'database', database })`

For migration-managed databases, you can pre-create the table:

```ts
import { getNotificationsSchemaSQL } from 'omni-svelte/notifications';

for (const stmt of getNotificationsSchemaSQL({ dialect: 'postgres' })) {
	await db.execute(stmt);
}
```

- `mail` — uses `omni-svelte/mail`
- `sms`, `push` — console output by default, or custom adapters
- `slack`, `webhook` — `fetch` POST by default, or custom adapters

Channel failures are isolated: a failing channel logs a warning and does not prevent other
channels from delivering.

## User preferences

Persist or compute per-user channel preferences. Preferences run before `routes`:

```ts
import { configureNotifications, createInMemoryPreferenceStore } from 'omni-svelte/notifications';

configureNotifications({
	preferences: createInMemoryPreferenceStore({
		'user-1': { disabled: ['sms'] },
		'user-2': { channels: { 'order-shipped': ['mail'] } }
	})
});
```

For database-backed preferences, use `DatabaseNotificationPreferenceStore` and
`getNotificationPreferencesSchemaSQL()`.

## Built-in adapters

No extra dependencies — pass them to `configureNotifications({ channels })`:

```ts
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
```

## Custom channel adapters

```ts
configureNotifications({
	channels: {
		sms: async ({ to, text }) => smsProvider.send(to, text),
		push: async ({ token, title, body }) => pushProvider.send(token, title, body)
	}
});
```

## Retries

Set `attempts` (and optional `backoff`, `queue`) to deliver failed channels through the queue.
Succeeded channels are skipped on retry and the database record keeps a stable id:

```ts
configureNotifications({ attempts: 3, backoff: '2s' });
```

## Notes

- Provider-specific adapters can be extended further (APNs native helpers, richer Slack Block Kit builders, vendor webhook signatures) as needs arise.

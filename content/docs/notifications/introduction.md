---
title: Notifications
description: Send multi-channel notifications with a zero-config in-memory database channel.
section: Notifications
order: 1
---

# Notifications

OmniSvelte notifications provide a simple, functional API for delivering messages to users.

- **Zero config** — database (in-app) notifications are stored in memory by default.
- **Functional** — define notifications as plain objects/builders.
- **Multi-channel** — route to database and mail today; more channels later.
- **Queue-ready** — `notify.later()` uses the queue.

## Quick start

```ts
import { defineNotification, notify } from 'omni-svelte/notifications';

const orderShipped = defineNotification<{ orderId: string }, { id: string }>({
	name: 'order-shipped',
	database: ({ data }) => ({
		title: `Order ${data.orderId} shipped`,
		actionUrl: `/orders/${data.orderId}`
	})
});

await notify({ id: 'u1' }, orderShipped({ orderId: 'o1' }));
```

## Reading notifications

```ts
import { notifications } from 'omni-svelte/notifications';

const feed = await notifications.for('u1').paginate({ page: 1, perPage: 20 });
const unread = await notifications.for('u1').unread().get();
```

## Persistent storage

By default the notification feed is in memory. To persist it in your database, pass an
adapter exposing `execute(sql)` (the driver creates `omni_notifications` automatically):

```ts
import { configureNotifications } from 'omni-svelte/notifications';

configureNotifications({
	storage: 'database',
	database: { execute: (sql) => db.execute(sql) }
});
```

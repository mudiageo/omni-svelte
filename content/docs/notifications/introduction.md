---
title: Notifications
description: Send multi-channel notifications with a zero-config in-memory database channel.
section: Notifications
order: 1
---

# Notifications

`defineNotification()` and `notify()` give you a simple, typed API for delivering notifications to users across channels. By default, database (in-app) notifications are stored in memory with no setup.

- **Zero config** — database (in-app) notifications work out of the box.
- **Functional** — define notifications as plain objects/builders.
- **Multi-channel** — route to database, mail, sms, push, slack, or webhook.
- **Queue-ready** — `notify.later()` uses the queue.

## Quick start

    import { defineNotification, notify } from 'omni-svelte/notifications';

    const orderShipped = defineNotification<{ orderId: string }, { id: string }>({
      name: 'order-shipped',
      via: () => ['database'],
      database: ({ data }) => ({
        title: `Order ${data.orderId} shipped`,
        actionUrl: `/orders/${data.orderId}`
      })
    });

    await notify({ id: 'u1' }, orderShipped({ orderId: 'o1' }));

## Reading notifications

    import { notifications } from 'omni-svelte/notifications';

    const feed = await notifications.for('u1').paginate({ page: 1, perPage: 20 });
    const unread = await notifications.for('u1').unread().get();
    const count = await notifications.for('u1').unreadCount();

For tenant-scoped apps, pass a scope:

    const feed = await notifications.for('u1', { tenantId: 't1' }).paginate({ page: 1 });
    await markRead(notificationId, { scope: { tenantId: 't1' } });
    await markAllRead('u1', { scope: { tenantId: 't1' } });

## Send options

`notify()` and `notify.later()` accept cross-cutting options:

    await notify(user, orderShipped({ orderId: 'o1' }), {
      id: 'order-shipped:o1:u1',
      dedupeKey: 'order-shipped:o1:u1',
      meta: { tenantId: 't1', requestId },
      scope: { tenantId: 't1' },
      tx // database driver transaction/adapter
    });

| Option           | Description                                                                       |
| ---------------- | --------------------------------------------------------------------------------- |
| `id`             | Deterministic notification/delivery id.                                           |
| `dedupeKey`      | Dedupe key; existing matching record is returned when found.                      |
| `meta`           | Context passed to channel handlers as `ctx.meta`.                                 |
| `scope`          | Tenant/org scope stored with record and used for scoped reads/mark-read.          |
| `db` / `tx`      | Adapter/transaction handle for DB store save / queue dispatch (where applicable). |
| `delay`, `queue` | `notify.later()` queue options.                                                   |

## Configure

    import { configureNotifications } from 'omni-svelte/notifications';

    configureNotifications({
      storage: 'database', // 'memory' | 'database'
      database: { execute: (sql) => db.execute(sql) },
      table: 'omni_notifications',
      dialect: 'postgres',
      attempts: 3,
      backoff: 1000,
      queue: 'default'
    });

Defaults:

- `storage`: `'memory'`
- database channel enabled by default
- retries/queue behavior is opt-in via config/options

## Persistent storage

By default the notification feed is in memory. To persist it in your database, pass an
adapter exposing `execute(sql)` (the driver creates `omni_notifications` automatically):

    configureNotifications({
      storage: 'database',
      database: { execute: (sql) => db.execute(sql) }
    });

For existing table shapes, pass a custom `store` adapter:

    configureNotifications({
      store: {
        save: async (record, { db } = {}) => { /* upsert */ },
        get: async (id) => null,
        list: async (notifiableId, { page, perPage, unreadOnly, scope } = {}) => ({ data: [], total: 0, unreadCount: 0, page: 1, perPage: 20, lastPage: 1 }),
        markRead: async (id, { scope } = {}) => {},
        markAllRead: async (notifiableId, { scope } = {}) => {},
        findByDedupeKey: async (dedupeKey, { scope, notifiableId } = {}) => null,
      }
    });

---
title: Channels
description: Route notifications to database and mail channels.
section: Notifications
order: 2
---

# Channels

Use `via()` to choose channels per user/data.

```ts
import { defineNotification } from 'omni-svelte/notifications';

const welcome = defineNotification<{}, { id: string; email: string }>({
  name: 'welcome',
  via: () => ['database', 'mail'],
  database: () => ({ title: 'Welcome!', body: 'Thanks for joining.' }),
  mail: ({ user }) => ({ to: user.email, subject: 'Welcome', text: 'Thanks for joining.' })
});
```

## Available now

- `database` — in-memory feed (zero config)
- `mail` — uses `omni-svelte/mail`

## Planned

- `sms`, `push`, `slack`, `webhook` drivers
- durable database storage
- user notification preferences

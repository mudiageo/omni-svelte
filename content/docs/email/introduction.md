---
title: Mail
description: Send emails with a zero-config console driver and a functional mailable API.
section: Email
order: 1
---

# Mail

OmniSvelte mail provides a simple sending API that works with zero config.

- **Zero config** — console provider by default (safe in dev/tests).
- **Functional** — define mailables as plain builders, no classes.
- **Queue-ready** — `later()` sends through the queue.

## Quick start

```ts
import { send } from 'omni-svelte/mail';

await send({
  to: 'user@example.com',
  subject: 'Welcome',
  html: '<h1>Hello</h1>'
});
```

## Builder API

```ts
import { mail } from 'omni-svelte/mail';

await mail()
  .to('user@example.com')
  .subject('Hello')
  .text('Hi there')
  .send({ to: 'user@example.com', subject: 'Hello', text: 'Hi there' });
```

## Next

- [Mailables](./mailables)
- [Configuration & drivers](./configuration)

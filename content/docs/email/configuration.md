---
title: Configuration & drivers
description: Configure mail providers. Console works with zero config.
section: Email
order: 3
---

# Configuration & drivers

Mail works with zero config using the console provider.

## Configure

```ts
import { configureMail } from 'omni-svelte/mail';

configureMail({
	provider: 'console',
	from: 'My App <hello@example.com>',
	replyTo: 'support@example.com'
});
```

## Drivers

| Driver     | Status                                       | Notes                                            |
| ---------- | -------------------------------------------- | ------------------------------------------------ |
| `console`  | Available                                    | Logs messages (default).                         |
| `log`      | Available                                    | Logs messages.                                   |
| `resend`   | Available                                    | `apiKey` or `RESEND_API_KEY`.                    |
| `sendgrid` | Available                                    | `apiKey` or `SENDGRID_API_KEY`.                  |
| `postmark` | Available                                    | `apiKey` or `POSTMARK_SERVER_TOKEN`.             |
| `smtp`     | Available via optional `nodemailer`          | Requires `smtp: { host, port, secure?, auth? }`. |
| `ses`      | Available via optional `@aws-sdk/client-ses` | Requires `ses.region` or `AWS_REGION`.           |

### Provider examples

```ts
import { configureMail } from 'omni-svelte/mail';

configureMail({
	provider: 'resend',
	apiKey: process.env.RESEND_API_KEY,
	from: 'My App <hello@example.com>'
});
```

```ts
configureMail({
	provider: 'smtp',
	from: 'hello@example.com',
	smtp: { host: 'smtp.example.com', port: 587, auth: { user: '...', pass: '...' } }
});
```

### Custom driver

Pass `driver` to override the built-in providers (for local testing or an in-house API):

```ts
configureMail({
	from: 'hello@example.com',
	driver: async (message) => myMailClient.send(message)
});
```

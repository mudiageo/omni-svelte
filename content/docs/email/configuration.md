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

| Driver | Status | Notes |
|---|---|---|
| `console` | Available | Logs messages (default). |
| `log` | Available | Logs messages. |
| `smtp` | Planned | SMTP provider adapter. |
| `resend` | Planned | Resend provider adapter. |
| `sendgrid`/`postmark`/`ses` | Planned | Provider adapters. |

When a non-implemented provider is selected, OmniSvelte currently logs a warning and captures the message in memory (no silent drop).

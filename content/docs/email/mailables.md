---
title: Mail
description: Send mail with a zero-config console driver, provider transports, mailables, and queued delivery.
section: Email
order: 2
---

# Mail

`omni-svelte/mail` gives you a simple mail API that works with no setup. The default console provider logs mail locally, and you can switch to SMTP/Resend/SendGrid/Postmark/SES or a custom driver when ready.

## Quick start

    import { mail } from 'omni-svelte/mail';

    await mail()
      .to('user@example.com')
      .subject('Welcome')
      .html('<p>Hello!</p>')
      .send();

No mail config is required. The default provider is `console`.

## Configure a provider

    import { configureMail } from 'omni-svelte/mail';

    configureMail({
      provider: 'resend', // 'console' | 'log' | 'smtp' | 'resend' | 'sendgrid' | 'postmark' | 'ses'
      from: 'noreply@example.com',
      replyTo: 'support@example.com',
      apiKey: process.env.RESEND_API_KEY
    });

Config options:

- `provider` - transport provider (default: `console`).
- `from`, `replyTo` - default sender values.
- `apiKey`, `endpoint` - API-provider config (Resend/SendGrid/Postmark).
- `smtp` - SMTP config (`host`, `port`, `secure`, `auth`, etc.).
- `ses` - AWS SES config (`region`, credentials).
- `driver` - custom transport `(message) => Promise<void> | void` (overrides provider).
- `renderTemplate` - app template hook `(name, data) => Partial<MailMessage>`.

## Mailables

Mailables are reusable message builders.

    import { defineMailable, mail } from 'omni-svelte/mail';

    export const welcomeEmail = defineMailable<{ name: string; email: string }>({
      name: 'welcome-email',
      build: ({ name, email }) => ({
        to: email,
        subject: `Welcome, ${name}!`,
        html: `<h1>Welcome ${name}</h1>`,
        text: `Welcome ${name}`
      })
    });

    await mail().send(welcomeEmail({ name: 'Mudia', email: 'm@example.com' }));

## Queue delivery

`later()` enqueues mail through `omni-svelte/queue`.

    await mail().later(welcomeEmail({ name: 'Mudia', email: 'm@example.com' }), {
      delay: '1m',
      id: 'welcome:m@example.com',
      dedupeKey: 'welcome:m@example.com',
      meta: { tenantId: 't1' },
      tx
    });

Queue options forwarded to dispatch:

- `delay`, `queue`
- `id`, `dedupeKey`
- `meta`
- `db` / `tx`

## Message fields

`MailMessage` supports:

- `to`, `subject`, `html`, `text`
- `from`, `replyTo`, `cc`, `bcc`
- `attachments` (`filename`, `content`, `contentType`)
- `headers`, `tags`
- `metadata`
- `template` (`{ name, data }`) when using `renderTemplate`

## Templates

For simple inline templates:

    import { sendTemplate } from 'omni-svelte/mail';

    await sendTemplate({
      to: 'user@example.com',
      subject: 'Hello',
      template: '<p>Hello {{name}}</p>',
      data: { name: 'Mudia' }
    });

For app-managed templates, configure `renderTemplate` and pass `message.template`.

## Auth emails

OmniSvelte exports auth email helpers used by auth flows:

- `sendResetPasswordEmail(user, url, request?)`
- `sendVerificationEmail(user, url, request?)`
- `sendMagicLink({ email, token, url }, request?)`
- `sendVerificationOTP({ email, otp, type }, request?)`

With the default console provider, these work without extra config.

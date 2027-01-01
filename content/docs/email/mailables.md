---
title: Mailables
description: Define reusable, typed email builders.
section: Email
order: 2
---

# Mailables

Mailables are reusable message builders.

```ts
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
```

## Queue delivery

```ts
await mail().later(welcomeEmail({ name: 'Mudia', email: 'm@example.com' }), {
	delay: '1m',
	id: 'welcome:m@example.com',
	dedupeKey: 'welcome:m@example.com',
	meta: { tenantId: 't1' }
});
```

`later()` enqueues mail through `omni-svelte/queue`. Queue options (`id`, `dedupeKey`, `delay`, `queue`, `meta`, `db`/`tx`) are forwarded to the queue dispatch.

## Auth emails

OmniSvelte exports auth email helpers used by auth flows:

- `sendResetPasswordEmail(user, url, request?)`
- `sendVerificationEmail(user, url, request?)`
- `sendMagicLink({ email, token, url }, request?)`
- `sendVerificationOTP({ email, otp, type }, request?)`

With the default console provider, these work without extra config.

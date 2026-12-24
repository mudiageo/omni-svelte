---
title: Email & Password
description: Configure email and password authentication with Better-Auth in OmniSvelte.
section: Authentication
order: 2
---

# Email & Password

Email/password is the default authentication strategy and is enabled by setting `emailAndPassword.enabled: true` in your `omni.auth` config.

## Configuration

```js
// vite.config.ts
omni: {
  auth: {
    enabled: true,
    secret: process.env.BETTER_AUTH_SECRET,
    emailAndPassword: {
      enabled:      true,
      autoSignIn:   true,    // sign in immediately after sign up
      requireEmailVerification: false
    },
    session: {
      expiresIn:          60 * 60 * 24 * 7,  // 7 days
      updateAge:          60 * 60 * 24,       // refresh if >1 day old
      cookieCache: { enabled: true, maxAge: 60 * 5 }
    }
  }
}
```

## Sign up

```ts
import { authClient } from '$auth/client';

const { data, error } = await authClient.signUp.email({
	email: 'user@example.com',
	password: 'SecurePass123!',
	name: 'Alice'
});

if (error) console.error(error.message);
else console.log('Signed up:', data.user.id);
```

## Closed / invite-only sign-up

Set `emailAndPassword.disableSignUp: true` to reject public registration. Better Auth will reject `POST /api/auth/sign-up/email` with an error, so you can gate registration behind your own invite flow:

```js
omniSvelte({
	auth: {
		enabled: true,
		emailAndPassword: {
			enabled: true,
			disableSignUp: true // no public sign-ups
		}
	}
});
```

Create users through an invite flow (e.g. an admin-only server action using `auth.api.createUser` from Better Auth's `admin` plugin) or an approval workflow instead of the public sign-up endpoint.

## Sign in

```ts
const { data, error } = await authClient.signIn.email({
	email: 'user@example.com',
	password: 'SecurePass123!',
	rememberMe: true
});
```

## Sign out

```ts
await authClient.signOut();
```

## Get session (client)

```ts
// Reactive — returns a Svelte store
const session = authClient.useSession();

// $session.data.user — the user object
// $session.data.session — the session object
// $session.isPending — true while loading
```

## Get session (server)

```ts
// +page.server.ts
import { auth } from '$auth/server';

export async function load({ request }) {
	const session = await auth.api.getSession({
		headers: request.headers
	});

	return { user: session?.user ?? null };
}
```

## Change password

```ts
await authClient.changePassword({
	currentPassword: 'OldPass123!',
	newPassword: 'NewPass456!'
});
```

## Forgot password

```ts
await authClient.forgetPassword({
	email: 'user@example.com',
	redirectTo: '/reset-password'
});
```

## Reset password

```ts
await authClient.resetPassword({
	newPassword: 'NewPass456!',
	token: searchParams.get('token')!
});
```

## Reset & verification emails

Enable the built-in mail helpers with `sendResetPasswordEmail` and `sendVerificationEmail` in your `emailAndPassword` config:

```js
// vite.config.ts
omni: {
	auth: {
		enabled: true,
		emailAndPassword: {
			enabled: true,
			requireEmailVerification: true,
			sendResetPasswordEmail: true,
			sendVerificationEmail: true
		}
	}
}
```

OmniSvelte generates the corresponding Better Auth callbacks in `__generated__/config.js`:

- `emailAndPassword.sendResetPassword` calls `sendResetPasswordEmail` from `omni-svelte/mail`.
- `emailVerification.sendVerificationEmail` calls `sendVerificationEmail` from `omni-svelte/mail`.

Both callbacks destructure `{ user, url }` from Better Auth's payload and invoke the mail helper with `void` (fire-and-forget) instead of awaiting it. Better Auth 1.6.19+ awaits `sendVerificationEmail` with a 500 ms constant-time floor on `/send-verification-email`; a slow or failing mail helper can therefore delay or surface errors on sign-up and verification requests. Keeping the Omni mail helper fire-and-forget avoids that coupling and timing leakage. On serverless platforms, use `waitUntil` or a similar mechanism in your mail provider to ensure the email is delivered after the response is sent.

The mail helpers read your mail provider configuration from `omni-svelte/mail`. Because the generated config is auto-generated (do not edit it), keep custom templates in your mail provider or supply your own auth instance if you need bespoke callbacks.

## User schema

Better-Auth automatically creates the following tables when you run `pnpm db:push`:

```
users       — id, name, email, emailVerified, image, createdAt, updatedAt
sessions    — id, userId, token, expiresAt, ipAddress, userAgent
accounts    — id, userId, provider, providerAccountId, ...
verifications — id, identifier, value, expiresAt
```

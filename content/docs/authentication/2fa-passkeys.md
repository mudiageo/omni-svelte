---
title: 2FA & Passkeys
description: Add two-factor authentication and WebAuthn passkeys to your OmniSvelte app.
section: Authentication
order: 5
---

# 2FA & Passkeys

## Two-Factor Authentication (TOTP)

Enable 2FA in config:

```js
omni: {
	auth: {
		plugins: {
			twoFactor: true;
		}
	}
}
```

Enabling `twoFactor` on the server automatically generates the matching `twoFactorClient` plugin in `$auth/client` (from `better-auth/client/plugins`), so `authClient.twoFactor.*` is available without manual client wiring. Only client-safe options (such as `twoFactorPage`) are forwarded to the browser; server-side callbacks like `otpOptions.sendOTP` stay on the server.

### Setup flow

```ts
import { authClient } from '$auth/client';

// 1. Enable 2FA for the current user (Better Auth 1.7+ returns a discriminated result)
const result = await authClient.twoFactor.enable({
	password: 'current-password'
});

if (result.data?.method === 'totp') {
	// TOTP setup: display the QR code from totpURI and show backupCodes once
	const { totpURI, backupCodes } = result.data;
	// 2. Verify TOTP code to confirm setup
	await authClient.twoFactor.verifyTotp({ code: '123456' });
} else if (result.data?.method === 'otp') {
	// Email/SMS OTP is enabled immediately; no QR code or backup codes
}
```

Pass `method: 'otp'` to `enable()` to use email/SMS codes instead of an authenticator app. `totpURI` and `backupCodes` are only present when `method === 'totp'`.

### Sign in with 2FA

When 2FA is enabled, sign-in returns a `twoFactorRedirect` status with the available `twoFactorMethods` (`'totp'` and/or `'otp'`):

```ts
const { data, error } = await authClient.signIn.email({ email, password });

if (data?.twoFactorRedirect) {
	// Choose the verification step based on data.twoFactorMethods
	await authClient.twoFactor.verifyTotp({ code: userEnteredCode });
	// Now fully signed in
}
```

Too many failed verification attempts temporarily lock the account and return `429 ACCOUNT_TEMPORARILY_LOCKED`.

### Upgrading existing databases

Better Auth 1.6.2+ and 1.6.22+ added `verified`, `failedVerificationCount`, and `lockedUntil` to the `twoFactor` table. Existing apps should generate and apply a database migration (for example via `npx auth@latest generate` or `drizzle-kit push`) so these columns exist; Better Auth's runtime schema validation rejects requests when tables or columns are missing.

### Backup codes

```ts
// Generate new backup codes
const { backupCodes } = await authClient.twoFactor.generateBackupCodes({
	password: 'current-password'
});

// Sign in with backup code
await authClient.signIn.backupCode({ code: 'XXXXX-XXXXX' });
```

## Passkeys (WebAuthn)

Enable passkeys in config:

```js
omni: {
	auth: {
		plugins: {
			passkey: true;
		}
	}
}
```

### Register a passkey

```ts
await authClient.passkey.addPasskey({
	name: 'My MacBook' // optional label
});
```

### Sign in with passkey

```ts
await authClient.signIn.passkey();
```

The browser prompts the user to authenticate with their platform authenticator (Face ID, Touch ID, Windows Hello, etc.).

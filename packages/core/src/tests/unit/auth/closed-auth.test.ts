import { describe, it, expect } from 'vite-plus/test';
import { buildAuthConfigCode } from '../../../runtime/auth/generator.js';
import type { AuthConfig } from '../../../runtime/auth/types.js';

function generatedCode(config: AuthConfig): string {
	return buildAuthConfigCode(config);
}

describe('Closed auth (PR 4)', () => {
	it('passes disableSignUp through to Better Auth', async () => {
		const code = await generatedCode({ emailAndPassword: { enabled: true, disableSignUp: true } });
		expect(code).toContain('disableSignUp: true');
	});

	it('omits disableSignUp when not configured', async () => {
		const code = await generatedCode({ emailAndPassword: { enabled: true } });
		expect(code).not.toContain('disableSignUp');
	});

	it('emits a configured cookie prefix', async () => {
		const code = await generatedCode({ advanced: { cookiePrefix: 'mc-admin' } });
		expect(code).toContain("cookiePrefix: 'mc-admin'");
	});

	it('passes through Better Auth 1.7 advanced options', async () => {
		const code = await generatedCode({
			advanced: {
				useSecureCookies: false,
				trustedProxyHeaders: true,
				database: { joins: true, validateSchema: false }
			}
		});
		expect(code).toContain('useSecureCookies: false');
		expect(code).toContain('trustedProxyHeaders: true');
		expect(code).toContain('joins: true');
		expect(code).toContain('validateSchema: false');
	});

	it('emits fire-and-forget Better Auth sendResetPassword with destructured user and url', async () => {
		const code = await generatedCode({
			emailAndPassword: { enabled: true, sendResetPasswordEmail: true }
		});
		expect(code).toContain('sendResetPassword: async ({ user, url }, request)');
		expect(code).toContain("import('omni-svelte/mail')");
		expect(code).toContain('void sendResetPasswordEmail(user, url, request)');
		expect(code).not.toContain('sendResetPasswordEmail:');
	});

	it('emits fire-and-forget sendVerificationEmail under emailVerification', async () => {
		const code = await generatedCode({
			emailAndPassword: { enabled: true, sendVerificationEmail: true }
		});
		expect(code).toContain('emailVerification: {');
		expect(code).toContain('sendVerificationEmail: async ({ user, url }, request)');
		expect(code).toContain('void sendVerificationEmail(user, url, request)');
		const emailAndPasswordBlock = code.slice(
			code.indexOf('emailAndPassword: {'),
			code.indexOf('emailVerification: {')
		);
		expect(emailAndPasswordBlock).not.toContain('sendVerificationEmail');
	});
});

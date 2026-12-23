import { describe, it, expect } from 'vite-plus/test';
import { buildClientConfigCode } from '../../../runtime/auth/generator.js';

describe('generated Better Auth client plugins', () => {
	it('includes twoFactorClient when twoFactor is enabled on the server', () => {
		const code = buildClientConfigCode({ plugins: { twoFactor: true } });
		expect(code).toContain("import { twoFactorClient } from 'better-auth/client/plugins'");
		expect(code).toContain('plugins: [twoFactorClient()]');
	});

	it('passes only client-safe twoFactor options', () => {
		const code = buildClientConfigCode({
			plugins: {
				twoFactor: {
					twoFactorPage: '/verify-2fa',
					otpOptions: { sendOTP: () => {} }
				} as any
			}
		});
		expect(code).toContain('twoFactorClient({"twoFactorPage":"/verify-2fa"})');
		expect(code).not.toContain('sendOTP');
	});

	it('omits twoFactorClient when twoFactor is disabled', () => {
		const code = buildClientConfigCode({ plugins: { twoFactor: false } });
		expect(code).not.toContain('twoFactorClient');
		expect(code).not.toContain('plugins:');
	});

	it('maps other server plugins to their client counterparts', () => {
		const code = buildClientConfigCode({
			plugins: { twoFactor: true, username: true, admin: true, bearer: true }
		});
		expect(code).toContain('twoFactorClient, usernameClient, adminClient');
		expect(code).toContain('plugins: [twoFactorClient(), usernameClient(), adminClient()]');
		expect(code).not.toContain('bearerClient');
	});

	it('does not emit genericOAuthClient (removed in better-auth 1.7)', () => {
		const code = buildClientConfigCode({ plugins: { genericOAuth: { config: [] } } });
		expect(code).not.toContain('genericOAuthClient');
		expect(code).not.toContain('plugins:');
	});
});

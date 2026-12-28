import { describe, it, expect, beforeEach } from 'vite-plus/test';
import {
	configureMail,
	mail,
	send,
	defineMailable,
	getSentMessages,
	__resetMailForTests,
	sendResetPasswordEmail
} from '../../mail/index.js';
import { __resetQueueForTests, drainQueue, configureQueue } from '../../queue/index.js';

describe('mail', () => {
	beforeEach(() => {
		__resetMailForTests();
		__resetQueueForTests();
		configureQueue({ driver: 'memory' });
		configureMail({ provider: 'console', from: 'noreply@example.com' });
	});

	it('sends a simple message (zero config console)', async () => {
		await send({ to: 'a@example.com', subject: 'Hi', text: 'Hello' });
		expect(getSentMessages()).toHaveLength(1);
		expect(getSentMessages()[0].from).toBe('noreply@example.com');
	});

	it('supports builder API and mailable', async () => {
		const welcome = defineMailable<{ name: string; email: string }>({
			name: 'welcome',
			build: ({ name, email }) => ({ to: email, subject: `Welcome ${name}`, text: `Hi ${name}` })
		});

		await mail().send(welcome({ name: 'Mudia', email: 'm@example.com' }));
		expect(getSentMessages()[0].subject).toBe('Welcome Mudia');
		expect(getSentMessages()[0].to).toBe('m@example.com');
	});

	it('queues mail with later()', async () => {
		await mail().later({ to: 'a@example.com', subject: 'Later', text: 'hi' }, { delay: 0 });
		await drainQueue();
		expect(getSentMessages().length).toBeGreaterThan(0);
		expect(getSentMessages()[0].subject).toBe('Later');
	});

	it('auth helper sends without throwing', async () => {
		await sendResetPasswordEmail({ email: 'user@example.com' }, 'https://example.com/reset');
		expect(getSentMessages()[0].to).toBe('user@example.com');
		expect(getSentMessages()[0].subject).toContain('Reset');
	});
});

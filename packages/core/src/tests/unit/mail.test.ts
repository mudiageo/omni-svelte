import { describe, it, expect, beforeEach, afterEach, vi } from 'vite-plus/test';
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

	it('respects mailable queue and revives queued buffer attachments', async () => {
		const report = defineMailable<{ email: string }>({
			name: 'report',
			queue: 'mail',
			build: ({ email }) => ({
				to: email,
				subject: 'Report',
				text: 'hi',
				attachments: [{ filename: 'a.txt', content: Buffer.from('hello') }]
			})
		});

		await report.queue({ email: 'a@example.com' });
		await drainQueue();
		const msg = getSentMessages().at(-1)!;
		expect(msg.subject).toBe('Report');
		expect(String(msg.attachments?.[0].content)).toBe('hello');
	});

	it('auth helper sends without throwing', async () => {
		await sendResetPasswordEmail({ email: 'user@example.com' }, 'https://example.com/reset');
		expect(getSentMessages()[0].to).toBe('user@example.com');
		expect(getSentMessages()[0].subject).toContain('Reset');
	});
});

describe('mail providers', () => {
	beforeEach(() => {
		__resetMailForTests();
	});

	afterEach(() => {
		vi.restoreAllMocks();
		delete (globalThis as any).fetch;
	});

	it('posts to Resend, SendGrid, and Postmark with provider-specific payloads', async () => {
		const fetchMock = vi.fn(async () => ({ ok: true, status: 200, text: async () => '' }));
		(globalThis as any).fetch = fetchMock;

		configureMail({ provider: 'resend', from: 'App <hi@example.com>', apiKey: 're_test' });
		await send({ to: 'a@example.com', subject: 'Resend', text: 'Hello' });
		expect(fetchMock).toHaveBeenLastCalledWith(
			'https://api.resend.com/emails',
			expect.objectContaining({
				method: 'POST',
				headers: expect.objectContaining({ Authorization: 'Bearer re_test' })
			})
		);
		expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toMatchObject({
			from: 'App <hi@example.com>',
			to: ['a@example.com'],
			text: 'Hello'
		});

		configureMail({ provider: 'sendgrid', from: 'hi@example.com', apiKey: 'sg_test' });
		await send({ to: 'a@example.com', subject: 'SendGrid', html: '<p>Hi</p>' });
		expect(fetchMock.mock.calls[1][0]).toBe('https://api.sendgrid.com/v3/mail/send');
		expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toMatchObject({
			personalizations: [{ to: [{ email: 'a@example.com' }] }],
			from: { email: 'hi@example.com' },
			content: [{ type: 'text/html', value: '<p>Hi</p>' }]
		});

		configureMail({ provider: 'postmark', from: 'hi@example.com', apiKey: 'pm_test' });
		await send({ to: 'a@example.com', subject: 'Postmark', text: 'Hello' });
		expect(fetchMock.mock.calls[2][0]).toBe('https://api.postmarkapp.com/email');
		expect(fetchMock.mock.calls[2][1].headers['X-Postmark-Server-Token']).toBe('pm_test');
		expect(JSON.parse(fetchMock.mock.calls[2][1].body)).toMatchObject({
			From: 'hi@example.com',
			To: 'a@example.com',
			TextBody: 'Hello'
		});
	});

	it('throws descriptive errors when provider credentials or optional deps are missing', async () => {
		configureMail({ provider: 'resend' });
		await expect(send({ to: 'a@example.com', subject: 'x' })).rejects.toThrow(/RESEND_API_KEY/);

		configureMail({ provider: 'smtp', smtp: { host: 'localhost', port: 587 } });
		await expect(send({ to: 'a@example.com', subject: 'x' })).rejects.toThrow(/nodemailer/);

		configureMail({ provider: 'ses' });
		await expect(send({ to: 'a@example.com', subject: 'x' })).rejects.toThrow(/AWS_REGION/);
	});

	it('supports a custom mail driver', async () => {
		const custom = vi.fn();
		configureMail({ provider: 'console', driver: custom });
		await send({ to: 'a@example.com', subject: 'Custom', text: 'Hi' });
		expect(custom).toHaveBeenCalledTimes(1);
		expect(custom.mock.calls[0][0].subject).toBe('Custom');
	});
});

describe('mail (template)', () => {
	beforeEach(() => __resetMailForTests());
	it('interpolates {{ key }} placeholders', async () => {
		const { sendTemplate } = await import('../../mail/index.js');
		await sendTemplate({
			to: 'a@example.com',
			subject: 'Hi',
			template: '<p>Hello {{ name }} ({{name}})</p>',
			data: { name: 'Ada' }
		});
		const [msg] = getSentMessages();
		expect(msg.html).toContain('Hello Ada (Ada)');
	});

	it('escapes template values and rejects CRLF in headers', async () => {
		const { sendTemplate } = await import('../../mail/index.js');
		await sendTemplate({
			to: 'a@example.com',
			subject: 'Hi',
			template: '<p>{{name}}</p>',
			data: { name: '<b>Ada</b>' }
		});
		expect(getSentMessages().at(-1)?.html).toContain('&lt;b&gt;Ada&lt;/b&gt;');
		await expect(send({ to: 'a@example.com', subject: 'bad\nsubject', text: 'x' })).rejects.toThrow(
			/CRLF/
		);
	});

	it('does not retain messages when using a custom driver', async () => {
		const custom = vi.fn(async () => {});
		configureMail({ provider: 'console', driver: custom, from: 'noreply@example.com' });
		await send({ to: 'a@example.com', subject: 'No retain', text: 'x' });
		expect(custom).toHaveBeenCalledTimes(1);
		expect(getSentMessages()).toHaveLength(0);
	});
});

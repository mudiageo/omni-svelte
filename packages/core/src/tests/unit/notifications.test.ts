import { describe, it, expect, beforeEach, afterEach, vi } from 'vite-plus/test';
import {
	defineNotification,
	notify,
	notifications,
	markRead,
	markAllRead,
	__resetNotificationsForTests,
	getNotificationsSchemaSQL,
	createInMemoryPreferenceStore,
	getNotificationPreferencesSchemaSQL,
	twilioSms,
	vonageSms,
	slackWebhook,
	signedWebhook,
	fcmPush
} from '../../notifications/index.js';
import { __resetQueueForTests, drainQueue, configureQueue } from '../../queue/index.js';
import { __resetMailForTests, getSentMessages, configureMail } from '../../mail/index.js';

describe('notifications', () => {
	beforeEach(() => {
		__resetNotificationsForTests();
		__resetQueueForTests();
		__resetMailForTests();
		configureQueue({ driver: 'memory' });
		configureMail({ provider: 'console', from: 'noreply@example.com' });
	});

	it('delivers database notification and reads feed', async () => {
		const orderShipped = defineNotification<{ orderId: string }, { id: string; email: string }>({
			name: 'order-shipped',
			database: ({ data }) => ({
				title: `Order ${data.orderId} shipped`,
				actionUrl: `/orders/${data.orderId}`
			})
		});

		await notify({ id: 'u1', email: 'u@example.com' }, orderShipped({ orderId: 'o1' }));

		const feed = await notifications.for('u1').paginate({ page: 1, perPage: 10 });
		expect(feed.total).toBe(1);
		expect(feed.unreadCount).toBe(1);
		expect(feed.data[0].title).toBe('Order o1 shipped');

		await markRead(feed.data[0].id);
		expect(await notifications.for('u1').unreadCount()).toBe(0);
	});

	it('routes mail channel', async () => {
		const welcome = defineNotification<Record<string, never>, { id: string; email: string }>({
			name: 'welcome',
			via: () => ['mail'],
			mail: ({ user }) => ({ to: user.email, subject: 'Welcome', text: 'Hi' })
		});

		await notify({ id: 'u2', email: 'u2@example.com' }, welcome({}));
		expect(getSentMessages()).toHaveLength(1);
		expect(getSentMessages()[0].subject).toBe('Welcome');
	});

	it('queues later()', async () => {
		const n = defineNotification<Record<string, never>, { id: string }>({
			name: 'later',
			database: () => ({ title: 'Later' })
		});
		await notify.later({ id: 'u3' }, n({}), { delay: 10 });
		expect((await notifications.for('u3').get()).length).toBe(0);
		await new Promise((r) => setTimeout(r, 20));
		await drainQueue();
		expect((await notifications.for('u3').get()).length).toBe(1);
	});
});

describe('notifications (database storage & channels)', () => {
	beforeEach(() => {
		__resetNotificationsForTests();
		__resetQueueForTests();
		__resetMailForTests();
		configureQueue({ driver: 'memory' });
		configureMail({ provider: 'console', from: 'noreply@example.com' });
	});

	afterEach(() => __resetNotificationsForTests());

	it('persists and queries notifications via SQL database adapter', async () => {
		const { DatabaseSync } = await import('node:sqlite');
		const { configureNotifications } = await import('../../notifications/index.js');
		const sqlite = new DatabaseSync(':memory:');
		configureNotifications({
			storage: 'database',
			database: {
				async execute(sql: string) {
					if (/^(SELECT|UPDATE .* RETURNING)/i.test(sql.trim())) return sqlite.prepare(sql).all();
					sqlite.exec(sql);
					return [];
				}
			}
		});
		const alert = defineNotification<{ msg: string }, { id: string }>({
			name: 'alert',
			database: ({ data }) => ({ title: data.msg, metadata: { source: 'test' } })
		});
		await notify({ id: 'u1' }, alert({ msg: 'First' }));
		await notify({ id: 'u1' }, alert({ msg: 'Second' }));

		const page = await notifications.for('u1').paginate({ page: 1, perPage: 1 });
		expect(page.total).toBe(2);
		expect(page.data).toHaveLength(1);
		expect(page.lastPage).toBe(2);
		expect(page.unreadCount).toBe(2);

		const rows = sqlite.prepare('SELECT * FROM omni_notifications').all() as any[];
		expect(rows).toHaveLength(2);
		expect(JSON.parse(rows[0].metadata)).toEqual({ source: 'test' });

		await markRead(page.data[0].id);
		expect(await notifications.for('u1').unreadCount()).toBe(1);
		await markAllRead('u1');
		expect(await notifications.for('u1').unreadCount()).toBe(0);
		expect(
			(
				sqlite
					.prepare('SELECT read_at FROM omni_notifications WHERE read_at IS NULL')
					.all() as any[]
			).length
		).toBe(0);
		sqlite.close();
	});

	it('isolates channel errors and supports channel adapters', async () => {
		const { configureNotifications } = await import('../../notifications/index.js');
		const sms = vi.fn();
		configureNotifications({
			storage: 'memory',
			channels: {
				sms,
				webhook: async () => {
					throw new Error('webhook down');
				}
			}
		});
		const alert = defineNotification<Record<string, never>, { id: string; phone: string }>({
			name: 'alert',
			via: () => ['sms', 'webhook'],
			sms: ({ user }) => ({ to: user.phone, text: 'Hi' }),
			webhook: () => ({ url: 'https://example.test/hook' })
		});
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		await expect(notify({ id: 'u1', phone: '+123' }, alert({}))).resolves.toBeNull();
		expect(sms).toHaveBeenCalledWith({ to: '+123', text: 'Hi' });
		expect(warn).toHaveBeenCalled();
		warn.mockRestore();
	});
});

describe('notifications (routing & retries)', () => {
	beforeEach(() => {
		__resetNotificationsForTests();
		__resetQueueForTests();
		__resetMailForTests();
		configureQueue({ driver: 'memory' });
		configureMail({ provider: 'console', from: 'noreply@example.com' });
	});

	afterEach(() => {
		__resetNotificationsForTests();
		vi.restoreAllMocks();
	});

	it('supports per-user routing preferences', async () => {
		const { configureNotifications } = await import('../../notifications/index.js');
		const sms = vi.fn();
		configureNotifications({
			channels: { sms },
			routes: ({ user }) => (user.phone ? ['sms'] : [])
		});
		const alert = defineNotification<{ msg: string }, { id: string; phone?: string }>({
			name: 'alert',
			via: () => ['database', 'sms'],
			database: ({ data }) => ({ title: data.msg }),
			sms: ({ data }) => ({ to: '', text: data.msg })
		});
		expect(await notify({ id: 'u1' }, alert({ msg: 'A' }))).toBeNull();
		const rec = await notify({ id: 'u2', phone: '+1' }, alert({ msg: 'B' }));
		expect(rec).toBeNull();
		expect(sms).toHaveBeenCalledTimes(1);
	});

	it('retries failed channels via queue without duplicating delivered channels', async () => {
		const { configureNotifications } = await import('../../notifications/index.js');
		let attempts = 0;
		configureNotifications({
			attempts: 3,
			backoff: 5,
			channels: {
				sms: async () => {
					attempts++;
					if (attempts < 2) throw new Error('temporary outage');
				}
			}
		});
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		const alert = defineNotification<{ msg: string }, { id: string; phone: string }>({
			name: 'alert',
			via: () => ['database', 'sms'],
			database: ({ data }) => ({ title: data.msg }),
			sms: ({ user, data }) => ({ to: user.phone, text: data.msg })
		});
		const rec = await notify({ id: 'u1', phone: '+123' }, alert({ msg: 'Important' }));
		expect(rec?.title).toBe('Important');
		expect(attempts).toBe(2);
		expect(await notifications.for('u1').get()).toHaveLength(1);
		expect(warn).toHaveBeenCalledTimes(1);
	});

	it('delivers notify.later through the queue', async () => {
		const { configureNotifications } = await import('../../notifications/index.js');
		configureNotifications({});
		const alert = defineNotification<{ msg: string }, { id: string }>({
			name: 'alert',
			database: ({ data }) => ({ title: data.msg })
		});
		await notify.later({ id: 'u1' }, alert({ msg: 'Later' }), { delay: 10 });
		await new Promise((r) => setTimeout(r, 40));
		await drainQueue();
		expect((await notifications.for('u1').get()).map((n) => n.title)).toEqual(['Later']);
	});
});

describe('notifications (schema helpers)', () => {
	it('returns SQL to pre-create notifications table', () => {
		const stmts = getNotificationsSchemaSQL({ dialect: 'sqlite', table: 'alerts' });
		expect(stmts).toHaveLength(2);
		expect(stmts[0]).toContain('CREATE TABLE IF NOT EXISTS alerts');
		expect(stmts[0]).toContain('notifiable_id');
		expect(stmts[1]).toContain('alerts_notifiable_idx');
		expect(getNotificationsSchemaSQL({ dialect: 'mysql' })[0]).toContain(
			'VARCHAR(191) PRIMARY KEY'
		);
	});
});

describe('notifications (preferences)', () => {
	it('applies stored per-user preferences before delivery', async () => {
		const { configureNotifications } = await import('../../notifications/index.js');
		const sms = vi.fn();
		configureNotifications({
			channels: {
				sms: async (m) => sms(m)
			},
			preferences: createInMemoryPreferenceStore({
				u1: { disabled: ['sms'] },
				u2: { channels: { alert: ['sms'] } }
			})
		});

		const alert = defineNotification<{ msg: string }, { id: string; phone: string }>({
			name: 'alert',
			via: () => ['database', 'sms'],
			database: ({ data }) => ({ title: data.msg }),
			sms: ({ user, data }) => ({ to: user.phone, text: data.msg })
		});

		await notify({ id: 'u1', phone: '+1' }, alert({ msg: 'A' }));
		expect(sms).not.toHaveBeenCalled(); // disabled by preference

		await notify({ id: 'u2', phone: '+2' }, alert({ msg: 'B' }));
		expect(sms).toHaveBeenCalledTimes(1);
	});

	it('returns SQL for notification preference storage', () => {
		const stmts = getNotificationPreferencesSchemaSQL({ dialect: 'postgres', table: 'prefs' });
		expect(stmts[0]).toContain('CREATE TABLE IF NOT EXISTS prefs');
		expect(stmts[0]).toContain('preferences');
		expect(getNotificationPreferencesSchemaSQL({ dialect: 'mysql' })[0]).toContain(
			'VARCHAR(191) PRIMARY KEY'
		);
	});
});

describe('notifications (channel adapters)', () => {
	it('sends SMS via Twilio adapter', async () => {
		const calls: any[] = [];
		const send = twilioSms({
			accountSid: 'AC1',
			authToken: 'tok',
			from: '+1000',
			fetch: async (url: any, init: any) => {
				calls.push({ url, init });
				return new Response('{}', { status: 201 });
			}
		});
		await send({ to: '+2000', text: 'hello' });
		expect(calls[0].url).toContain('AC1/Messages.json');
		expect(calls[0].init.headers.Authorization).toMatch(/^Basic /);
		expect(String(calls[0].init.body)).toContain('To=%2B2000');
	});

	it('sends SMS via Vonage adapter and surfaces errors', async () => {
		const send = vonageSms({
			apiKey: 'k',
			apiSecret: 's',
			from: 'OMNI',
			fetch: async () =>
				new Response(JSON.stringify({ messages: [{ status: '0' }] }), { status: 200 })
		});
		await expect(send({ to: '123', text: 'hi' })).resolves.toBeUndefined();

		const bad = vonageSms({
			apiKey: 'k',
			apiSecret: 's',
			from: 'OMNI',
			fetch: async () =>
				new Response(JSON.stringify({ messages: [{ status: '2', 'error-text': 'bad' }] }), {
					status: 200
				})
		});
		await expect(bad({ to: '123', text: 'hi' })).rejects.toThrow(/Vonage error/);
	});

	it('posts slack webhook and signed webhook', async () => {
		const slackCalls: any[] = [];
		await slackWebhook({
			url: 'https://hooks.slack.test/a',
			fetch: async (u: any, i: any) => {
				slackCalls.push({ u, i });
				return new Response('ok');
			}
		})({ text: 'hi' });
		expect(slackCalls[0].u).toBe('https://hooks.slack.test/a');

		const wh: any[] = [];
		await signedWebhook({
			secret: 'sec',
			fetch: async (u: any, i: any) => {
				wh.push({ u, i });
				return new Response('ok');
			}
		})({ url: 'https://example.test/hook', payload: { a: 1 } });
		expect(wh[0].i.headers['x-omni-signature']).toMatch(/^[a-f0-9]{64}$/);
	});

	it('sends FCM push with access token', async () => {
		const calls: any[] = [];
		await fcmPush({
			projectId: 'proj',
			accessToken: async () => 'token-1',
			fetch: async (url: any, init: any) => {
				calls.push({ url, init });
				return new Response('{}', { status: 200 });
			}
		})({ token: 'devtok', title: 'Hi', body: 'Body' });
		expect(calls[0].url).toContain('/projects/proj/messages:send');
		expect(calls[0].init.headers.Authorization).toBe('Bearer token-1');
	});
});

describe('notifications (review fixes)', () => {
	beforeEach(() => {
		__resetNotificationsForTests();
		__resetQueueForTests();
		__resetMailForTests();
		configureQueue({ driver: 'memory' });
		configureMail({ provider: 'console', from: 'noreply@example.com' });
	});
	afterEach(() => {
		__resetNotificationsForTests();
		vi.restoreAllMocks();
		delete (globalThis as any).fetch;
	});

	it('skips missing handlers and supports default fetch channels', async () => {
		const { configureNotifications } = await import('../../notifications/index.js');
		const fetchMock = vi.fn(async () => ({ ok: true, status: 200 }));
		(globalThis as any).fetch = fetchMock;
		configureNotifications({ storage: 'memory' });
		const n = defineNotification<Record<string, never>, { id: string }>({
			name: 'hooked',
			via: () => ['webhook', 'slack', 'sms'],
			webhook: () => ({ url: 'https://example.test/hook', payload: { ok: true } }),
			slack: () => ({ webhookUrl: 'https://example.test/slack', text: 'hi' })
		});
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		await notify({ id: 'u1' }, n({}));
		expect(fetchMock).toHaveBeenCalledTimes(2);
		expect(warn).toHaveBeenCalled();
		warn.mockRestore();
	});

	it('pushAdapter delivers via webpush-style send', async () => {
		const { configureNotifications, pushAdapter } = await import('../../notifications/index.js');
		const send = vi.fn(async () => {});
		configureNotifications({ storage: 'memory', channels: { push: pushAdapter({ send } as any) } });
		const n = defineNotification<Record<string, never>, { id: string; pushToken: string }>({
			name: 'pushy',
			via: () => ['push'],
			push: ({ user }) => ({ token: user.pushToken, title: 'Hi', body: 'Body' })
		});
		await notify({ id: 'u1', pushToken: 'tok' }, n({}));
		expect(send).toHaveBeenCalledWith(
			expect.objectContaining({ token: 'tok', title: 'Hi', body: 'Body' })
		);
	});

	it('DB preference store reads/writes preferences', async () => {
		const { DatabaseSync } = await import('node:sqlite');
		const { DatabaseNotificationPreferenceStore } = await import('../../notifications/index.js');
		const sqlite = new DatabaseSync(':memory:');
		const store = new DatabaseNotificationPreferenceStore(
			{
				async execute(sql: string) {
					if (/^SELECT/i.test(sql.trim())) return sqlite.prepare(sql).all();
					sqlite.exec(sql);
					return [];
				}
			},
			'prefs'
		);
		expect(await store.get('u1')).toBeNull();
		await store.set('u1', { disabled: ['sms'], channels: { alert: ['mail'] } });
		expect(await store.get('u1')).toEqual({ disabled: ['sms'], channels: { alert: ['mail'] } });
		sqlite.close();
	});
	it('surfaces default webhook fetch failures and supports unread helpers', async () => {
		const { configureNotifications, NotificationDeliveryError } =
			await import('../../notifications/index.js');
		const fetchMock = vi.fn(async () => ({ ok: false, status: 500 }));
		(globalThis as any).fetch = fetchMock;
		configureNotifications({ storage: 'memory' });

		const bad = defineNotification<Record<string, never>, { id: string }>({
			name: 'bad-hook',
			via: () => ['webhook'],
			webhook: () => ({ url: 'https://example.test/hook', payload: { ok: true } })
		});
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		await expect(notify({ id: 'u1' }, bad({}))).resolves.toBeNull();
		expect(fetchMock).toHaveBeenCalled();
		expect(warn).toHaveBeenCalled();
		warn.mockRestore();

		const n = defineNotification<{ msg: string }, { id: string }>({
			name: 'db-note',
			database: ({ data }) => ({ title: data.msg })
		});
		await notify({ id: 'u2' }, n({ msg: 'A' }));
		await notify({ id: 'u2' }, n({ msg: 'B' }));
		const unread = notifications.for('u2').unread();
		expect((await unread.get()).length).toBe(2);
		expect(await unread.count()).toBe(2);
		await markAllRead('u2');
		expect(await unread.count()).toBe(0);

		const err = new NotificationDeliveryError(['mail']);
		expect(err.name).toBe('NotificationDeliveryError');
		expect(err.channels).toEqual(['mail']);
	});
	it('retries failed channels with DB storage and returns record', async () => {
		const { DatabaseSync } = await import('node:sqlite');
		const { configureNotifications } = await import('../../notifications/index.js');
		const sqlite = new DatabaseSync(':memory:');
		let attempts = 0;
		configureNotifications({
			storage: 'database',
			database: {
				async execute(sql: string) {
					if (/^(SELECT|UPDATE .* RETURNING)/i.test(sql.trim())) return sqlite.prepare(sql).all();
					sqlite.exec(sql);
					return [];
				}
			},
			attempts: 2,
			backoff: 0,
			channels: {
				sms: async () => {
					attempts++;
					if (attempts < 2) throw new Error('temporary');
				}
			}
		});
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		const n = defineNotification<{ msg: string }, { id: string; phone: string }>({
			name: 'db-retry',
			via: () => ['database', 'sms'],
			database: ({ data }) => ({ title: data.msg }),
			sms: ({ user, data }) => ({ to: user.phone, text: data.msg })
		});
		const rec = await notify({ id: 'u1', phone: '+1' }, n({ msg: 'Hi' }));
		expect(rec?.title).toBe('Hi');
		expect(attempts).toBe(2);
		expect((await notifications.for('u1').get()).length).toBe(1);
		warn.mockRestore();
		sqlite.close();
	});

	it('supports scope/meta/dedupe options and scoped reads', async () => {
		configureNotifications({ storage: 'memory' });
		const n = defineNotification<{ msg: string }>({
			name: 'scoped',
			database: ({ data, meta, scope }) => ({ title: data.msg, metadata: { meta, scope } as any })
		});

		const first = await notify({ id: 'u1' } as any, n({ msg: 'hi' } as any), {
			id: 'n1',
			dedupeKey: 'd1',
			meta: { requestId: 'r1' },
			scope: { tenantId: 't1' }
		});
		const dup = await notify({ id: 'u1' } as any, n({ msg: 'hi again' } as any), {
			dedupeKey: 'd1',
			scope: { tenantId: 't1' }
		});
		expect(dup?.id).toBe(first?.id);

		const t1 = await notifications.for('u1', { tenantId: 't1' }).get();
		const t2 = await notifications.for('u1', { tenantId: 't2' }).get();
		expect(t1.length).toBe(1);
		expect(t2.length).toBe(0);
		expect((t1[0] as any).meta.requestId).toBe('r1');
	});
});

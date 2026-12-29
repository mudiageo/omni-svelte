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
	getNotificationPreferencesSchemaSQL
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

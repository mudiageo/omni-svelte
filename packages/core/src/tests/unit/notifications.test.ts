import { describe, it, expect, beforeEach } from 'vite-plus/test';
import {
	defineNotification,
	notify,
	notifications,
	markRead,
	markAllRead,
	__resetNotificationsForTests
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
		const welcome = defineNotification<{}, { id: string; email: string }>({
			name: 'welcome',
			via: () => ['mail'],
			mail: ({ user }) => ({ to: user.email, subject: 'Welcome', text: 'Hi' })
		});

		await notify({ id: 'u2', email: 'u2@example.com' }, welcome({}));
		expect(getSentMessages()).toHaveLength(1);
		expect(getSentMessages()[0].subject).toBe('Welcome');
	});

	it('queues later()', async () => {
		const n = defineNotification<{}, { id: string }>({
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

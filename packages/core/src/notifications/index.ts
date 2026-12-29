import { defineJob } from '../queue/index.js';
import { send as sendMail } from '../mail/index.js';
import { NotificationDatabaseStore } from './database-store.js';
import type { NotificationDatabaseAdapter } from './database-store.js';

/**
 * Omni Notifications - functional, zero-config.
 * Default channel: database (in-memory). Mail channel uses omni-svelte/mail.
 */

export type NotificationChannel = 'database' | 'mail' | 'sms' | 'push' | 'slack' | 'webhook';

export interface DatabaseNotificationData {
	type?: string;
	title?: string;
	body?: string;
	actionUrl?: string;
	metadata?: Record<string, any>;
}

export interface NotificationRecord extends DatabaseNotificationData {
	id: string;
	type: string;
	notifiableId: string;
	channels: NotificationChannel[];
	readAt?: Date;
	createdAt: Date;
}

export interface NotificationContext<TInput, TUser> {
	data: TInput;
	user: TUser;
}

export interface NotificationDef<TInput = void, TUser = any> {
	name: string;
	via?: (user: TUser, data: TInput) => NotificationChannel[];
	database?: (
		ctx: NotificationContext<TInput, TUser>
	) => DatabaseNotificationData | Promise<DatabaseNotificationData>;
	mail?: (
		ctx: NotificationContext<TInput, TUser>
	) => { to?: string; subject: string; html?: string; text?: string } | Promise<any>;
	sms?: (ctx: NotificationContext<TInput, TUser>) => { to?: string; text: string } | Promise<any>;
	push?: (
		ctx: NotificationContext<TInput, TUser>
	) => { token?: string; title: string; body?: string; data?: Record<string, any> } | Promise<any>;
	slack?: (
		ctx: NotificationContext<TInput, TUser>
	) => { webhookUrl?: string; text: string } | Promise<any>;
	webhook?: (
		ctx: NotificationContext<TInput, TUser>
	) => { url: string; payload?: any; headers?: Record<string, string> } | Promise<any>;
}

export interface BuiltNotification<TUser = any> {
	__notification: true;
	name: string;
	run: (user: TUser) => Promise<NotificationRecord | null>;
}

export interface NotificationBuilder<TInput = void, TUser = any> {
	(input: TInput): BuiltNotification<TUser>;
	def: NotificationDef<TInput, TUser>;
}

export interface NotificationChannelAdapters {
	sms?: (message: { to: string; text: string }) => Promise<void> | void;
	push?: (message: {
		token?: string;
		title: string;
		body?: string;
		data?: Record<string, any>;
	}) => Promise<void> | void;
	webhook?: (message: {
		url: string;
		payload?: any;
		headers?: Record<string, string>;
	}) => Promise<void> | void;
	slack?: (message: { webhookUrl?: string; text: string }) => Promise<void> | void;
}

export interface NotificationConfig {
	storage?: 'memory' | 'database';
	database?: NotificationDatabaseAdapter;
	table?: string;
	channels?: NotificationChannelAdapters;
}

let notificationConfig: NotificationConfig = { storage: 'memory' };
let dbStore: NotificationDatabaseStore | null = null;
const store: NotificationRecord[] = [];

export function configureNotifications(next: NotificationConfig): void {
	notificationConfig = { ...notificationConfig, ...next };
	dbStore =
		notificationConfig.storage === 'database' && notificationConfig.database
			? new NotificationDatabaseStore(notificationConfig.database, notificationConfig.table)
			: null;
}

function makeId() {
	return crypto.randomUUID();
}

function getNotifiableId(user: any): string {
	return String(user?.id ?? user?.notifiableId ?? user?.email ?? 'unknown');
}

function syncCache(record: NotificationRecord) {
	store.unshift(record);
}

export function defineNotification<TInput = void, TUser = any>(
	def: NotificationDef<TInput, TUser>
): NotificationBuilder<TInput, TUser> {
	if (!def?.name) throw new Error('defineNotification: name is required');
	const builder = ((input: TInput) => ({
		__notification: true as const,
		name: def.name,
		run: (user: TUser) => deliverNotification(def, input, user)
	})) as NotificationBuilder<TInput, TUser>;
	builder.def = def;
	return builder;
}

async function isolate(channel: string, fn: () => Promise<void>): Promise<void> {
	try {
		await fn();
	} catch (error) {
		console.warn(`[omni:notification] ${channel} channel failed:`, error);
	}
}

async function deliverNotification<TInput, TUser>(
	def: NotificationDef<TInput, TUser>,
	input: TInput,
	user: TUser
): Promise<NotificationRecord | null> {
	const via = (def.via ? def.via(user, input) : ['database']).filter(
		Boolean
	) as NotificationChannel[];
	let record: NotificationRecord | null = null;
	const adapters = notificationConfig.channels ?? {};

	if (via.includes('database')) {
		const data = def.database
			? await def.database({ data: input, user })
			: { title: def.name, type: def.name };
		record = {
			id: makeId(),
			type: data.type ?? def.name,
			notifiableId: getNotifiableId(user),
			channels: via,
			title: data.title,
			body: data.body,
			actionUrl: data.actionUrl,
			metadata: data.metadata,
			createdAt: new Date()
		};
		if (dbStore) await dbStore.save(record);
		syncCache(record);
	}

	const tasks: Array<Promise<void>> = [];
	if (via.includes('mail') && def.mail) {
		tasks.push(
			isolate('mail', async () => {
				const msg = await def.mail!({ data: input, user });
				const to = msg.to ?? (user as any)?.email;
				if (to) await sendMail({ to, subject: msg.subject, html: msg.html, text: msg.text });
			})
		);
	}
	if (via.includes('sms') && def.sms) {
		tasks.push(
			isolate('sms', async () => {
				const msg = await def.sms!({ data: input, user });
				const to = msg.to ?? (user as any)?.phone ?? 'unknown';
				if (adapters.sms) await adapters.sms({ to, text: msg.text });
				else console.log(`[omni:sms] to=${to} ${msg.text}`);
			})
		);
	}
	if (via.includes('push') && def.push) {
		tasks.push(
			isolate('push', async () => {
				const msg = await def.push!({ data: input, user });
				if (adapters.push) await adapters.push(msg);
				else console.log(`[omni:push] ${msg.title}${msg.body ? ` - ${msg.body}` : ''}`);
			})
		);
	}
	if (via.includes('slack') && def.slack) {
		tasks.push(
			isolate('slack', async () => {
				const msg = await def.slack!({ data: input, user });
				if (adapters.slack) await adapters.slack(msg);
				else if (msg.webhookUrl) {
					await fetch(msg.webhookUrl, {
						method: 'POST',
						headers: { 'content-type': 'application/json' },
						body: JSON.stringify({ text: msg.text })
					});
				} else console.log(`[omni:slack] ${msg.text}`);
			})
		);
	}
	if (via.includes('webhook') && def.webhook) {
		tasks.push(
			isolate('webhook', async () => {
				const msg = await def.webhook!({ data: input, user });
				if (adapters.webhook) await adapters.webhook(msg);
				else {
					await fetch(msg.url, {
						method: 'POST',
						headers: { 'content-type': 'application/json', ...(msg.headers ?? {}) },
						body: JSON.stringify(msg.payload ?? {})
					});
				}
			})
		);
	}
	await Promise.all(tasks);
	return record;
}

let laterJob: ReturnType<typeof defineJob<any, void>> | null = null;
function getLaterJob() {
	if (!laterJob) {
		laterJob = defineJob({
			name: '__notification_later__',
			async handle({ data }) {
				const payload = data as { notification: BuiltNotification<any>; user: any };
				await payload.notification.run(payload.user);
			}
		});
	}
	return laterJob;
}

export async function notify<TUser>(
	user: TUser,
	notification: BuiltNotification<TUser>
): Promise<NotificationRecord | null> {
	return notification.run(user);
}

notify.later = async <TUser>(
	user: TUser,
	notification: BuiltNotification<TUser>,
	options?: { delay?: string | number; queue?: string }
) => {
	await getLaterJob().dispatch({ notification, user } as any, options);
};

export function notificationsFor(userId: string) {
	const id = String(userId);
	const items = () => store.filter((n) => n.notifiableId === id);
	return {
		async get() {
			if (dbStore) return (await dbStore.list(id, {})).data;
			return items();
		},
		unread() {
			return {
				async get() {
					if (dbStore) return (await dbStore.list(id, { unreadOnly: true, perPage: 1000 })).data;
					return items().filter((n) => !n.readAt);
				},
				async count() {
					if (dbStore) return (await dbStore.list(id, { unreadOnly: true })).total;
					return items().filter((n) => !n.readAt).length;
				}
			};
		},
		async unreadCount() {
			if (dbStore) return (await dbStore.list(id, { unreadOnly: true })).total;
			return items().filter((n) => !n.readAt).length;
		},
		async paginate({ page = 1, perPage = 20 } = {}) {
			if (dbStore) return dbStore.list(id, { page, perPage });
			const all = items();
			const total = all.length;
			const start = (page - 1) * perPage;
			const data = all.slice(start, start + perPage);
			return {
				data,
				total,
				unreadCount: all.filter((n) => !n.readAt).length,
				page,
				perPage,
				lastPage: Math.max(1, Math.ceil(total / perPage))
			};
		}
	};
}

export const notifications = {
	for: notificationsFor
};

export async function markRead(notificationId: string): Promise<void> {
	if (dbStore) {
		await dbStore.markRead(notificationId);
		const idx = store.findIndex((n) => n.id === notificationId);
		if (idx >= 0) store[idx] = { ...store[idx], readAt: new Date() };
		return;
	}
	const n = store.find((x) => x.id === notificationId);
	if (n && !n.readAt) n.readAt = new Date();
}

export async function markAllRead(userId: string): Promise<void> {
	const id = String(userId);
	if (dbStore) {
		await dbStore.markAllRead(id);
		const now = new Date();
		for (const n of store) if (n.notifiableId === id && !n.readAt) n.readAt = now;
		return;
	}
	for (const n of store) if (n.notifiableId === id && !n.readAt) n.readAt = new Date();
}

export function getNotificationStore(): readonly NotificationRecord[] {
	return store;
}

export function __resetNotificationsForTests(): void {
	store.length = 0;
	laterJob = null;
	notificationConfig = { storage: 'memory' };
	dbStore = null;
}

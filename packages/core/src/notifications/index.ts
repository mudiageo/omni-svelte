import { defineJob } from '../queue/index.js';
import { send as sendMail } from '../mail/index.js';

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

type NotificationStorage = 'memory' | 'database';
let notificationConfig: { storage: NotificationStorage; database?: any } = { storage: 'memory' };
type NotificationStorage = 'memory' | 'database';
let notificationConfig: { storage: NotificationStorage; database?: any } = { storage: 'memory' };
const store: NotificationRecord[] = [];
export function configureNotifications(next: { storage?: NotificationStorage; database?: any }) {
	notificationConfig = { ...notificationConfig, ...next };
}

export function configureNotifications(next: { storage?: NotificationStorage; database?: any }) {
	notificationConfig = { ...notificationConfig, ...next };
}

function makeId() {
	return crypto.randomUUID();
}

function getNotifiableId(user: any): string {
	return String(user?.id ?? user?.notifiableId ?? user?.email ?? 'unknown');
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

async function deliverNotification<TInput, TUser>(
	def: NotificationDef<TInput, TUser>,
	input: TInput,
	user: TUser
): Promise<NotificationRecord | null> {
	const via = (def.via ? def.via(user, input) : ['database']).filter(
		Boolean
	) as NotificationChannel[];
	let record: NotificationRecord | null = null;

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
		store.unshift(record);
	}

	if (via.includes('mail') && def.mail) {
		const msg = await def.mail({ data: input, user });
		const to = msg.to ?? (user as any)?.email;
		if (to) await sendMail({ to, subject: msg.subject, html: msg.html, text: msg.text });
	}
	if (via.includes('sms') && def.sms) {
		const msg = await def.sms({ data: input, user });
		console.log(`[omni:sms] to=${msg.to ?? (user as any)?.phone ?? 'unknown'} ${msg.text}`);
	}
	if (via.includes('push') && def.push) {
		const msg = await def.push({ data: input, user });
		console.log(`[omni:push] ${msg.title}${msg.body ? ` - ${msg.body}` : ''}`);
	}
	if (via.includes('slack') && def.slack) {
		const msg = await def.slack({ data: input, user });
		if (msg.webhookUrl) {
			await fetch(msg.webhookUrl, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ text: msg.text })
			}).catch((e) => console.warn('[omni:slack] failed', e));
		} else {
			console.log(`[omni:slack] ${msg.text}`);
		}
	}
	if (via.includes('webhook') && def.webhook) {
		const msg = await def.webhook({ data: input, user });
		await fetch(msg.url, {
			method: 'POST',
			headers: { 'content-type': 'application/json', ...(msg.headers ?? {}) },
			body: JSON.stringify(msg.payload ?? {})
		}).catch((e) => console.warn('[omni:webhook] failed', e));
	}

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
	const items = () => store.filter((n) => n.notifiableId === String(userId));
	return {
		async get() {
			return items();
		},
		unread() {
			return {
				async get() {
					return items().filter((n) => !n.readAt);
				},
				async count() {
					return items().filter((n) => !n.readAt).length;
				}
			};
		},
		async unreadCount() {
			return items().filter((n) => !n.readAt).length;
		},
		async paginate({ page = 1, perPage = 20 } = {}) {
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
	const n = store.find((x) => x.id === notificationId);
	if (n && !n.readAt) n.readAt = new Date();
}

export async function markAllRead(userId: string): Promise<void> {
	for (const n of store) if (n.notifiableId === String(userId) && !n.readAt) n.readAt = new Date();
}

export function getNotificationStore(): readonly NotificationRecord[] {
	return store;
}

export function __resetNotificationsForTests(): void {
	store.length = 0;
	laterJob = null;
}

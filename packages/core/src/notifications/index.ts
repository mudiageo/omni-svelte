import { defineJob, getJob } from '../queue/index.js';
import { send as sendMail } from '../mail/index.js';
import { NotificationDatabaseStore } from './database-store.js';
import type { NotificationDatabaseAdapter } from './database-store.js';
import type { NotificationPreference, NotificationPreferenceStore } from './preferences.js';

export { getNotificationsSchemaSQL, NOTIFICATIONS_TABLE } from './schema.js';
export type { NotificationSchemaDialect, NotificationSchemaOptions } from './schema.js';
export type { NotificationDatabaseAdapter } from './database-store.js';
export {
	twilioSms,
	vonageSms,
	slackWebhook,
	signedWebhook,
	pushAdapter,
	fcmPush
} from './channels.js';
export type {
	TwilioSmsConfig,
	VonageSmsConfig,
	SlackWebhookConfig,
	SignedWebhookConfig,
	WebPushConfig,
	FcmPushConfig
} from './channels.js';

export {
	getNotificationPreferencesSchemaSQL,
	NOTIFICATION_PREFERENCES_TABLE,
	DatabaseNotificationPreferenceStore,
	createInMemoryPreferenceStore
} from './preferences.js';
export type {
	NotificationPreference,
	NotificationPreferenceStore,
	NotificationPreferenceDialect,
	NotificationPreferencesSchemaOptions,
	NotificationPreferenceDatabaseAdapter
} from './preferences.js';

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

export interface NotificationScope {
	tenantId?: string;
	orgId?: string;
	[key: string]: unknown;
}

export interface NotificationRecord extends DatabaseNotificationData {
	id: string;
	type: string;
	notifiableId: string;
	channels: NotificationChannel[];
	readAt?: Date;
	createdAt: Date;
	meta?: Record<string, unknown>;
	scope?: NotificationScope;
	dedupeKey?: string;
}

export interface NotificationContext<TInput, TUser> {
	data: TInput;
	user: TUser;
	meta?: Record<string, unknown>;
	scope?: NotificationScope;
}

export interface NotificationDef<TInput = void, TUser = any> {
	name: string;
	via?: (user: TUser, data: TInput) => NotificationChannel[];
	database?: (
		ctx: NotificationContext<TInput, TUser>
	) => DatabaseNotificationData | Promise<DatabaseNotificationData>;
	mail?: (
		ctx: NotificationContext<TInput, TUser>
	) =>
		| { to?: string; subject: string; html?: string; text?: string }
		| Promise<{ to?: string; subject: string; html?: string; text?: string }>;
	sms?: (
		ctx: NotificationContext<TInput, TUser>
	) => { to?: string; text: string } | Promise<{ to?: string; text: string }>;
	push?: (
		ctx: NotificationContext<TInput, TUser>
	) =>
		| { token?: string; title: string; body?: string; data?: Record<string, any> }
		| Promise<{ token?: string; title: string; body?: string; data?: Record<string, any> }>;
	slack?: (
		ctx: NotificationContext<TInput, TUser>
	) => { webhookUrl?: string; text: string } | Promise<{ webhookUrl?: string; text: string }>;
	webhook?: (
		ctx: NotificationContext<TInput, TUser>
	) =>
		| { url: string; payload?: unknown; headers?: Record<string, string> }
		| Promise<{ url: string; payload?: unknown; headers?: Record<string, string> }>;
}

export interface BuiltNotification<TUser = any, TInput = unknown> {
	__notification: true;
	name: string;
	input: TInput;
	run: (user: TUser) => Promise<NotificationRecord | null>;
}

export interface NotificationBuilder<TInput = void, TUser = any> {
	(input: TInput): BuiltNotification<TUser, TInput>;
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

export interface NotificationStoreAdapter {
	save(record: NotificationRecord, options?: { db?: any }): Promise<void> | void;
	get(id: string): Promise<NotificationRecord | null> | NotificationRecord | null;
	list(
		notifiableId: string,
		opts?: { unreadOnly?: boolean; page?: number; perPage?: number; scope?: NotificationScope }
	): Promise<{
		data: NotificationRecord[];
		unreadCount: number;
		total: number;
		page: number;
		perPage: number;
		lastPage?: number;
	}>;
	markRead(id: string, opts?: { scope?: NotificationScope }): Promise<void> | void;
	markAllRead(notifiableId: string, opts?: { scope?: NotificationScope }): Promise<void> | void;
	findByDedupeKey?(
		dedupeKey: string,
		opts?: { scope?: NotificationScope; notifiableId?: string }
	): Promise<NotificationRecord | null> | NotificationRecord | null;
}

export interface NotificationConfig {
	storage?: 'memory' | 'database';
	database?: NotificationDatabaseAdapter;
	table?: string;
	dialect?: import('./schema.js').NotificationSchemaDialect;
	/** Custom notification store adapter (overrides built-in memory/SQL store). */
	store?: NotificationStoreAdapter;
	channels?: NotificationChannelAdapters;
	/** Per-user notification preferences (disable channels / per-notification overrides). */
	preferences?: NotificationPreferenceStore;
	/** Override channel routing per user/notification; return [] to suppress delivery. */
	routes?: (ctx: {
		user: any;
		name: string;
		data: any;
		via: NotificationChannel[];
		preference?: NotificationPreference | null;
	}) => NotificationChannel[] | Promise<NotificationChannel[]>;
	/** Total delivery attempts when a channel fails (default 1 = no retries). */
	attempts?: number;
	/** Delay between delivery retries in ms or a duration string (default 1000ms). */
	backoff?: number | string;
	/** Queue name for retry/later delivery jobs. */
	queue?: string;
}

export class NotificationDeliveryError extends Error {
	constructor(
		public readonly channels: NotificationChannel[],
		message?: string
	) {
		super(message ?? `Notification delivery failed for channels: ${channels.join(', ')}`);
		this.name = 'NotificationDeliveryError';
	}
}

let notificationConfig: NotificationConfig = { storage: 'memory' };
let dbStore: NotificationDatabaseStore | null = null;
let customStore: NotificationStoreAdapter | null = null;
const store: NotificationRecord[] = [];
const recentById = new Map<string, NotificationRecord>();
const deliveredChannels = new Map<string, { channels: Set<NotificationChannel>; at: number }>();
const notificationDefs = new Map<string, NotificationDef<any, any>>();

function gcDeliveredChannels(now = Date.now()) {
	// best-effort cleanup for exhausted/retried deliveries; prevents unbounded growth
	for (const [id, entry] of deliveredChannels) {
		if (now - entry.at > 60 * 60 * 1000) deliveredChannels.delete(id);
	}
	while (deliveredChannels.size > 2000) {
		const first = deliveredChannels.keys().next().value;
		if (!first) break;
		deliveredChannels.delete(first);
	}
}

export function configureNotifications(next: NotificationConfig): void {
	notificationConfig = { ...notificationConfig, ...next };
	customStore = notificationConfig.store ?? null;
	dbStore =
		!customStore && notificationConfig.storage === 'database' && notificationConfig.database
			? new NotificationDatabaseStore(
					notificationConfig.database,
					notificationConfig.table,
					notificationConfig.dialect
				)
			: null;
}

function activeStore(): NotificationStoreAdapter | null {
	return customStore ?? (dbStore as any);
}

function makeId() {
	return crypto.randomUUID();
}

function getNotifiableId(user: any): string {
	return String(user?.id ?? user?.notifiableId ?? user?.email ?? 'unknown');
}

function syncCache(record: NotificationRecord) {
	recentById.set(record.id, record);
	if (recentById.size > 2000) {
		const first = recentById.keys().next().value;
		if (first) recentById.delete(first);
	}
	if (activeStore()) return; // DB/store is source of truth
	const idx = store.findIndex((r) => r.id === record.id);
	if (idx >= 0) store[idx] = record;
	else store.unshift(record);
	if (store.length > 1000) store.length = 1000;
}

export function defineNotification<TInput = void, TUser = any>(
	def: NotificationDef<TInput, TUser>
): NotificationBuilder<TInput, TUser> {
	if (!def?.name) throw new Error('defineNotification: name is required');
	notificationDefs.set(def.name, def);
	const builder = ((input: TInput) => ({
		__notification: true as const,
		name: def.name,
		input,
		run: (user: TUser) => deliverNotification(def, input, user)
	})) as NotificationBuilder<TInput, TUser>;
	builder.def = def;
	return builder;
}

async function isolate(channel: string, fn: () => Promise<void>): Promise<boolean> {
	try {
		await fn();
		return true;
	} catch (error) {
		console.warn(`[omni:notification] ${channel} channel failed:`, error);
		return false;
	}
}

async function deliverNotification<TInput, TUser>(
	def: NotificationDef<TInput, TUser>,
	input: TInput,
	user: TUser,
	opts: {
		notificationId?: string;
		skipChannels?: Set<NotificationChannel>;
		throwOnFailure?: boolean;
		meta?: Record<string, unknown>;
		scope?: NotificationScope;
		db?: any;
		tx?: any;
		dedupeKey?: string;
	} = {}
): Promise<NotificationRecord | null> {
	const dedupeKey = opts.dedupeKey;
	if (dedupeKey) {
		const as = activeStore();
		if (as?.findByDedupeKey) {
			const existing = await as.findByDedupeKey(dedupeKey, {
				scope: opts.scope,
				notifiableId: getNotifiableId(user)
			});
			if (existing) return existing;
		}
		const existingMem = store.find(
			(n) =>
				(n as any).dedupeKey === dedupeKey &&
				(!opts.scope?.tenantId || n.scope?.tenantId === opts.scope.tenantId) &&
				(!opts.scope?.orgId || n.scope?.orgId === opts.scope.orgId)
		);
		if (existingMem) return existingMem;
	}
	let baseVia = (def.via ? def.via(user, input) : ['database']).filter(
		Boolean
	) as NotificationChannel[];
	const pref = notificationConfig.preferences
		? await notificationConfig.preferences.get(getNotifiableId(user))
		: null;
	if (pref?.channels?.[def.name]) {
		baseVia = pref.channels[def.name].filter(Boolean) as NotificationChannel[];
	}
	if (pref?.disabled?.length) {
		const disabled = new Set(pref.disabled);
		baseVia = baseVia.filter((c) => !disabled.has(c));
	}
	if (notificationConfig.routes) {
		baseVia = (await notificationConfig.routes({
			user,
			name: def.name,
			data: input,
			via: baseVia,
			preference: pref
		})) as NotificationChannel[];
	}
	const via = baseVia.filter((c) => !opts.skipChannels?.has(c));
	const notificationId = opts.notificationId ?? makeId();
	const succeeded = opts.skipChannels ? new Set(opts.skipChannels) : new Set<NotificationChannel>();
	let record: NotificationRecord | null = null;
	const adapters = notificationConfig.channels ?? {};

	if (via.includes('database')) {
		const data = def.database
			? await def.database({ data: input, user, meta: opts.meta, scope: opts.scope })
			: { title: def.name, type: def.name };
		record = {
			id: notificationId,
			type: data.type ?? def.name,
			notifiableId: getNotifiableId(user),
			channels: via,
			title: data.title,
			body: data.body,
			actionUrl: data.actionUrl,
			metadata: data.metadata,
			createdAt: new Date(),
			...(opts.meta ? { meta: opts.meta } : {}),
			...(opts.scope ? { scope: opts.scope } : {}),
			...(dedupeKey ? ({ dedupeKey } as any) : {})
		};
		const as = activeStore();
		if (as) await as.save(record, { db: opts.tx ?? opts.db });
		syncCache(record);
		succeeded.add('database');
	}

	const tasks: Array<Promise<void>> = [];

	if (via.includes('mail')) {
		if (!def.mail) {
			console.warn(`[omni:notification] '${def.name}' has no mail handler; skipping mail channel`);
			succeeded.add('mail');
		} else {
			tasks.push(
				isolate('mail', async () => {
					const msg = await def.mail!({ data: input, user, meta: opts.meta, scope: opts.scope });
					const to = msg.to ?? (user as any)?.email;
					if (!to) throw new Error(`[omni:notification] '${def.name}' mail missing recipient`);
					await sendMail({ to, subject: msg.subject, html: msg.html, text: msg.text });
				}).then((ok) => {
					if (ok) succeeded.add('mail');
				})
			);
		}
	}
	if (via.includes('sms')) {
		if (!def.sms) {
			console.warn(`[omni:notification] '${def.name}' has no sms handler; skipping sms channel`);
			succeeded.add('sms');
		} else {
			tasks.push(
				isolate('sms', async () => {
					const msg = await def.sms!({ data: input, user, meta: opts.meta, scope: opts.scope });
					const to = msg.to ?? (user as any)?.phone ?? 'unknown';
					if (adapters.sms) await adapters.sms({ to, text: msg.text });
					else console.log(`[omni:sms] to=${to} ${msg.text}`);
				}).then((ok) => {
					if (ok) succeeded.add('sms');
				})
			);
		}
	}
	if (via.includes('push')) {
		if (!def.push) {
			console.warn(`[omni:notification] '${def.name}' has no push handler; skipping push channel`);
			succeeded.add('push');
		} else {
			tasks.push(
				isolate('push', async () => {
					const msg = await def.push!({ data: input, user, meta: opts.meta, scope: opts.scope });
					if (adapters.push) await adapters.push(msg);
					else console.log(`[omni:push] ${msg.title}${msg.body ? ` - ${msg.body}` : ''}`);
				}).then((ok) => {
					if (ok) succeeded.add('push');
				})
			);
		}
	}
	if (via.includes('slack')) {
		if (!def.slack) {
			console.warn(
				`[omni:notification] '${def.name}' has no slack handler; skipping slack channel`
			);
			succeeded.add('slack');
		} else {
			tasks.push(
				isolate('slack', async () => {
					const msg = await def.slack!({ data: input, user, meta: opts.meta, scope: opts.scope });
					if (adapters.slack) {
						await adapters.slack(msg);
						return;
					}
					if (msg.webhookUrl) {
						const res = await fetch(msg.webhookUrl, {
							method: 'POST',
							headers: { 'content-type': 'application/json' },
							body: JSON.stringify({ text: msg.text })
						});
						if (!res.ok) throw new Error(`[omni:notification:slack] failed (${res.status})`);
						return;
					}
					console.log(`[omni:slack] ${msg.text}`);
				}).then((ok) => {
					if (ok) succeeded.add('slack');
				})
			);
		}
	}
	if (via.includes('webhook')) {
		if (!def.webhook) {
			console.warn(
				`[omni:notification] '${def.name}' has no webhook handler; skipping webhook channel`
			);
			succeeded.add('webhook');
		} else {
			tasks.push(
				isolate('webhook', async () => {
					const msg = await def.webhook!({ data: input, user, meta: opts.meta, scope: opts.scope });
					if (adapters.webhook) {
						await adapters.webhook(msg);
						return;
					}
					const res = await fetch(msg.url, {
						method: 'POST',
						headers: { 'content-type': 'application/json', ...(msg.headers ?? {}) },
						body: JSON.stringify(msg.payload ?? {})
					});
					if (!res.ok) throw new Error(`[omni:notification:webhook] failed (${res.status})`);
				}).then((ok) => {
					if (ok) succeeded.add('webhook');
				})
			);
		}
	}
	await Promise.all(tasks);
	const failed = baseVia.filter((c) => !succeeded.has(c));
	if (failed.length && opts.throwOnFailure) {
		deliveredChannels.set(notificationId, { channels: succeeded, at: Date.now() });
		gcDeliveredChannels();
		throw new NotificationDeliveryError(failed);
	}
	deliveredChannels.delete(notificationId);
	gcDeliveredChannels();
	return record;
}

interface DeliveryPayload {
	name: string;
	input: any;
	user: any;
	notificationId: string;
	meta?: Record<string, unknown>;
	scope?: NotificationScope;
	dedupeKey?: string;
}

let deliveryJob: ReturnType<typeof defineJob<any, void>> | null = null;
function getDeliveryJob() {
	if (!deliveryJob) {
		deliveryJob = defineJob({
			name: '__notification_deliver__',
			async handle({ data }) {
				const payload = data as DeliveryPayload;
				const def = notificationDefs.get(payload.name);
				if (!def) throw new Error(`No notification definition for '${payload.name}'`);
				await deliverNotification(def, payload.input, payload.user, {
					notificationId: payload.notificationId,
					skipChannels: deliveredChannels.get(payload.notificationId)?.channels,
					throwOnFailure: true,
					meta: payload.meta,
					scope: payload.scope,
					dedupeKey: (payload as any).dedupeKey
				});
			}
		});
	}
	return deliveryJob;
}

export interface NotifyOptions {
	id?: string;
	dedupeKey?: string;
	meta?: Record<string, unknown>;
	scope?: NotificationScope;
	db?: any;
	tx?: any;
}

export async function notify<TUser, TInput>(
	user: TUser,
	notification: BuiltNotification<TUser, TInput>,
	options: NotifyOptions = {}
): Promise<NotificationRecord | null> {
	const attempts = notificationConfig.attempts ?? 1;
	const notificationId = options.id ?? options.dedupeKey ?? makeId();
	if (attempts <= 1) {
		const def = notificationDefs.get(notification.name);
		if (!def) throw new Error(`No notification definition for '${notification.name}'`);
		return deliverNotification(def as any, notification.input, user, {
			notificationId,
			meta: options.meta,
			scope: options.scope,
			db: options.db,
			tx: options.tx,
			dedupeKey: options.dedupeKey
		});
	}
	const job = await getDeliveryJob().dispatch(
		{
			name: notification.name,
			input: notification.input,
			user,
			notificationId,
			meta: options.meta,
			scope: options.scope,
			...(options.dedupeKey ? { dedupeKey: options.dedupeKey } : {})
		} as DeliveryPayload,
		{
			attempts,
			backoff: notificationConfig.backoff ?? 1000,
			queue: notificationConfig.queue,
			...(options.id ? { id: options.id } : {}),
			...(options.dedupeKey ? { dedupeKey: options.dedupeKey } : {}),
			...(options.meta ? { meta: options.meta } : {}),
			...(options.db ? { db: options.db } : {}),
			...(options.tx ? { tx: options.tx } : {})
		} as any
	);
	// Wait for the queue to finish all delivery attempts (including retries).
	let lastStatus: string | undefined;
	let lastError: string | undefined;
	for (let i = 0; i < 3000; i++) {
		const current = await getJob(job.id);
		lastStatus = current?.status;
		lastError = current?.error;
		if (current && (current.status === 'completed' || current.status === 'failed')) break;
		await new Promise((r) => setTimeout(r, 10));
	}
	const cached = recentById.get(notificationId) ?? store.find((r) => r.id === notificationId);
	if (lastStatus === 'failed') {
		throw new NotificationDeliveryError(
			[],
			lastError || 'Notification delivery failed after retries'
		);
	}
	if (lastStatus !== 'completed') {
		throw new Error(
			`[omni:notification] delivery did not finish (status=${lastStatus ?? 'unknown'})`
		);
	}
	if (cached) return cached;
	{
		const as = activeStore();
		if (as) return as.get(notificationId);
	}
	return null;
}

notify.later = async <TUser, TInput>(
	user: TUser,
	notification: BuiltNotification<TUser, TInput>,
	options?: {
		delay?: string | number;
		queue?: string;
		id?: string;
		dedupeKey?: string;
		meta?: Record<string, unknown>;
		scope?: NotificationScope;
		db?: any;
		tx?: any;
	}
) => {
	const notificationId = options?.id ?? options?.dedupeKey ?? makeId();
	await getDeliveryJob().dispatch(
		{
			name: notification.name,
			input: notification.input,
			user,
			notificationId,
			meta: options?.meta,
			scope: options?.scope,
			...(options?.dedupeKey ? { dedupeKey: options.dedupeKey } : {})
		} as DeliveryPayload,
		{
			...options,
			queue: options?.queue ?? notificationConfig.queue,
			attempts: notificationConfig.attempts ?? 1,
			backoff: notificationConfig.backoff,
			...(options?.id ? { id: options.id } : {}),
			...(options?.dedupeKey ? { dedupeKey: options.dedupeKey } : {}),
			...(options?.meta ? { meta: options.meta } : {}),
			...(options?.db ? { db: options.db } : {}),
			...(options?.tx ? { tx: options.tx } : {})
		} as any
	);
};

export function notificationsFor(userId: string, scope?: NotificationScope) {
	const id = String(userId);
	const matchesScope = (n: NotificationRecord) => {
		if (scope?.tenantId && n.scope?.tenantId !== scope.tenantId) return false;
		if (scope?.orgId && n.scope?.orgId !== scope.orgId) return false;
		return n.notifiableId === id;
	};
	const items = () => store.filter(matchesScope);
	return {
		async get() {
			{
				const as = activeStore();
				if (as) return (await as.list(id, { perPage: 1000, scope })).data;
			}
			return items();
		},
		unread() {
			return {
				async get() {
					if (dbStore)
						return (await dbStore.list(id, { unreadOnly: true, perPage: 1000, scope })).data;
					return items().filter((n) => !n.readAt);
				},
				async count() {
					{
						const as = activeStore();
						if (as) return (await as.list(id, { unreadOnly: true, perPage: 1, scope })).unreadCount;
					}
					return items().filter((n) => !n.readAt).length;
				}
			};
		},
		async unreadCount() {
			if (dbStore)
				return (await dbStore.list(id, { unreadOnly: true, perPage: 1, scope })).unreadCount;
			return items().filter((n) => !n.readAt).length;
		},
		async paginate({ page = 1, perPage = 20 } = {}) {
			{
				const as = activeStore();
				if (as) return as.list(id, { page, perPage, scope });
			}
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

export async function markRead(
	notificationId: string,
	options: { scope?: NotificationScope } = {}
): Promise<void> {
	const as = activeStore();
	if (as) {
		await as.markRead(notificationId, options);
		const cached = recentById.get(notificationId);
		if (
			cached &&
			!cached.readAt &&
			(!options.scope?.tenantId || cached.scope?.tenantId === options.scope.tenantId) &&
			(!options.scope?.orgId || cached.scope?.orgId === options.scope.orgId)
		)
			recentById.set(notificationId, { ...cached, readAt: new Date() });
		return;
	}
	const n = store.find(
		(x) =>
			x.id === notificationId &&
			(!options.scope?.tenantId || x.scope?.tenantId === options.scope.tenantId) &&
			(!options.scope?.orgId || x.scope?.orgId === options.scope.orgId)
	);
	if (n && !n.readAt) n.readAt = new Date();
	const cached = recentById.get(notificationId);
	if (
		cached &&
		!cached.readAt &&
		(!options.scope?.tenantId || cached.scope?.tenantId === options.scope.tenantId) &&
		(!options.scope?.orgId || cached.scope?.orgId === options.scope.orgId)
	)
		recentById.set(notificationId, { ...cached, readAt: new Date() });
}

export async function markAllRead(
	userId: string,
	options: { scope?: NotificationScope } = {}
): Promise<void> {
	const id = String(userId);
	const as = activeStore();
	if (as) {
		await as.markAllRead(id, options);
		const now = new Date();
		for (const [k, n] of recentById)
			if (
				n.notifiableId === id &&
				!n.readAt &&
				(!options.scope?.tenantId || n.scope?.tenantId === options.scope.tenantId) &&
				(!options.scope?.orgId || n.scope?.orgId === options.scope.orgId)
			)
				recentById.set(k, { ...n, readAt: now });
		return;
	}
	const now = new Date();
	for (const n of store)
		if (
			n.notifiableId === id &&
			!n.readAt &&
			(!options.scope?.tenantId || n.scope?.tenantId === options.scope.tenantId) &&
			(!options.scope?.orgId || n.scope?.orgId === options.scope.orgId)
		)
			n.readAt = now;
	for (const [k, n] of recentById)
		if (
			n.notifiableId === id &&
			!n.readAt &&
			(!options.scope?.tenantId || n.scope?.tenantId === options.scope.tenantId) &&
			(!options.scope?.orgId || n.scope?.orgId === options.scope.orgId)
		)
			recentById.set(k, { ...n, readAt: now });
}

export function getNotificationStore(): readonly NotificationRecord[] {
	return store;
}

export function __resetNotificationsForTests(): void {
	store.length = 0;
	recentById.clear();
	deliveredChannels.clear();
	deliveryJob = null;
	notificationConfig = { storage: 'memory' };
	dbStore = null;
	customStore = null;
}

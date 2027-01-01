import type { NotificationChannel, NotificationRecord } from './index.js';
import {
	getNotificationsSchemaSQL,
	NOTIFICATIONS_TABLE,
	type NotificationSchemaDialect
} from './schema.js';

export interface NotificationDatabaseAdapter {
	execute(sql: string): Promise<any>;
}

function esc(v: unknown): string {
	if (v == null) return 'NULL';
	return `'${String(v).replace(/'/g, "''")}'`;
}

function asRows(res: any): any[] {
	if (Array.isArray(res)) return res;
	return res?.rows ?? res?.results ?? [];
}

function toRecord(row: any): NotificationRecord {
	const get = (k: string) => row[k];
	let channels: NotificationChannel[] = ['database'];
	try {
		channels = JSON.parse(get('channels'));
	} catch {
		/* use default */
	}
	let metadata: Record<string, any> | undefined;
	if (get('metadata')) {
		try {
			metadata = JSON.parse(get('metadata'));
		} catch {
			/* ignore invalid metadata */
		}
	}
	let meta: Record<string, unknown> | undefined;
	if (get('meta')) {
		try {
			meta = JSON.parse(get('meta'));
		} catch {
			/* ignore invalid meta */
		}
	}
	const scopeTenantId = get('scope_tenant_id') ?? undefined;
	const scopeOrgId = get('scope_org_id') ?? undefined;
	return {
		id: String(get('id')),
		type: String(get('type') ?? 'notification'),
		notifiableId: String(get('notifiable_id')),
		channels,
		title: get('title') ?? undefined,
		body: get('body') ?? undefined,
		actionUrl: get('action_url') ?? undefined,
		metadata,
		readAt: get('read_at') ? new Date(get('read_at')) : undefined,
		createdAt: new Date(get('created_at') ?? Date.now()),
		meta,
		...(scopeTenantId || scopeOrgId
			? { scope: { tenantId: scopeTenantId ?? undefined, orgId: scopeOrgId ?? undefined } }
			: {}),
		...(get('dedupe_key') ? { dedupeKey: String(get('dedupe_key')) } : {})
	};
}

/** SQL-backed notification store for adapters exposing `execute(sql)`. */
export class NotificationDatabaseStore {
	private initPromise: Promise<void> | null = null;
	constructor(
		private db: NotificationDatabaseAdapter,
		private table = NOTIFICATIONS_TABLE,
		private dialect?: NotificationSchemaDialect
	) {}

	async init() {
		if (!this.initPromise) {
			this.initPromise = (async () => {
				for (const stmt of getNotificationsSchemaSQL({
					table: this.table,
					dialect: this.dialect
				})) {
					await this.db.execute(stmt);
				}
				for (const col of [
					'meta TEXT',
					'scope_tenant_id TEXT',
					'scope_org_id TEXT',
					'dedupe_key TEXT'
				]) {
					try {
						await this.db.execute(`ALTER TABLE ${this.table} ADD COLUMN ${col}`);
					} catch {
						// exists
					}
				}
			})().catch((e) => {
				this.initPromise = null;
				throw e;
			});
		}
		await this.initPromise;
	}

	async save(record: NotificationRecord, options: { db?: NotificationDatabaseAdapter } = {}) {
		const db = options.db ?? this.db;
		await this.init();
		const cols =
			'(id,type,notifiable_id,channels,title,body,action_url,metadata,read_at,created_at,meta,scope_tenant_id,scope_org_id,dedupe_key)';
		const dedupeKey = (record as any).dedupeKey ?? (record as any).idempotencyKey ?? null;
		const vals = `(${esc(record.id)},${esc(record.type)},${esc(record.notifiableId)},${esc(JSON.stringify(record.channels))},${esc(record.title)},${esc(record.body)},${esc(record.actionUrl)},${esc(record.metadata ? JSON.stringify(record.metadata) : null)},${record.readAt ? esc(record.readAt.toISOString()) : 'NULL'},${esc(record.createdAt.toISOString())},${esc(record.meta ? JSON.stringify(record.meta) : null)},${esc(record.scope?.tenantId ?? null)},${esc(record.scope?.orgId ?? null)},${esc(dedupeKey)})`;
		const mysql = `INSERT INTO ${this.table} ${cols} VALUES ${vals} ON DUPLICATE KEY UPDATE type=VALUES(type),notifiable_id=VALUES(notifiable_id),channels=VALUES(channels),title=VALUES(title),body=VALUES(body),action_url=VALUES(action_url),metadata=VALUES(metadata),read_at=VALUES(read_at),created_at=VALUES(created_at),meta=VALUES(meta),scope_tenant_id=VALUES(scope_tenant_id),scope_org_id=VALUES(scope_org_id),dedupe_key=VALUES(dedupe_key)`;
		const pg = `INSERT INTO ${this.table} ${cols} VALUES ${vals} ON CONFLICT(id) DO UPDATE SET type=excluded.type,notifiable_id=excluded.notifiable_id,channels=excluded.channels,title=excluded.title,body=excluded.body,action_url=excluded.action_url,metadata=excluded.metadata,read_at=excluded.read_at,created_at=excluded.created_at,meta=excluded.meta,scope_tenant_id=excluded.scope_tenant_id,scope_org_id=excluded.scope_org_id,dedupe_key=excluded.dedupe_key`;
		if (this.dialect === 'mysql') {
			await db.execute(mysql);
			return;
		}
		try {
			await db.execute(pg);
		} catch (e) {
			// Fallback for unknown dialects against MySQL.
			if (this.dialect) throw e;
			await db.execute(mysql);
		}
	}

	async get(id: string): Promise<NotificationRecord | null> {
		await this.init();
		const res = await this.db.execute(`SELECT * FROM ${this.table} WHERE id=${esc(id)} LIMIT 1`);
		const row = asRows(res)[0];
		return row ? toRecord(row) : null;
	}

	private scopeWhere(scope?: { tenantId?: string; orgId?: string }) {
		let where = '';
		if (scope?.tenantId) where += ` AND scope_tenant_id=${esc(scope.tenantId)}`;
		if (scope?.orgId) where += ` AND scope_org_id=${esc(scope.orgId)}`;
		return where;
	}

	async list(
		notifiableId: string,
		opts: {
			unreadOnly?: boolean;
			page?: number;
			perPage?: number;
			scope?: { tenantId?: string; orgId?: string };
		} = {}
	) {
		await this.init();
		const filter = opts.unreadOnly ? ' AND read_at IS NULL' : '';
		const scope = this.scopeWhere(opts.scope);
		const page = Math.max(1, Math.floor(opts.page ?? 1));
		const perPage = Math.min(5000, Math.max(1, Math.floor(opts.perPage ?? 20)));
		const offset = (page - 1) * perPage;
		const where = `WHERE notifiable_id=${esc(notifiableId)}${filter}${scope}`;
		const countRes = asRows(
			await this.db.execute(`SELECT COUNT(*) as count FROM ${this.table} ${where}`)
		)[0];
		const unreadRes = asRows(
			await this.db.execute(
				`SELECT COUNT(*) as count FROM ${this.table} WHERE notifiable_id=${esc(notifiableId)} AND read_at IS NULL${scope}`
			)
		)[0];
		const total = Number(
			countRes?.count ?? countRes?.['count(*)'] ?? Object.values(countRes ?? { c: 0 })[0] ?? 0
		);
		const unreadCount = Number(
			unreadRes?.count ?? unreadRes?.['count(*)'] ?? Object.values(unreadRes ?? { c: 0 })[0] ?? 0
		);
		const res = await this.db.execute(
			`SELECT * FROM ${this.table} ${where} ORDER BY created_at DESC LIMIT ${perPage} OFFSET ${offset}`
		);
		const data = asRows(res).map(toRecord);
		return {
			data,
			total,
			unreadCount,
			page,
			perPage,
			lastPage: Math.max(1, Math.ceil(total / perPage))
		};
	}

	async markRead(id: string, opts: { scope?: { tenantId?: string; orgId?: string } } = {}) {
		await this.init();
		const scope = this.scopeWhere(opts.scope);
		await this.db.execute(
			`UPDATE ${this.table} SET read_at=${esc(new Date().toISOString())} WHERE id=${esc(id)} AND read_at IS NULL${scope}`
		);
	}

	async markAllRead(
		notifiableId: string,
		opts: { scope?: { tenantId?: string; orgId?: string } } = {}
	) {
		await this.init();
		const scope = this.scopeWhere(opts.scope);
		await this.db.execute(
			`UPDATE ${this.table} SET read_at=${esc(new Date().toISOString())} WHERE notifiable_id=${esc(notifiableId)} AND read_at IS NULL${scope}`
		);
	}

	async findByDedupeKey(
		dedupeKey: string,
		opts: { scope?: { tenantId?: string; orgId?: string }; notifiableId?: string } = {}
	): Promise<NotificationRecord | null> {
		await this.init();
		const scope = this.scopeWhere(opts.scope);
		const notifiable = opts.notifiableId ? ` AND notifiable_id=${esc(opts.notifiableId)}` : '';
		const res = await this.db.execute(
			`SELECT * FROM ${this.table} WHERE dedupe_key=${esc(dedupeKey)}${notifiable}${scope} ORDER BY created_at DESC LIMIT 1`
		);
		const row = asRows(res)[0];
		return row ? toRecord(row) : null;
	}
}

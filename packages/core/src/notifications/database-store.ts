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
		createdAt: new Date(get('created_at') ?? Date.now())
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
			})().catch((e) => {
				this.initPromise = null;
				throw e;
			});
		}
		await this.initPromise;
	}

	async save(record: NotificationRecord) {
		await this.init();
		const cols =
			'(id,type,notifiable_id,channels,title,body,action_url,metadata,read_at,created_at)';
		const vals = `(${esc(record.id)},${esc(record.type)},${esc(record.notifiableId)},${esc(JSON.stringify(record.channels))},${esc(record.title)},${esc(record.body)},${esc(record.actionUrl)},${esc(record.metadata ? JSON.stringify(record.metadata) : null)},${record.readAt ? esc(record.readAt.toISOString()) : 'NULL'},${esc(record.createdAt.toISOString())})`;
		const mysql = `INSERT INTO ${this.table} ${cols} VALUES ${vals} ON DUPLICATE KEY UPDATE type=VALUES(type),notifiable_id=VALUES(notifiable_id),channels=VALUES(channels),title=VALUES(title),body=VALUES(body),action_url=VALUES(action_url),metadata=VALUES(metadata),read_at=VALUES(read_at),created_at=VALUES(created_at)`;
		const pg = `INSERT INTO ${this.table} ${cols} VALUES ${vals} ON CONFLICT(id) DO UPDATE SET type=excluded.type,notifiable_id=excluded.notifiable_id,channels=excluded.channels,title=excluded.title,body=excluded.body,action_url=excluded.action_url,metadata=excluded.metadata,read_at=excluded.read_at,created_at=excluded.created_at`;
		if (this.dialect === 'mysql') {
			await this.db.execute(mysql);
			return;
		}
		try {
			await this.db.execute(pg);
		} catch (e) {
			// Fallback for unknown dialects against MySQL.
			if (this.dialect) throw e;
			await this.db.execute(mysql);
		}
	}

	async get(id: string): Promise<NotificationRecord | null> {
		await this.init();
		const res = await this.db.execute(`SELECT * FROM ${this.table} WHERE id=${esc(id)} LIMIT 1`);
		const row = asRows(res)[0];
		return row ? toRecord(row) : null;
	}

	async list(
		notifiableId: string,
		opts: { unreadOnly?: boolean; page?: number; perPage?: number } = {}
	) {
		await this.init();
		const filter = opts.unreadOnly ? ' AND read_at IS NULL' : '';
		const page = Math.max(1, Math.floor(opts.page ?? 1));
		const perPage = Math.min(5000, Math.max(1, Math.floor(opts.perPage ?? 20)));
		const offset = (page - 1) * perPage;
		const countRes = asRows(
			await this.db.execute(
				`SELECT COUNT(*) as count FROM ${this.table} WHERE notifiable_id=${esc(notifiableId)}${filter}`
			)
		)[0];
		const unreadRes = asRows(
			await this.db.execute(
				`SELECT COUNT(*) as count FROM ${this.table} WHERE notifiable_id=${esc(notifiableId)} AND read_at IS NULL`
			)
		)[0];
		const total = Number(
			countRes?.count ?? countRes?.['count(*)'] ?? Object.values(countRes ?? { c: 0 })[0] ?? 0
		);
		const unreadCount = Number(
			unreadRes?.count ?? unreadRes?.['count(*)'] ?? Object.values(unreadRes ?? { c: 0 })[0] ?? 0
		);
		const res = await this.db.execute(
			`SELECT * FROM ${this.table} WHERE notifiable_id=${esc(notifiableId)}${filter} ORDER BY created_at DESC LIMIT ${perPage} OFFSET ${offset}`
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

	async markRead(id: string) {
		await this.init();
		await this.db.execute(
			`UPDATE ${this.table} SET read_at=${esc(new Date().toISOString())} WHERE id=${esc(id)} AND read_at IS NULL`
		);
	}

	async markAllRead(notifiableId: string) {
		await this.init();
		await this.db.execute(
			`UPDATE ${this.table} SET read_at=${esc(new Date().toISOString())} WHERE notifiable_id=${esc(notifiableId)} AND read_at IS NULL`
		);
	}
}

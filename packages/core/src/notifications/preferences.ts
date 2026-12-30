export type NotificationPreferenceDialect = 'sqlite' | 'postgres' | 'postgresql' | 'mysql';

export interface NotificationPreference {
	/** Globally disabled channels for this user. */
	disabled?: string[];
	/** Per-notification channel allowlist/override (notification name -> channels). */
	channels?: Record<string, string[]>;
}

export interface NotificationPreferenceStore {
	get(userId: string): Promise<NotificationPreference | null> | NotificationPreference | null;
	set?(userId: string, preference: NotificationPreference): Promise<void> | void;
}

export interface NotificationPreferencesSchemaOptions {
	dialect?: NotificationPreferenceDialect;
	table?: string;
}

const DEFAULT_TABLE = 'omni_notification_preferences';

function normalizeDialect(
	d: NotificationPreferenceDialect = 'sqlite'
): 'sqlite' | 'postgres' | 'mysql' {
	if (d === 'postgresql') return 'postgres';
	return d;
}

export function getNotificationPreferencesSchemaSQL(
	options: NotificationPreferencesSchemaOptions = {}
): string[] {
	const table = options.table ?? DEFAULT_TABLE;
	const dialect = normalizeDialect(options.dialect);
	const pk = dialect === 'mysql' ? 'VARCHAR(191) PRIMARY KEY' : 'TEXT PRIMARY KEY';
	const text = 'TEXT';
	const time = dialect === 'mysql' ? 'VARCHAR(35) NOT NULL' : 'TEXT NOT NULL';
	return [
		`CREATE TABLE IF NOT EXISTS ${table} (
	user_id ${pk},
	preferences ${text} NOT NULL,
	updated_at ${time}
)`.trim()
	];
}

export const NOTIFICATION_PREFERENCES_TABLE = DEFAULT_TABLE;

export interface NotificationPreferenceDatabaseAdapter {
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

export class DatabaseNotificationPreferenceStore implements NotificationPreferenceStore {
	private initPromise: Promise<void> | null = null;
	constructor(
		private db: NotificationPreferenceDatabaseAdapter,
		private table = DEFAULT_TABLE,
		private dialect?: NotificationPreferenceDialect
	) {}

	async init() {
		if (!this.initPromise) {
			this.initPromise = (async () => {
				for (const stmt of getNotificationPreferencesSchemaSQL({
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

	async get(userId: string): Promise<NotificationPreference | null> {
		await this.init();
		const rows = asRows(
			await this.db.execute(`SELECT preferences FROM ${this.table} WHERE user_id=${esc(userId)}`)
		);
		const row = rows[0];
		if (!row) return null;
		const raw = row.preferences ?? row[0];
		try {
			return typeof raw === 'string' ? JSON.parse(raw) : (raw as NotificationPreference);
		} catch {
			return null;
		}
	}

	async set(userId: string, preference: NotificationPreference): Promise<void> {
		await this.init();
		const now = new Date().toISOString();
		const pg = `INSERT INTO ${this.table} (user_id, preferences, updated_at) VALUES (${esc(userId)},${esc(JSON.stringify(preference))},${esc(now)}) ON CONFLICT(user_id) DO UPDATE SET preferences=excluded.preferences, updated_at=excluded.updated_at`;
		const mysql = `INSERT INTO ${this.table} (user_id, preferences, updated_at) VALUES (${esc(userId)},${esc(JSON.stringify(preference))},${esc(now)}) ON DUPLICATE KEY UPDATE preferences=VALUES(preferences), updated_at=VALUES(updated_at)`;
		if (this.dialect === 'mysql') {
			await this.db.execute(mysql);
			return;
		}
		try {
			await this.db.execute(pg);
		} catch (e) {
			if (this.dialect) throw e;
			await this.db.execute(mysql);
		}
	}
}

export function createInMemoryPreferenceStore(
	seed: Record<string, NotificationPreference> = {}
): NotificationPreferenceStore & { set(userId: string, preference: NotificationPreference): void } {
	const map = new Map(Object.entries(seed));
	return {
		get(userId: string) {
			return map.get(userId) ?? null;
		},
		set(userId: string, preference: NotificationPreference) {
			map.set(userId, preference);
		}
	};
}

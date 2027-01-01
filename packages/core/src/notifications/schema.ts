export type NotificationSchemaDialect = 'sqlite' | 'postgres' | 'postgresql' | 'mysql';

export interface NotificationSchemaOptions {
	dialect?: NotificationSchemaDialect;
	table?: string;
}

const DEFAULT_TABLE = 'omni_notifications';

function normalizeDialect(
	d: NotificationSchemaDialect = 'sqlite'
): 'sqlite' | 'postgres' | 'mysql' {
	if (d === 'postgresql') return 'postgres';
	return d;
}

export function getNotificationsSchemaSQL(options: NotificationSchemaOptions = {}): string[] {
	const table = options.table ?? DEFAULT_TABLE;
	const dialect = normalizeDialect(options.dialect);
	const pk = dialect === 'mysql' ? 'VARCHAR(191) PRIMARY KEY' : 'TEXT PRIMARY KEY';
	const text = 'TEXT';
	const notifiableId = dialect === 'mysql' ? 'VARCHAR(191) NOT NULL' : 'TEXT NOT NULL';
	const type = dialect === 'mysql' ? 'VARCHAR(191) NOT NULL' : 'TEXT NOT NULL';
	const time = dialect === 'mysql' ? 'VARCHAR(35) NOT NULL' : 'TEXT NOT NULL';
	const timeNull = dialect === 'mysql' ? 'VARCHAR(35)' : 'TEXT';
	return [
		`CREATE TABLE IF NOT EXISTS ${table} (
	id ${pk},
	type ${type},
	notifiable_id ${notifiableId},
	channels ${text} NOT NULL,
	title ${text},
	body ${text},
	action_url ${text},
	metadata ${text},
	read_at ${timeNull},
	created_at ${time},
	meta ${text},
	scope_tenant_id ${dialect === 'mysql' ? 'VARCHAR(191)' : 'TEXT'},
	scope_org_id ${dialect === 'mysql' ? 'VARCHAR(191)' : 'TEXT'},
	dedupe_key ${dialect === 'mysql' ? 'VARCHAR(191)' : 'TEXT'}
)`.trim(),
		`CREATE INDEX IF NOT EXISTS ${table}_notifiable_idx ON ${table} (notifiable_id, created_at)`,
		`CREATE INDEX IF NOT EXISTS ${table}_scope_idx ON ${table} (scope_tenant_id, scope_org_id, notifiable_id, created_at)`
	];
}

/** Default notifications table name. */
export const NOTIFICATIONS_TABLE = DEFAULT_TABLE;

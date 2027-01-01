export type QueueSchemaDialect = 'sqlite' | 'postgres' | 'postgresql' | 'mysql';

export interface QueueSchemaOptions {
	dialect?: QueueSchemaDialect;
	table?: string;
	cronTable?: string;
}

const DEFAULT_TABLE = 'omni_queue_jobs';
const DEFAULT_CRON_TABLE = 'omni_cron_runs';

function normalizeDialect(d: QueueSchemaDialect = 'sqlite'): 'sqlite' | 'postgres' | 'mysql' {
	if (d === 'postgresql') return 'postgres';
	return d;
}

export function getQueueJobsSchemaSQL(options: QueueSchemaOptions = {}): string[] {
	const table = options.table ?? DEFAULT_TABLE;
	const dialect = normalizeDialect(options.dialect);
	const pk = dialect === 'mysql' ? 'VARCHAR(191) PRIMARY KEY' : 'TEXT PRIMARY KEY';
	const text = dialect === 'mysql' ? 'TEXT' : 'TEXT';
	const time = dialect === 'mysql' ? 'VARCHAR(35)' : 'TEXT';
	const queueName = dialect === 'mysql' ? 'VARCHAR(191) NOT NULL' : 'TEXT NOT NULL';
	const status = dialect === 'mysql' ? 'VARCHAR(32) NOT NULL' : 'TEXT NOT NULL';
	const backoffType = dialect === 'mysql' ? 'VARCHAR(32)' : 'TEXT';
	const uniqueKey = dialect === 'mysql' ? 'VARCHAR(191)' : 'TEXT';
	return [
		`CREATE TABLE IF NOT EXISTS ${table} (
	id ${pk},
	name ${queueName.replace(' NOT NULL', '')} NOT NULL,
	data ${text} NOT NULL,
	queue ${queueName},
	status ${status},
	attempts INTEGER NOT NULL,
	max_attempts INTEGER NOT NULL,
	priority INTEGER NOT NULL DEFAULT 0,
	available_at ${time} NOT NULL,
	created_at ${time} NOT NULL,
	processed_at ${time},
	completed_at ${time},
	failed_at ${time},
	error ${text},
	timeout_ms INTEGER,
	backoff_ms INTEGER,
	backoff_type ${backoffType},
	unique_key ${uniqueKey},
	result ${text},
	meta ${text}
)`.trim(),
		`CREATE INDEX IF NOT EXISTS ${table}_status_available_idx ON ${table} (status, available_at)`
	];
}

export function getQueueCronSchemaSQL(options: QueueSchemaOptions = {}): string[] {
	const table = options.cronTable ?? DEFAULT_CRON_TABLE;
	const dialect = normalizeDialect(options.dialect);
	const pk = dialect === 'mysql' ? 'VARCHAR(191) PRIMARY KEY' : 'TEXT PRIMARY KEY';
	const time = dialect === 'mysql' ? 'VARCHAR(35) NOT NULL' : 'TEXT NOT NULL';
	return [
		`CREATE TABLE IF NOT EXISTS ${table} (
	key ${pk},
	ran_at ${time}
)`.trim()
	];
}

export function getQueueSchemaSQL(options: QueueSchemaOptions = {}): string[] {
	return [...getQueueJobsSchemaSQL(options), ...getQueueCronSchemaSQL(options)];
}

/** Default queue jobs table name. */
export const QUEUE_JOBS_TABLE = DEFAULT_TABLE;
/** Default cron run-slots table name. */
export const QUEUE_CRON_RUNS_TABLE = DEFAULT_CRON_TABLE;

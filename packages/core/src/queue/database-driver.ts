import type { JobRecord } from './types.js';

export interface DatabaseQueueAdapter {
	execute(sql: string): Promise<any>;
}

function esc(v: unknown): string {
	if (v == null) return 'NULL';
	return `'${String(v).replace(/'/g, "''")}'`;
}

export class DatabaseQueueDriver {
	constructor(
		private db: DatabaseQueueAdapter,
		private table = 'omni_queue_jobs'
	) {}

	async init() {
		await this.db.execute(`CREATE TABLE IF NOT EXISTS ${this.table} (
			id TEXT PRIMARY KEY,
			name TEXT NOT NULL,
			data TEXT NOT NULL,
			queue TEXT NOT NULL,
			status TEXT NOT NULL,
			attempts INTEGER NOT NULL,
			max_attempts INTEGER NOT NULL,
			priority INTEGER NOT NULL DEFAULT 0,
			available_at TEXT NOT NULL,
			created_at TEXT NOT NULL,
			processed_at TEXT,
			completed_at TEXT,
			failed_at TEXT,
			error TEXT
		)`);
	}

	async save(job: JobRecord<any>) {
		await this.init();
		const values = `(${esc(job.id)},${esc(job.name)},${esc(JSON.stringify(job.data))},${esc(job.queue)},${esc(job.status)},${job.attempts},${job.maxAttempts},${job.priority ?? 0},${esc(job.availableAt.toISOString())},${esc(job.createdAt.toISOString())},${job.processedAt ? esc(job.processedAt.toISOString()) : 'NULL'},${job.completedAt ? esc(job.completedAt.toISOString()) : 'NULL'},${job.failedAt ? esc(job.failedAt.toISOString()) : 'NULL'},${job.error ? esc(job.error) : 'NULL'})`;
		await this.db.execute(
			`INSERT INTO ${this.table} (id,name,data,queue,status,attempts,max_attempts,priority,available_at,created_at,processed_at,completed_at,failed_at,error) VALUES ${values} ON CONFLICT(id) DO UPDATE SET name=excluded.name,data=excluded.data,queue=excluded.queue,status=excluded.status,attempts=excluded.attempts,max_attempts=excluded.max_attempts,priority=excluded.priority,available_at=excluded.available_at,created_at=excluded.created_at,processed_at=excluded.processed_at,completed_at=excluded.completed_at,failed_at=excluded.failed_at,error=excluded.error`
		);
	}

	async claimNext(queues?: string[]) {
		await this.init();
		const q = queues?.length
			? ` AND queue IN (${queues.map((x) => `'${x.replace(/'/g, "''")}'`).join(',')})`
			: '';
		const now = new Date().toISOString();
		// Simple portable claim: select then mark processing. Durable enough for single-worker;
		// true atomic multi-worker claiming needs dialect-specific RETURNING/transactions.
		const res: any = await this.db.execute(
			`SELECT * FROM ${this.table} WHERE status='pending' AND available_at <= '${now}'${q} ORDER BY priority DESC, created_at ASC LIMIT 1`
		);
		const rows = Array.isArray(res) ? res : (res?.rows ?? res?.results ?? []);
		const row = rows[0];
		if (!row) return null;
		const id = row.id ?? row[0];
		await this.db.execute(
			`UPDATE ${this.table} SET status='processing', attempts=attempts+1, processed_at='${now}' WHERE id='${String(id).replace(/'/g, "''")}' AND status='pending'`
		);
		return row;
	}
}

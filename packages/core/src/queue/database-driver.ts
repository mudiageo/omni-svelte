import type { JobRecord } from './types.js';

export interface DatabaseQueueAdapter {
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

function rowToJob(row: any): JobRecord<any> | null {
	if (!row) return null;
	// support object rows or positional rows
	const get = (k: string, i: number) => row[k] ?? row[i];
	const id = get('id', 0);
	if (!id) return null;
	const dataRaw = get('data', 2);
	let data: any = dataRaw;
	try {
		data = typeof dataRaw === 'string' ? JSON.parse(dataRaw) : dataRaw;
	} catch {
		/* keep raw */
	}
	return {
		id: String(id),
		name: String(get('name', 1)),
		data,
		queue: String(get('queue', 3) ?? 'default'),
		status: (get('status', 4) ?? 'pending') as JobRecord['status'],
		attempts: Number(get('attempts', 5) ?? 0),
		maxAttempts: Number(get('max_attempts', 6) ?? 1),
		priority: Number(get('priority', 7) ?? 0),
		availableAt: new Date(get('available_at', 8) ?? Date.now()),
		createdAt: new Date(get('created_at', 9) ?? Date.now()),
		processedAt: get('processed_at', 10) ? new Date(get('processed_at', 10)) : undefined,
		completedAt: get('completed_at', 11) ? new Date(get('completed_at', 11)) : undefined,
		failedAt: get('failed_at', 12) ? new Date(get('failed_at', 12)) : undefined,
		error: get('error', 13) ?? undefined,
		backoffMs: 0,
		backoffType: 'fixed'
	};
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

	async listDue(opts: { queues?: string[]; limit?: number } = {}): Promise<JobRecord<any>[]> {
		await this.init();
		const q = opts.queues?.length
			? ` AND queue IN (${opts.queues.map((x) => `'${x.replace(/'/g, "''")}'`).join(',')})`
			: '';
		const now = new Date().toISOString();
		const limit = Math.max(1, opts.limit ?? 20);
		const res = await this.db.execute(
			`SELECT * FROM ${this.table} WHERE status='pending' AND available_at <= '${now}'${q} ORDER BY priority DESC, created_at ASC LIMIT ${limit}`
		);
		return asRows(res).map(rowToJob).filter(Boolean) as JobRecord<any>[];
	}

	async claimNext(queues?: string[]) {
		const due = await this.listDue({ queues, limit: 1 });
		const job = due[0];
		if (!job) return null;
		const now = new Date().toISOString();
		await this.db.execute(
			`UPDATE ${this.table} SET status='processing', attempts=attempts+1, processed_at='${now}' WHERE id='${String(job.id).replace(/'/g, "''")}' AND status='pending'`
		);
		return job;
	}

	async markCompleted(id: string) {
		const now = new Date().toISOString();
		await this.db.execute(
			`UPDATE ${this.table} SET status='completed', completed_at='${now}' WHERE id=${esc(id)}`
		);
	}

	async recoverStuck(opts: { staleMs?: number } = {}) {
		const staleMs = opts.staleMs ?? 10 * 60 * 1000;
		const cutoff = new Date(Date.now() - staleMs).toISOString();
		await this.db.execute(
			`UPDATE ${this.table} SET status='pending' WHERE status='processing' AND processed_at <= '${cutoff}'`
		);
	}
}

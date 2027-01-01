import type { JobRecord } from './types.js';
import { getQueueCronSchemaSQL, getQueueJobsSchemaSQL, QUEUE_JOBS_TABLE } from './schema.js';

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
	const get = (k: string, i: number) => row[k] ?? row[i];
	const id = get('id', 0);
	if (!id) return null;
	const raw = get('data', 2);
	let data: any = raw;
	try {
		data = typeof raw === 'string' ? JSON.parse(raw) : raw;
	} catch {
		/* keep raw */
	}
	const dateOrUndefined = (v: any) => (v ? new Date(v) : undefined);
	return {
		id: String(id),
		name: String(get('name', 1)),
		data,
		queue: String(get('queue', 3) ?? 'default'),
		status: (get('status', 4) ?? 'pending') as JobRecord['status'],
		attempts: Number(get('attempts', 5) ?? 0),
		maxAttempts: Number(get('max_attempts', 6) ?? 1),
		priority: Number(get('priority', 7) ?? 0),
		availableAt: dateOrUndefined(get('available_at', 8)) ?? new Date(),
		createdAt: dateOrUndefined(get('created_at', 9)) ?? new Date(),
		processedAt: dateOrUndefined(get('processed_at', 10)),
		completedAt: dateOrUndefined(get('completed_at', 11)),
		failedAt: dateOrUndefined(get('failed_at', 12)),
		error: get('error', 13) ?? undefined,
		result: (() => {
			const raw = get('result', 18);
			if (raw == null) return undefined;
			try {
				return typeof raw === 'string' ? JSON.parse(raw) : raw;
			} catch {
				return raw;
			}
		})(),
		timeoutMs: get('timeout_ms', 14) != null ? Number(get('timeout_ms', 14)) : undefined,
		backoffMs: get('backoff_ms', 15) != null ? Number(get('backoff_ms', 15)) : 0,
		backoffType: (get('backoff_type', 16) ?? 'fixed') as 'fixed' | 'exponential',
		uniqueKey: get('unique_key', 17) ?? undefined,
		meta: (() => {
			const raw = get('meta', 19);
			if (raw == null) return undefined;
			try {
				return typeof raw === 'string' ? JSON.parse(raw) : raw;
			} catch {
				return undefined;
			}
		})()
	};
}

/**
 * Minimal SQL-backed queue driver for SQLite/Postgres-style adapters exposing `execute(sql)`.
 * Uses `UPDATE ... RETURNING *` for atomic claiming (SQLite >= 3.35 / Postgres), with a
 * conditional select+update fallback for other engines.
 */
export class DatabaseQueueDriver {
	private initialized = false;
	private cronInitialized = false;
	constructor(
		private db: DatabaseQueueAdapter,
		private table = QUEUE_JOBS_TABLE
	) {}

	private whereDue(now: string, queues?: string[]): string {
		const q = queues?.length
			? ` AND queue IN (${queues.map((x) => `'${x.replace(/'/g, "''")}'`).join(',')})`
			: '';
		return `status='pending' AND available_at <= '${now}'${q}`;
	}

	async init() {
		if (this.initialized) return;
		for (const stmt of getQueueJobsSchemaSQL({ table: this.table })) {
			await this.db.execute(stmt);
		}
		// Best-effort column upgrades for tables created by earlier versions.
		for (const col of [
			'timeout_ms INTEGER',
			'backoff_ms INTEGER',
			'backoff_type TEXT',
			'unique_key TEXT',
			'result TEXT',
			'meta TEXT'
		]) {
			try {
				await this.db.execute(`ALTER TABLE ${this.table} ADD COLUMN ${col}`);
			} catch {
				// column already exists
			}
		}
		this.initialized = true;
	}

	async save(job: JobRecord<any>) {
		await this.init();
		const values = `(${esc(job.id)},${esc(job.name)},${esc(JSON.stringify(job.data))},${esc(job.queue)},${esc(job.status)},${job.attempts},${job.maxAttempts},${job.priority ?? 0},${esc(job.availableAt.toISOString())},${esc(job.createdAt.toISOString())},${job.processedAt ? esc(job.processedAt.toISOString()) : 'NULL'},${job.completedAt ? esc(job.completedAt.toISOString()) : 'NULL'},${job.failedAt ? esc(job.failedAt.toISOString()) : 'NULL'},${job.error ? esc(job.error) : 'NULL'},${job.timeoutMs ?? 'NULL'},${job.backoffMs ?? 'NULL'},${esc(job.backoffType ?? 'fixed')},${esc(job.uniqueKey)},${job.result !== undefined ? esc(JSON.stringify(job.result)) : 'NULL'},${job.meta !== undefined ? esc(JSON.stringify(job.meta)) : 'NULL'})`;
		await this.db.execute(
			`INSERT INTO ${this.table} (id,name,data,queue,status,attempts,max_attempts,priority,available_at,created_at,processed_at,completed_at,failed_at,error,timeout_ms,backoff_ms,backoff_type,unique_key,result,meta) VALUES ${values} ON CONFLICT(id) DO UPDATE SET name=excluded.name,data=excluded.data,queue=excluded.queue,status=excluded.status,attempts=excluded.attempts,max_attempts=excluded.max_attempts,priority=excluded.priority,available_at=excluded.available_at,created_at=excluded.created_at,processed_at=excluded.processed_at,completed_at=excluded.completed_at,failed_at=excluded.failed_at,error=excluded.error,timeout_ms=excluded.timeout_ms,backoff_ms=excluded.backoff_ms,backoff_type=excluded.backoff_type,unique_key=excluded.unique_key,result=excluded.result,meta=excluded.meta`
		);
	}

	async findById(id: string): Promise<JobRecord<any> | null> {
		await this.init();
		const res = await this.db.execute(`SELECT * FROM ${this.table} WHERE id=${esc(id)} LIMIT 1`);
		return (asRows(res).map(rowToJob).filter(Boolean) as JobRecord<any>[])[0] ?? null;
	}

	async findRecentUnique(uniqueKey: string, since: Date): Promise<JobRecord<any> | null> {
		await this.init();
		const res = await this.db.execute(
			`SELECT * FROM ${this.table} WHERE unique_key=${esc(uniqueKey)} AND created_at >= ${esc(since.toISOString())} AND status != 'failed' ORDER BY created_at DESC LIMIT 1`
		);
		return (asRows(res).map(rowToJob).filter(Boolean) as JobRecord<any>[])[0] ?? null;
	}

	async findActiveByUniqueKey(uniqueKey: string): Promise<JobRecord<any> | null> {
		await this.init();
		const res = await this.db.execute(
			`SELECT * FROM ${this.table} WHERE unique_key=${esc(uniqueKey)} AND status IN ('pending','processing') ORDER BY created_at DESC LIMIT 1`
		);
		return (asRows(res).map(rowToJob).filter(Boolean) as JobRecord<any>[])[0] ?? null;
	}

	async list(
		opts: { status?: JobRecord['status']; queue?: string; limit?: number; offset?: number } = {}
	): Promise<JobRecord<any>[]> {
		await this.init();
		const limit = Math.max(1, Math.min(500, opts.limit ?? 50));
		const offset = Math.max(0, opts.offset ?? 0);
		const where: string[] = [];
		if (opts.status) where.push(`status=${esc(opts.status)}`);
		if (opts.queue) where.push(`queue=${esc(opts.queue)}`);
		const sql = `SELECT * FROM ${this.table}${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY created_at DESC LIMIT ${limit} OFFSET ${offset}`;
		const res = await this.db.execute(sql);
		return asRows(res).map(rowToJob).filter(Boolean) as JobRecord<any>[];
	}

	async listDue(opts: { queues?: string[]; limit?: number } = {}): Promise<JobRecord<any>[]> {
		await this.init();
		const now = new Date().toISOString();
		const limit = Math.max(1, opts.limit ?? 20);
		const res = await this.db.execute(
			`SELECT * FROM ${this.table} WHERE ${this.whereDue(now, opts.queues)} ORDER BY priority DESC, created_at ASC LIMIT ${limit}`
		);
		return asRows(res).map(rowToJob).filter(Boolean) as JobRecord<any>[];
	}

	/** Atomically claim up to `limit` due jobs, incrementing attempts once. */
	async claimDue(opts: { queues?: string[]; limit?: number } = {}): Promise<JobRecord<any>[]> {
		await this.init();
		const now = new Date().toISOString();
		const limit = Math.max(1, opts.limit ?? 20);
		const predicate = this.whereDue(now, opts.queues);
		const select = `SELECT id FROM ${this.table} WHERE ${predicate} ORDER BY priority DESC, created_at ASC LIMIT ${limit}`;
		const update = `UPDATE ${this.table} SET status='processing', attempts=attempts+1, processed_at='${now}' WHERE id`;

		// Atomic single-statement claim where supported (Postgres, SQLite >= 3.35).
		try {
			const res = await this.db.execute(
				`UPDATE ${this.table} SET status='processing', attempts=attempts+1, processed_at='${now}' WHERE id IN (${select}) RETURNING *`
			);
			const rows = asRows(res).map(rowToJob).filter(Boolean) as JobRecord<any>[];
			if (rows.length) return rows;
		} catch {
			// Fallback for adapters without UPDATE ... RETURNING support.
		}

		const candidateRows = asRows(await this.db.execute(select));
		const claimed: JobRecord<any>[] = [];
		for (const candidate of candidateRows) {
			const id = candidate.id ?? candidate[0];
			const affected = await this.db.execute(
				`${update}='${String(id).replace(/'/g, "''")}' AND ${predicate}`
			);
			const count =
				typeof affected === 'number'
					? affected
					: ((affected as any)?.changes ?? (affected as any)?.rowCount ?? 0);
			if (count > 0) {
				const full = asRows(
					await this.db.execute(
						`SELECT * FROM ${this.table} WHERE id='${String(id).replace(/'/g, "''")}'`
					)
				)[0];
				const job = rowToJob(full);
				if (job) claimed.push(job);
			}
		}
		return claimed;
	}

	async claimNext(queues?: string[]) {
		return (await this.claimDue({ queues, limit: 1 }))[0] ?? null;
	}

	async ack(job: JobRecord<any>) {
		await this.save({ ...job, status: 'completed', completedAt: new Date(), error: undefined });
	}

	async release(job: JobRecord<any>, availableAt: Date) {
		await this.save({ ...job, status: 'pending', availableAt, processedAt: undefined });
	}

	async fail(job: JobRecord<any>, error: string) {
		await this.save({ ...job, status: 'failed', failedAt: new Date(), error });
	}

	/** Atomically claim a cron slot for `windowMs`, preventing duplicate ticks across workers. */
	async claimCronSlot(key: string, windowMs: number): Promise<boolean> {
		await this.init();
		if (!this.cronInitialized) {
			for (const stmt of getQueueCronSchemaSQL({ cronTable: 'omni_cron_runs' })) {
				await this.db.execute(stmt);
			}
			this.cronInitialized = true;
		}
		const now = new Date().toISOString();
		const cutoff = new Date(Date.now() - windowMs).toISOString();
		const countOf = (res: any) =>
			typeof res === 'number' ? res : ((res as any)?.changes ?? (res as any)?.rowCount ?? 0);

		try {
			// Refresh a stale slot atomically.
			const updated = asRows(
				await this.db.execute(
					`UPDATE omni_cron_runs SET ran_at=${esc(now)} WHERE key=${esc(key)} AND ran_at <= ${esc(cutoff)} RETURNING key`
				)
			);
			if (updated.length) return true;
			const inserted = asRows(
				await this.db.execute(
					`INSERT INTO omni_cron_runs (key, ran_at) VALUES (${esc(key)},${esc(now)}) ON CONFLICT(key) DO NOTHING RETURNING key`
				)
			);
			return inserted.length > 0;
		} catch {
			// Fallback for engines without UPDATE/INSERT ... RETURNING support.
			const affected = await this.db.execute(
				`UPDATE omni_cron_runs SET ran_at=${esc(now)} WHERE key=${esc(key)} AND ran_at <= ${esc(cutoff)}`
			);
			if (countOf(affected) > 0) return true;
			const existing = asRows(
				await this.db.execute(`SELECT ran_at FROM omni_cron_runs WHERE key=${esc(key)}`)
			)[0];
			if (!existing) {
				const inserted = await this.db.execute(
					`INSERT INTO omni_cron_runs (key, ran_at) VALUES (${esc(key)},${esc(now)}) ON CONFLICT(key) DO NOTHING`
				);
				const insertedCount = countOf(inserted);
				if (insertedCount > 0) return true;
				// Lost race or unknown affected count: check row state.
				const raced = asRows(
					await this.db.execute(`SELECT ran_at FROM omni_cron_runs WHERE key=${esc(key)}`)
				)[0];
				const ranAt = raced?.ran_at ?? raced?.[0];
				if (!ranAt) return insertedCount === 0 ? true : false;
				if (String(ranAt) === now) return true;
				if (String(ranAt) <= cutoff) {
					const retried = await this.db.execute(
						`UPDATE omni_cron_runs SET ran_at=${esc(now)} WHERE key=${esc(key)} AND ran_at <= ${esc(cutoff)}`
					);
					return countOf(retried) > 0;
				}
				return false;
			}
			return false;
		}
	}

	async recoverStuck(opts: { staleMs?: number } = {}) {
		await this.init();
		const staleMs = opts.staleMs ?? 10 * 60 * 1000;
		const cutoff = new Date(Date.now() - staleMs).toISOString();
		await this.db.execute(
			`UPDATE ${this.table} SET status='pending' WHERE status='processing' AND processed_at <= '${cutoff}'`
		);
	}
}

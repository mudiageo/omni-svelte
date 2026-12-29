import { parseDuration } from '../utils/duration.js';
import { ValidationError, JobMaxAttemptsError, JobTimeoutError } from '../errors.js';
import type {
	Duration,
	JobContext,
	JobDefinition,
	JobDispatchOptions,
	JobHandle,
	JobRecord,
	QueueConfig
} from './types.js';

export type {
	Duration,
	JobContext,
	JobDefinition,
	JobDispatchOptions,
	JobHandle,
	JobRecord,
	QueueConfig,
	QueueDatabaseAdapter
} from './types.js';

let config: Required<Pick<QueueConfig, 'default' | 'driver' | 'concurrency'>> &
	Pick<QueueConfig, 'database' | 'pollIntervalMs'> = {
	default: 'default',
	driver: 'memory',
	concurrency: 1
};
let dbDriver: any = null;
async function getDbDriver(): Promise<any> {
	if (!dbDriver && config.database) {
		const mod = await import('./database-driver.js');
		dbDriver = new mod.DatabaseQueueDriver(config.database);
		await dbDriver.init();
	}
	return dbDriver;
}

const handlers = new Map<string, JobDefinition<any, any>>();
const jobs = new Map<string, JobRecord<any>>();
const pending: string[] = [];
const active = new Set<string>();
const recentUnique = new Map<string, { expiresAt: number; jobId: string }>(); // uniqueKey -> reservation
let draining: Promise<void> | null = null;
let wake: (() => void) | null = null;

function wakeDrain() {
	if (wake) {
		const w = wake;
		wake = null;
		w();
	}
}

function toMs(value: Duration | undefined, fallback = 0): number {
	if (value === undefined) return fallback;
	return parseDuration(value);
}

function normalizeBackoff(backoff: JobDefinition['backoff']): {
	backoffMs: number;
	backoffType: 'fixed' | 'exponential';
} {
	if (backoff === undefined) return { backoffMs: 1000, backoffType: 'fixed' };
	if (typeof backoff === 'number') return { backoffMs: backoff, backoffType: 'fixed' };
	return {
		backoffMs: toMs(backoff.delay, 1000),
		backoffType: backoff.type ?? 'fixed'
	};
}

function stableStringify(value: unknown): string {
	if (value === null || typeof value !== 'object') return JSON.stringify(value);
	if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
	const obj = value as Record<string, unknown>;
	const keys = Object.keys(obj).sort();
	return `{${keys.map((k) => JSON.stringify(k) + ':' + stableStringify(obj[k])).join(',')}}`;
}

function makeUniqueKey(name: string, data: unknown): string {
	return `${name}:${stableStringify(data)}`;
}

function parseSchema<T>(name: string, schema: JobDefinition<T, any>['schema'], data: unknown): T {
	if (!schema) return data as T;
	try {
		return schema.parse(data);
	} catch (err: any) {
		const issues = Array.isArray(err?.issues)
			? err.issues.map((i: any) => ({
					path: Array.isArray(i.path) ? i.path : [],
					message: String(i.message ?? 'Invalid')
				}))
			: [{ path: [], message: err instanceof Error ? err.message : String(err) }];
		throw new ValidationError(issues);
	}
}

export function configureQueue(next: QueueConfig): void {
	config = {
		default: next.default ?? config.default,
		driver: next.driver ?? config.driver,
		concurrency: next.concurrency ?? config.concurrency,
		database: next.database ?? config.database,
		pollIntervalMs: next.pollIntervalMs ?? config.pollIntervalMs
	};
	dbDriver = null;
}

export function getQueueConfig(): Readonly<typeof config> {
	return config;
}

function scheduleDrain(): void {
	if (config.driver !== 'memory') return;
	if (!draining) {
		draining = (async () => {
			try {
				await drainQueue();
			} finally {
				draining = null;
				if (pending.some((id) => jobs.get(id)?.status === 'pending')) scheduleDrain();
			}
		})();
	}
}

export async function drainQueue(): Promise<void> {
	// Process until no pending jobs are available now.
	// eslint-disable-next-line no-constant-condition
	while (true) {
		const now = Date.now();
		const nextId = pending.find((id) => {
			const job = jobs.get(id);
			return job && job.status === 'pending' && job.availableAt.getTime() <= now && !active.has(id);
		});
		if (!nextId) {
			// If there are delayed jobs, wait for the earliest one.
			const delayed = pending
				.map((id) => jobs.get(id))
				.filter((j): j is JobRecord<any> => !!j && j.status === 'pending')
				.sort((a, b) => a.availableAt.getTime() - b.availableAt.getTime())[0];
			if (!delayed) return;
			const waitMs = delayed.availableAt.getTime() - Date.now();
			if (waitMs > 0) {
				await new Promise<void>((resolve) => {
					const t = setTimeout(() => {
						if (wake === resolve) wake = null;
						resolve();
					}, waitMs);
					wake = () => {
						clearTimeout(t);
						wake = null;
						resolve();
					};
				});
			}
			continue;
		}
		await runJob(nextId);
	}
}

async function runJob(jobId: string): Promise<void> {
	const job = jobs.get(jobId);
	if (!job || job.status !== 'pending') return;
	const def = handlers.get(job.name);
	if (!def) {
		job.status = 'failed';
		job.failedAt = new Date();
		job.error = `No handler registered for job: ${job.name}`;
		return;
	}

	job.status = 'processing';
	job.processedAt = new Date();
	job.attempts += 1;
	active.add(jobId);
	await persistJob(job);

	const controller = new AbortController();
	let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
	const timeoutMs = job.timeoutMs;
	try {
		const timeoutPromise = timeoutMs
			? new Promise<never>((_, reject) => {
					timeoutHandle = setTimeout(() => {
						controller.abort();
						reject(new JobTimeoutError(job.name, timeoutMs));
					}, timeoutMs);
				})
			: null;

		const resultPromise = Promise.resolve(
			def.handle({
				data: job.data,
				job,
				attempt: job.attempts,
				signal: controller.signal
			} as JobContext<any>)
		);
		const result = timeoutPromise
			? await Promise.race([resultPromise, timeoutPromise])
			: await resultPromise;

		job.status = 'completed';
		job.completedAt = new Date();
		active.delete(jobId);
		removePending(jobId);
		await persistJob(job);
		await def.completed?.({ data: job.data, result, job });
	} catch (error) {
		active.delete(jobId);
		if (job.attempts < job.maxAttempts) {
			job.status = 'pending';
			const delay =
				job.backoffType === 'exponential'
					? job.backoffMs * Math.max(1, 2 ** (job.attempts - 1))
					: job.backoffMs;
			job.availableAt = new Date(Date.now() + delay);
			await persistJob(job);
			scheduleDrain();
			return;
		}

		job.status = 'failed';
		job.failedAt = new Date();
		job.error = error instanceof Error ? error.message : String(error);
		removePending(jobId);
		await persistJob(job);
		const finalError =
			error instanceof JobTimeoutError
				? error
				: new JobMaxAttemptsError(job.name, job.attempts, error);
		try {
			await def.failed?.({ data: job.data, error: finalError, attempts: job.attempts, job });
		} finally {
			// swallow failed hook error; original failure is represented in job record
		}
	} finally {
		if (timeoutHandle) clearTimeout(timeoutHandle);
	}
}

async function persistJob(job: JobRecord<any>): Promise<void> {
	if (config.driver === 'database' && config.database) {
		try {
			const db = await getDbDriver();
			if (db) await db.save(job);
		} catch (e) {
			console.warn('[omni] queue db persist failed:', e);
		}
	}
}

function removePending(jobId: string): void {
	const idx = pending.indexOf(jobId);
	if (idx >= 0) pending.splice(idx, 1);
}

export async function enqueue<T>(
	name: string,
	data: T,
	options: JobDispatchOptions = {}
): Promise<JobRecord<T>> {
	const def = handlers.get(name);
	if (!def && config.driver !== 'memory') {
		// For non-memory drivers we may enqueue by name; for now keep simple.
	}
	const parsed = def ? parseSchema(name, def.schema, data) : data;
	const now = Date.now();
	const uniqueForMs =
		options.uniqueFor !== undefined
			? toMs(options.uniqueFor)
			: def?.uniqueFor !== undefined
				? toMs(def.uniqueFor)
				: undefined;
	const uniqueKey = uniqueForMs ? makeUniqueKey(name, parsed) : undefined;
	if (uniqueKey) {
		const reserved = recentUnique.get(uniqueKey);
		if (reserved && reserved.expiresAt > now) {
			const existing = jobs.get(reserved.jobId);
			if (existing) return existing as JobRecord<T>;
		}
	}

	const attempts = options.attempts ?? def?.attempts ?? 3;
	const backoff = options.backoff ?? def?.backoff;
	const normalizedBackoff = normalizeBackoff(backoff);
	const timeout = options.timeout ?? def?.timeout;

	const job: JobRecord<T> = {
		id: crypto.randomUUID(),
		name,
		data: parsed,
		queue: options.queue ?? def?.queue ?? config.default,
		status: 'pending',
		attempts: 0,
		maxAttempts: Math.max(1, attempts),
		priority: options.priority ?? 0,
		timeoutMs: timeout !== undefined ? toMs(timeout) : undefined,
		backoffMs: normalizedBackoff.backoffMs,
		backoffType: normalizedBackoff.backoffType,
		createdAt: new Date(now),
		availableAt: new Date(now + toMs(options.delay, 0)),
		uniqueKey
	};
	jobs.set(job.id, job as JobRecord<any>);
	pending.push(job.id);
	pending.sort((a, b) => (jobs.get(b)?.priority ?? 0) - (jobs.get(a)?.priority ?? 0));
	if (uniqueKey && uniqueForMs) {
		recentUnique.set(uniqueKey, { expiresAt: now + uniqueForMs, jobId: job.id });
	}

	if (config.driver === 'database' && (config as any).database) {
		try {
			const db = await getDbDriver();
			if (db) await db.save(job);
		} catch (e) {
			console.warn('[omni] queue db save failed:', e);
		}
	}

	if (config.driver === 'memory' || config.driver === 'database') {
		wakeDrain();
		scheduleDrain();
	} else {
		console.warn(
			`[omni] queue driver '${config.driver}' not fully implemented; job '${name}' was enqueued in memory fallback.`
		);
		wakeDrain();
		scheduleDrain();
	}

	return job;
}

const cronTimers: Array<ReturnType<typeof setInterval>> = [];
function parseCronToMs(expr: string): number | null {
	const m = expr.match(/^@every\s+(\d+)(ms|s|m|h|d)$/);
	if (m) return toMs(`${m[1]}${m[2]}` as any);
	const min = expr.match(/^\*\/(\d+)\s+\*\s+\*\s+\*\s+\*$/);
	if (min) return Number(min[1]) * 60_000;
	return null;
}
export function registerCron(name: string, expr: string, input: any = {}) {
	const ms = parseCronToMs(expr);
	if (!ms) {
		console.warn(
			`[omni] cron '${expr}' for job '${name}' not scheduled (unsupported). Use @every 5m or */5 * * * *.`
		);
		return () => {};
	}
	const t = setInterval(() => {
		void enqueue(name, input).catch(console.error);
	}, ms);
	cronTimers.push(t);
	return () => clearInterval(t);
}

export function defineJob<
	TSchema extends { parse: (input: unknown) => any } | undefined = undefined,
	TResult = unknown
>(
	def: Omit<
		JobDefinition<TSchema extends { parse: (input: unknown) => infer T } ? T : unknown, TResult>,
		'schema'
	> & {
		schema?: TSchema;
		cron?: string;
		cronInput?: TSchema extends { parse: (input: unknown) => infer T } ? T : unknown;
	}
): JobHandle<TSchema extends { parse: (input: unknown) => infer T } ? T : unknown, TResult> & {
	options: any;
} {
	type TInput = TSchema extends { parse: (input: unknown) => infer T } ? T : unknown;
	const definition = def as unknown as JobDefinition<TInput, TResult> & {
		cron?: string;
		cronInput?: any;
	};
	if (!definition.name) throw new Error('defineJob: name is required');
	if (typeof definition.handle !== 'function')
		throw new Error(`defineJob(${definition.name}): handle is required`);
	handlers.set(definition.name, definition as JobDefinition<any, any>);
	if (definition.cron) registerCron(definition.name, definition.cron, definition.cronInput ?? {});

	return {
		name: definition.name,
		options: definition,
		dispatch: (data: TInput, options?: JobDispatchOptions) =>
			enqueue<TInput>(definition.name, data, options),
		dispatchMany: async (items: TInput[], options?: JobDispatchOptions) =>
			Promise.all(items.map((item) => enqueue<TInput>(definition.name, item, options))),
		enqueue: (data: TInput, options?: JobDispatchOptions) =>
			enqueue<TInput>(definition.name, data, options)
	} as any;
}

// Low-level compat API (old stub)
export async function dispatch<T = any>(
	name: string,
	data: T,
	options: JobDispatchOptions = {}
): Promise<JobRecord<T>> {
	return enqueue(name, data, options);
}

export function getQueueStatus(): {
	pending: number;
	processing: number;
	completed: number;
	failed: number;
} {
	const all = [...jobs.values()];
	return {
		pending: all.filter((j) => j.status === 'pending').length,
		processing: all.filter((j) => j.status === 'processing').length,
		completed: all.filter((j) => j.status === 'completed').length,
		failed: all.filter((j) => j.status === 'failed').length
	};
}

function hydrateDbJob(row: JobRecord<any>, def: JobDefinition<any, any>): JobRecord<any> {
	const backoff = (def as any)?.backoff;
	return {
		...row,
		status: 'pending', // DB is already claimed; runJob will transition to processing
		maxAttempts: Number(row.maxAttempts ?? def?.attempts ?? 1),
		priority: Number(row.priority ?? 0),
		backoffMs:
			row.backoffMs ??
			(typeof backoff === 'number' ? backoff : backoff?.delay ? toMs(backoff.delay) : 0),
		backoffType: (row.backoffType ?? backoff?.type ?? 'fixed') as 'fixed' | 'exponential',
		timeoutMs: row.timeoutMs ?? (def?.timeout !== undefined ? toMs(def.timeout) : undefined),
		createdAt: row.createdAt ? new Date(row.createdAt) : new Date(),
		availableAt: row.availableAt ? new Date(row.availableAt) : new Date()
	};
}

async function claimDueJobsFromDb(queues?: string[], limit = 20): Promise<JobRecord<any>[]> {
	if (config.driver !== 'database' || !config.database) return [];
	const db = await getDbDriver();
	if (!db?.claimDue) return [];
	const claimed: JobRecord<any>[] = [];
	for (const row of await db.claimDue({ queues, limit })) {
		const def = handlers.get(row.name);
		if (!def) continue;
		const rec = hydrateDbJob(row, def);
		// DB already incremented attempts; keep local attempts one behind so runJob's increment matches DB.
		rec.attempts = Math.max(0, Number(row.attempts ?? 1) - 1);
		jobs.set(rec.id, rec);
		claimed.push(rec);
	}
	return claimed;
}

export async function processPendingJobsOnce({
	queues,
	concurrency = 1
}: { queues?: string[]; concurrency?: number } = {}) {
	let ran = 0;
	for (const id of [...pending]) {
		if (ran >= concurrency) break;
		const job = jobs.get(id);
		if (!job || job.status !== 'pending') continue;
		if (queues && !queues.includes(job.queue)) continue;
		if (job.availableAt.getTime() > Date.now()) continue;
		await runJob(id);
		ran++;
	}
	if (config.driver === 'database' && ran < concurrency) {
		const claimed = await claimDueJobsFromDb(queues, concurrency - ran);
		for (const rec of claimed) {
			if (ran >= concurrency) break;
			await runJob(rec.id);
			ran++;
		}
	}
	return ran;
}

export function chain(...steps: Array<{ name: string; data: any; options?: JobDispatchOptions }>) {
	return {
		async dispatch() {
			let last: any = null;
			for (const step of steps) {
				const record = await enqueue(
					step.name,
					{ ...(step.data ?? {}), __chainPrev: last },
					step.options
				);
				await drainQueue();
				last = jobs.get(record.id);
			}
			return last;
		}
	};
}

export async function batch<T>(name: string, items: T[], options: JobDispatchOptions = {}) {
	const records = await Promise.all(items.map((item) => enqueue(name, item, options)));
	return { records, size: records.length };
}

export function __resetQueueForTests(): void {
	jobs.clear();
	pending.length = 0;
	active.clear();
	recentUnique.clear();
	handlers.clear();
	for (const t of cronTimers) clearInterval(t);
	cronTimers.length = 0;
	config = { default: 'default', driver: 'memory', concurrency: 1 };
	dbDriver = null;
	draining = null;
	wake = null;
}

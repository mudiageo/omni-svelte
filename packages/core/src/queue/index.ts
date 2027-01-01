import { parseDuration } from '../utils/duration.js';
import { parseCron } from './cron.js';
import type { CronSchedule } from './cron.js';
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
	QueueDatabaseAdapter,
	RedisQueueConfig
} from './types.js';

export {
	getQueueJobsSchemaSQL,
	getQueueCronSchemaSQL,
	getQueueSchemaSQL,
	QUEUE_JOBS_TABLE,
	QUEUE_CRON_RUNS_TABLE
} from './schema.js';
export type { QueueSchemaDialect, QueueSchemaOptions } from './schema.js';

let config: Required<Pick<QueueConfig, 'default' | 'driver' | 'concurrency'>> &
	Pick<QueueConfig, 'database' | 'pollIntervalMs' | 'redis' | 'hooks'> = {
	default: 'default',
	driver: 'memory',
	concurrency: 1
};
let dbDriver: any = null;
let redisDriver: any = null;

async function getRedisDriver(): Promise<any> {
	if (!redisDriver) {
		const mod = await import('./redis-driver.js');
		redisDriver = new mod.RedisQueueDriver(
			config.redis ?? {},
			config.redis?.queueName ?? config.default
		);
	}
	return redisDriver;
}
async function getDbDriver(): Promise<any> {
	if (!dbDriver && config.database) {
		const mod = await import('./database-driver.js');
		dbDriver = new mod.DatabaseQueueDriver(config.database);
		await dbDriver.init();
	}
	return dbDriver;
}

async function getDbDriverFor(options: Pick<JobDispatchOptions, 'db' | 'tx'>): Promise<any> {
	const adapter = options.db ?? options.tx;
	if (adapter) {
		const mod = await import('./database-driver.js');
		const d = new mod.DatabaseQueueDriver(adapter as any);
		await d.init();
		return d;
	}
	return getDbDriver();
}

const handlers = new Map<string, JobDefinition<any, any>>();
const jobs = new Map<string, JobRecord<any>>();
const pending: string[] = [];
const active = new Set<string>();
const recentUnique = new Map<string, { expiresAt: number; jobId: string }>(); // uniqueKey -> reservation
let draining: Promise<void> | null = null;
const wakes = new Set<() => void>();

function wakeDrain() {
	for (const w of [...wakes]) {
		wakes.delete(w);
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
		pollIntervalMs: next.pollIntervalMs ?? config.pollIntervalMs,
		redis: next.redis ?? config.redis,
		hooks: next.hooks ?? config.hooks
	};
	dbDriver = null;
	redisDriver = null;
}

export function getQueueConfig(): Readonly<typeof config> {
	return config;
}

function scheduleDrain(): void {
	if (config.driver !== 'memory') return;
	void drainQueue();
}

async function drainLoop(): Promise<void> {
	// Process until no pending jobs are available now.
	// eslint-disable-next-line no-constant-condition
	while (true) {
		const now = Date.now();
		const capacity = Math.max(1, config.concurrency) - active.size;
		const ready: string[] = [];
		if (capacity > 0) {
			for (const id of pending) {
				if (ready.length >= capacity) break;
				const job = jobs.get(id);
				if (
					job &&
					job.status === 'pending' &&
					job.availableAt.getTime() <= now &&
					!active.has(id)
				) {
					ready.push(id);
				}
			}
		}
		if (ready.length > 0) {
			await Promise.allSettled(ready.map((id) => runJob(id)));
			continue;
		}

		if (active.size > 0) {
			// Wait for an in-flight job to wake us.
			await new Promise<void>((resolve) => {
				wakes.add(resolve);
			});
			continue;
		}

		// If there are delayed jobs, wait for the earliest one.
		const delayed = pending
			.map((id) => jobs.get(id))
			.filter((j): j is JobRecord<any> => !!j && j.status === 'pending')
			.sort((a, b) => a.availableAt.getTime() - b.availableAt.getTime())[0];
		if (!delayed) return;
		const waitMs = delayed.availableAt.getTime() - Date.now();
		if (waitMs > 0) {
			await new Promise<void>((resolve) => {
				let wake!: () => void;
				const t = setTimeout(() => {
					wakes.delete(wake);
					resolve();
				}, waitMs);
				(t as any)?.unref?.();
				wake = () => {
					clearTimeout(t);
					wakes.delete(wake);
					resolve();
				};
				wakes.add(wake);
			});
		}
	}
}

export async function drainQueue(): Promise<void> {
	if (config.driver !== 'memory') return;
	if (draining) {
		await draining;
		if (pending.some((id) => jobs.get(id)?.status === 'pending')) return drainQueue();
		return;
	}
	draining = (async () => {
		try {
			await drainLoop();
		} finally {
			draining = null;
		}
	})();
	await draining;
	if (pending.some((id) => jobs.get(id)?.status === 'pending')) return drainQueue();
}

async function runJob(jobId: string): Promise<void> {
	const job = jobs.get(jobId);
	if (!job || job.status !== 'pending') return;
	const def = handlers.get(job.name);
	if (!def) {
		job.status = 'failed';
		job.failedAt = new Date();
		job.error = `No handler registered for job: ${job.name}`;
		removePending(jobId);
		wakeDrain();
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
				signal: controller.signal,
				meta: job.meta
			} as JobContext<any>)
		);
		const result = timeoutPromise
			? await Promise.race([resultPromise, timeoutPromise])
			: await resultPromise;

		job.status = 'completed';
		job.result = result;
		job.completedAt = new Date();
		active.delete(jobId);
		removePending(jobId);
		if (job.uniqueKey) {
			const u = recentUnique.get(job.uniqueKey);
			if (u?.jobId === job.id && u.expiresAt === Infinity) recentUnique.delete(job.uniqueKey);
		}
		await persistJob(job);
		wakeDrain();
		pruneJobs();
		await config.hooks?.onComplete?.(job as any);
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
			wakeDrain();
			scheduleDrain();
			return;
		}

		job.status = 'failed';
		job.failedAt = new Date();
		job.error = error instanceof Error ? error.message : String(error);
		removePending(jobId);
		if (job.uniqueKey) {
			const u = recentUnique.get(job.uniqueKey);
			if (u?.jobId === job.id) recentUnique.delete(job.uniqueKey);
		}
		await persistJob(job);
		wakeDrain();
		pruneJobs();
		const finalError =
			error instanceof JobTimeoutError
				? error
				: new JobMaxAttemptsError(job.name, job.attempts, error);
		try {
			await config.hooks?.onFail?.(job as any, finalError);
		} catch {
			// ignore hook errors
		}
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

const MAX_RETAINED_JOBS = 1000;
function pruneExpiredUnique(now = Date.now()): void {
	for (const [k, v] of recentUnique) {
		if (v.expiresAt <= now) recentUnique.delete(k);
	}
}
function pruneJobs(): void {
	pruneExpiredUnique();
	if (jobs.size <= MAX_RETAINED_JOBS) return;
	const terminal = [...jobs.values()]
		.filter((j) => j.status === 'completed' || j.status === 'failed')
		.sort(
			(a, b) =>
				(a.completedAt ?? a.failedAt ?? a.createdAt).getTime() -
				(b.completedAt ?? b.failedAt ?? b.createdAt).getTime()
		);
	for (const j of terminal) {
		if (jobs.size <= MAX_RETAINED_JOBS) break;
		jobs.delete(j.id);
		if (j.uniqueKey) {
			const u = recentUnique.get(j.uniqueKey);
			if (u?.jobId === j.id) recentUnique.delete(j.uniqueKey);
		}
	}
}

export async function enqueue<T>(
	name: string,
	data: T,
	options: JobDispatchOptions = {}
): Promise<JobRecord<T>> {
	const def = handlers.get(name);
	const parsed = def ? parseSchema(name, def.schema, data) : data;
	const now = Date.now();
	const requestedId = options.id;
	const dedupeKey = options.dedupeKey ?? options.uniqueKey;
	const meta = options.meta;
	const uniqueForMs =
		options.uniqueFor !== undefined
			? toMs(options.uniqueFor)
			: def?.uniqueFor !== undefined
				? toMs(def.uniqueFor)
				: undefined;
	const uniqueKey =
		dedupeKey ?? (uniqueForMs !== undefined ? makeUniqueKey(name, parsed) : undefined);

	if (requestedId) {
		const existingById = jobs.get(requestedId);
		if (existingById) return existingById as JobRecord<T>;
		if (config.driver === 'database' && (options.db || options.tx || config.database)) {
			const db = await getDbDriverFor(options);
			const existing = await db?.findById?.(requestedId);
			if (existing) return existing as JobRecord<T>;
		}
	}
	if (uniqueKey) {
		const reserved = recentUnique.get(uniqueKey);
		if (reserved && (reserved.expiresAt === Infinity || reserved.expiresAt > now)) {
			const existing = jobs.get(reserved.jobId);
			if (existing && (existing.status === 'pending' || existing.status === 'processing')) {
				return existing as JobRecord<T>;
			}
			recentUnique.delete(uniqueKey);
		}
		if (config.driver === 'memory') {
			const existing = [...jobs.values()].find(
				(j) => j.uniqueKey === uniqueKey && (j.status === 'pending' || j.status === 'processing')
			);
			if (existing) return existing as JobRecord<T>;
		}
		if (config.driver === 'database' && (options.db || options.tx || config.database)) {
			const db = await getDbDriverFor(options);
			const existing =
				uniqueForMs !== undefined
					? await db?.findRecentUnique?.(uniqueKey, new Date(now - uniqueForMs))
					: await db?.findActiveByUniqueKey?.(uniqueKey);
			if (existing) return existing as JobRecord<T>;
		}
	}

	const attempts = options.attempts ?? def?.attempts ?? 3;
	const backoff = options.backoff ?? def?.backoff;
	const normalizedBackoff = normalizeBackoff(backoff);
	const timeout = options.timeout ?? def?.timeout;

	const job: JobRecord<T> = {
		id: requestedId ?? crypto.randomUUID(),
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
		uniqueKey,
		...(meta ? { meta } : {})
	};

	// Non-memory drivers persist to their backend; do not pollute in-memory pending queue.
	if (config.driver === 'redis') {
		const driver = await getRedisDriver();
		await driver.enqueue(job);
		await config.hooks?.onEnqueue?.(job as any);
		return job;
	}

	if (config.driver === 'database') {
		if (!(options.db || options.tx || config.database))
			throw new Error('[omni] queue database driver is not configured');
		const db = await getDbDriverFor(options);
		if (!db) throw new Error('[omni] queue database driver is not configured');
		await db.save(job);
		await config.hooks?.onEnqueue?.(job as any);
		return job;
	}

	jobs.set(job.id, job as JobRecord<any>);
	pending.push(job.id);
	pending.sort((a, b) => (jobs.get(b)?.priority ?? 0) - (jobs.get(a)?.priority ?? 0));
	if (uniqueKey) {
		recentUnique.set(uniqueKey, {
			expiresAt: uniqueForMs !== undefined ? now + uniqueForMs : Infinity,
			jobId: job.id
		});
	}
	await config.hooks?.onEnqueue?.(job as any);

	wakeDrain();
	scheduleDrain();

	return job;
}

const cronTimers = new Set<ReturnType<typeof setTimeout>>();
export interface CronOptions {
	/** IANA timezone name (e.g. 'Africa/Lagos', 'UTC'). Defaults to local time. */
	timezone?: string;
	/** Dedupe window for cron ticks (defaults to one interval or 60s). */
	uniqueFor?: Duration;
}

export function registerCron(name: string, expr: string, input: any = {}, opts: CronOptions = {}) {
	const schedule: CronSchedule | null = parseCron(expr, opts.timezone);
	if (!schedule) {
		console.warn(`[omni] cron '${expr}' for job '${name}' not scheduled (unsupported expression).`);
		return () => {};
	}
	let stopped = false;
	let timer: ReturnType<typeof setTimeout> | undefined;
	const tick = () => {
		if (stopped) return;
		const now = new Date();
		const next = schedule.next(now);
		const delay = Math.max(0, next.getTime() - now.getTime());
		timer = setTimeout(() => {
			cronTimers.delete(timer!);
			if (stopped) return;
			const slot = next.getTime();
			const uniqueForMs =
				opts.uniqueFor !== undefined
					? toMs(opts.uniqueFor)
					: Math.max(schedule.intervalMs ?? 60_000, 60_000);
			const uniqueKey = `cron:${name}:${slot}`;
			void (async () => {
				if (config.driver === 'database' && config.database) {
					const db = await getDbDriver();
					if (db?.claimCronSlot && !(await db.claimCronSlot(uniqueKey, uniqueForMs))) return;
				}
				await enqueue(name, input, { uniqueKey, uniqueFor: uniqueForMs });
			})().catch(console.error);
			tick();
		}, delay);
		cronTimers.add(timer);
	};
	tick();
	const stop = () => {
		stopped = true;
		if (timer) {
			clearTimeout(timer);
			cronTimers.delete(timer);
		}
	};
	return stop;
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
		cronOptions?: CronOptions;
	}
): JobHandle<TSchema extends { parse: (input: unknown) => infer T } ? T : unknown, TResult> & {
	options: any;
} {
	type TInput = TSchema extends { parse: (input: unknown) => infer T } ? T : unknown;
	const definition = def as unknown as JobDefinition<TInput, TResult> & {
		cron?: string;
		cronInput?: any;
		cronOptions?: CronOptions;
	};
	if (!definition.name) throw new Error('defineJob: name is required');
	if (typeof definition.handle !== 'function')
		throw new Error(`defineJob(${definition.name}): handle is required`);
	handlers.set(definition.name, definition as JobDefinition<any, any>);
	if (definition.cron)
		registerCron(
			definition.name,
			definition.cron,
			definition.cronInput ?? {},
			definition.cronOptions
		);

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
		if (!def) {
			// Release orphaned claims so they don't stay stuck in processing.
			const orphan: JobRecord<any> = {
				...row,
				status: 'failed',
				failedAt: new Date(),
				error: `No handler registered for job: ${row.name}`,
				attempts: Number(row.attempts ?? 1),
				maxAttempts: Number(row.maxAttempts ?? 1),
				createdAt: row.createdAt ? new Date(row.createdAt) : new Date(),
				availableAt: row.availableAt ? new Date(row.availableAt) : new Date(),
				priority: Number(row.priority ?? 0),
				backoffMs: Number(row.backoffMs ?? 0),
				backoffType: (row.backoffType ?? 'fixed') as 'fixed' | 'exponential'
			};
			jobs.set(orphan.id, orphan);
			await db.save?.(orphan);
			continue;
		}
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
	const limit = Math.max(1, concurrency);
	const selected: string[] = [];
	const now = Date.now();

	if (config.driver === 'database') {
		const claimed = await claimDueJobsFromDb(queues, limit);
		for (const rec of claimed) selected.push(rec.id);
		await Promise.allSettled(selected.map((id) => runJob(id)));
		return selected.length;
	}

	for (const id of [...pending]) {
		if (selected.length >= limit) break;
		const job = jobs.get(id);
		if (!job || job.status !== 'pending') continue;
		if (queues && !queues.includes(job.queue)) continue;
		if (job.availableAt.getTime() > now) continue;
		selected.push(id);
	}
	await Promise.allSettled(selected.map((id) => runJob(id)));
	return selected.length;
}

/** Start a BullMQ-backed worker for driver='redis'. */
export async function startRedisWorker(
	opts: {
		queues?: string[];
		concurrency?: number;
	} = {}
): Promise<{ stop(): Promise<void> }> {
	const driver = await getRedisDriver();
	return driver.start(handlers, opts);
}

/** Reset jobs left in `processing` past `staleMs` back to `pending` (database driver only). */
export async function recoverStuckJobs(staleMs = 10 * 60 * 1000): Promise<void> {
	if (config.driver !== 'database' || !config.database) return;
	const db = await getDbDriver();
	await db?.recoverStuck?.({ staleMs });
}

export interface ChainStep<T = any> {
	name: string;
	data?: T | ((ctx: { result: any; chainId: string; index: number }) => T | Promise<T>);
	options?: JobDispatchOptions;
}

export interface ChainResult {
	chainId: string;
	status: 'completed' | 'failed';
	jobs: JobRecord<any>[];
	result: any;
	failedAt?: number;
	error?: string;
}

/** Run jobs sequentially, passing each step's result into the next. Stops on failure. */
export function chain(...steps: ChainStep<any>[]) {
	return {
		async dispatch(): Promise<ChainResult> {
			const chainId = crypto.randomUUID();
			const records: JobRecord<any>[] = [];
			let prevResult: any = null;
			for (let i = 0; i < steps.length; i++) {
				const step = steps[i];
				const data =
					typeof step.data === 'function'
						? await (step.data as any)({ result: prevResult, chainId, index: i })
						: step.data;
				const payload = {
					...(data ?? {}),
					__chainPrev: prevResult,
					__chainId: chainId,
					__chainStep: i
				};
				const record = await enqueue(step.name, payload, step.options);
				await drainQueue();
				const finished = jobs.get(record.id) ?? record;
				records.push(finished);
				if (finished.status === 'failed') {
					return {
						chainId,
						status: 'failed',
						jobs: records,
						result: prevResult,
						failedAt: i,
						error: finished.error
					};
				}
				prevResult = finished.result;
			}
			return { chainId, status: 'completed', jobs: records, result: prevResult };
		}
	};
}

export interface BatchOptions extends JobDispatchOptions {
	onComplete?: (result: BatchResult) => Promise<void> | void;
	onFailure?: (result: BatchResult) => Promise<void> | void;
}

export interface BatchProgress {
	total: number;
	pending: number;
	processing: number;
	completed: number;
	failed: number;
}

export interface BatchResult {
	records: JobRecord<any>[];
	progress: BatchProgress;
}

/** Get the current record for a dispatched job (memory or database). */
export async function getJob(id: string): Promise<JobRecord<any> | undefined> {
	const local = jobs.get(id);
	if (local) return local;
	if (config.driver === 'database' && config.database) {
		const db = await getDbDriver();
		const res = await db?.findById?.(id);
		if (res) {
			jobs.set(res.id, res);
			return res;
		}
	}
	return undefined;
}

export async function listJobs(
	opts: { status?: JobRecord['status']; queue?: string; limit?: number; offset?: number } = {}
): Promise<JobRecord<any>[]> {
	if (config.driver === 'database' && config.database) {
		const db = await getDbDriver();
		const rows = await db?.list?.(opts);
		if (Array.isArray(rows)) return rows;
	}
	const all = [...jobs.values()].filter(
		(j) => (!opts.status || j.status === opts.status) && (!opts.queue || j.queue === opts.queue)
	);
	all.sort((a, b) => +new Date(b.createdAt) - +new Date(a.createdAt));
	const offset = Math.max(0, opts.offset ?? 0);
	const limit = Math.max(1, Math.min(500, opts.limit ?? 50));
	return all.slice(offset, offset + limit);
}

export async function listFailedJobs(
	opts: { queue?: string; limit?: number; offset?: number } = {}
): Promise<JobRecord<any>[]> {
	return listJobs({ ...opts, status: 'failed' });
}

export async function retryJob(id: string): Promise<JobRecord<any> | null> {
	const job = await getJob(id);
	if (!job) return null;
	job.status = 'pending';
	job.error = undefined;
	job.failedAt = undefined;
	job.completedAt = undefined;
	job.processedAt = undefined;
	job.availableAt = new Date();
	jobs.set(job.id, job);
	if (config.driver === 'database' && config.database) {
		const db = await getDbDriver();
		await db?.save?.(job);
	} else {
		removePending(job.id);
		pending.push(job.id);
		pending.sort((a, b) => (jobs.get(b)?.priority ?? 0) - (jobs.get(a)?.priority ?? 0));
	}
	wakeDrain();
	scheduleDrain();
	return job;
}

export function batchProgress(records: JobRecord<any>[]): BatchProgress {
	const progress: BatchProgress = {
		total: records.length,
		pending: 0,
		processing: 0,
		completed: 0,
		failed: 0
	};
	for (const rec of records) {
		const status = jobs.get(rec.id)?.status ?? rec.status;
		progress[status] += 1;
	}
	return progress;
}

/** Dispatch a batch of jobs and optionally wait for progress/completion callbacks. */
export async function batch<T>(
	name: string,
	items: T[],
	options: BatchOptions = {}
): Promise<{
	records: JobRecord<T>[];
	size: number;
	progress: () => BatchProgress;
	wait: () => Promise<BatchResult>;
}> {
	const { onComplete, onFailure, ...dispatchOptions } = options;
	const records = await Promise.all(items.map((item) => enqueue(name, item, dispatchOptions)));
	const refresh = async () => Promise.all(records.map((r) => getJob(r.id)));
	const snapshot = (current: JobRecord<any>[]): BatchResult => ({
		records: current,
		progress: batchProgress(current)
	});
	const wait = async (): Promise<BatchResult> => {
		let current = await refresh();
		while (current.some((r) => r.status === 'pending' || r.status === 'processing')) {
			await new Promise((r) => setTimeout(r, 25));
			current = await refresh();
		}
		const result = snapshot(current);
		if (result.progress.failed > 0) await onFailure?.(result);
		else await onComplete?.(result);
		return result;
	};
	return {
		records,
		size: records.length,
		progress: () => batchProgress(records),
		wait
	};
}

export function __resetQueueForTests(): void {
	redisDriver = null;
	jobs.clear();
	pending.length = 0;
	active.clear();
	recentUnique.clear();
	handlers.clear();
	for (const t of cronTimers) clearTimeout(t);
	cronTimers.clear();
	config = { default: 'default', driver: 'memory', concurrency: 1 };
	dbDriver = null;
	draining = null;
	wakes.clear();
}

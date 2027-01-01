import { describe, it, expect, beforeEach, vi, afterEach } from 'vite-plus/test';
import { z } from 'zod';
import {
	defineJob,
	configureQueue,
	dispatch,
	getQueueStatus,
	drainQueue,
	processPendingJobsOnce,
	getJob,
	listFailedJobs,
	retryJob,
	__resetQueueForTests,
	getQueueSchemaSQL,
	getQueueJobsSchemaSQL,
	getQueueCronSchemaSQL
} from '../../queue/index.js';
import { JobMaxAttemptsError, JobTimeoutError, ValidationError } from '../../errors.js';

describe('queue (memory)', () => {
	beforeEach(() => {
		__resetQueueForTests();
		configureQueue({ driver: 'memory', default: 'default' });
		vi.useRealTimers();
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it('defines and dispatches a typed job', async () => {
		const seen: string[] = [];
		const job = defineJob({
			name: 'greet',
			schema: z.object({ email: z.string().email() }),
			handle: async ({ data }) => {
				seen.push(data.email);
				return 'ok';
			}
		});

		const record = await job.dispatch({ email: 'a@example.com' });
		await drainQueue();

		expect(record.name).toBe('greet');
		expect(record.status).toMatch(/completed|pending|processing/);
		expect(seen).toEqual(['a@example.com']);
		expect(getQueueStatus().completed).toBe(1);
	});

	it('validates payload with schema', async () => {
		const job = defineJob({
			name: 'validated',
			schema: z.object({ email: z.string().email() }),
			handle: async () => {}
		});

		await expect(job.dispatch({ email: 'nope' } as any)).rejects.toBeInstanceOf(ValidationError);
	});

	it('retries failing jobs and marks failed after max attempts', async () => {
		vi.useFakeTimers();
		let attempts = 0;
		const failed = vi.fn();
		const job = defineJob({
			name: 'flaky',
			attempts: 3,
			backoff: { type: 'fixed', delay: 10 },
			handle: async () => {
				attempts++;
				throw new Error('boom');
			},
			failed
		});

		await job.dispatch({});
		await vi.advanceTimersByTimeAsync(100);
		await drainQueue();

		expect(attempts).toBe(3);
		expect(failed).toHaveBeenCalledTimes(1);
		const err = failed.mock.calls[0][0].error;
		expect(err).toBeInstanceOf(JobMaxAttemptsError);
		expect(getQueueStatus().failed).toBe(1);
	});

	it('times out a slow job', async () => {
		vi.useFakeTimers();
		const failed = vi.fn();
		const job = defineJob({
			name: 'slow',
			timeout: 20,
			attempts: 1,
			handle: async () => {
				await new Promise((r) => setTimeout(r, 100));
			},
			failed
		});

		await job.dispatch({});
		await vi.advanceTimersByTimeAsync(100);
		await drainQueue();

		expect(failed).toHaveBeenCalledTimes(1);
		expect(failed.mock.calls[0][0].error).toBeInstanceOf(JobTimeoutError);
	});

	it('dedupes with uniqueFor', async () => {
		let count = 0;
		const job = defineJob({
			name: 'unique',
			uniqueFor: '1h',
			handle: async () => {
				count++;
			}
		});

		const a = await job.dispatch({ id: 1 });
		const b = await job.dispatch({ id: 1 });
		await drainQueue();

		expect(a.id).toBe(b.id);
		expect(count).toBe(1);
	});

	it('supports low-level dispatch(name,data)', async () => {
		const seen: any[] = [];
		defineJob({
			name: 'low',
			handle: async ({ data }) => {
				seen.push(data);
			}
		});
		await dispatch('low', { x: 1 });
		await drainQueue();
		expect(seen).toEqual([{ x: 1 }]);
	});
});

it('supports batch dispatch', async () => {
	const seen: number[] = [];
	defineJob({
		name: 'batch',
		schema: z.object({ n: z.number() }),
		handle: async ({ data }) => {
			seen.push(data.n);
		}
	});
	const { batch } = await import('../../queue/index.js');
	await batch('batch', [{ n: 1 }, { n: 2 }]);
	await drainQueue();
	expect(seen.sort()).toEqual([1, 2]);
});

it('persists jobs to a database adapter when driver=database', async () => {
	__resetQueueForTests();
	const calls: string[] = [];
	const db = {
		execute: async (sql: string) => {
			calls.push(sql);
			return [];
		}
	};
	configureQueue({ driver: 'database', default: 'default', database: db } as any);
	const job = defineJob({ name: 'dbjob', handle: async () => 'ok' });
	await job.dispatch({ hello: 'world' });
	await drainQueue();
	expect(calls.some((s) => s.includes('CREATE TABLE IF NOT EXISTS'))).toBe(true);
	expect(
		calls.some((s) => s.includes('INSERT INTO') && s.includes('ON CONFLICT(id) DO UPDATE'))
	).toBe(true);
	expect(calls.some((s) => s.includes('dbjob'))).toBe(true);
	__resetQueueForTests();
});

describe('queue (database driver)', () => {
	let sqlite: any;
	let adapter: { execute: (sql: string) => Promise<any> };

	beforeEach(async () => {
		__resetQueueForTests();
		const { DatabaseSync } = await import('node:sqlite');
		sqlite = new DatabaseSync(':memory:');
		adapter = {
			async execute(sql: string) {
				const trimmed = sql.trim();
				if (/^(SELECT|UPDATE .* RETURNING)/i.test(trimmed)) {
					return sqlite.prepare(sql).all();
				}
				sqlite.exec(sql);
				return [];
			}
		};
		configureQueue({ driver: 'database', default: 'default', database: adapter });
	});

	afterEach(() => {
		__resetQueueForTests();
		sqlite?.close();
	});

	it('atomically claims jobs once and persists ack/fail/release', async () => {
		const { DatabaseQueueDriver } = await import('../../queue/database-driver.js');
		const drv = new DatabaseQueueDriver(adapter);
		const now = new Date();
		const rec = {
			id: 'job-1',
			name: 'db-worker',
			data: { n: 1 },
			queue: 'default',
			status: 'pending' as const,
			attempts: 0,
			maxAttempts: 3,
			priority: 0,
			backoffMs: 100,
			backoffType: 'fixed' as const,
			createdAt: now,
			availableAt: now
		};
		await drv.save(rec);

		const claimed = await drv.claimDue({ limit: 2 });
		expect(claimed).toHaveLength(1);
		expect(claimed[0].id).toBe('job-1');
		expect(claimed[0].attempts).toBe(1);
		expect(claimed[0].status).toBe('processing');
		expect(await drv.claimDue({ limit: 2 })).toEqual([]);

		const running = { ...claimed[0], status: 'processing' as const };
		await drv.release(running, new Date(Date.now() + 1000));
		expect(await drv.listDue()).toHaveLength(0); // delayed
		await drv.release(running, new Date());
		expect(await drv.claimNext()).toMatchObject({ id: 'job-1', attempts: 2 });

		await drv.ack({ ...running, status: 'completed' as const, completedAt: new Date() });
		expect(await drv.claimDue()).toEqual([]);
	});

	it('recovers stuck processing jobs', async () => {
		const { DatabaseQueueDriver } = await import('../../queue/database-driver.js');
		const drv = new DatabaseQueueDriver(adapter);
		const old = new Date(Date.now() - 60_000);
		await drv.save({
			id: 'stuck',
			name: 'stuck-job',
			data: {},
			queue: 'default',
			status: 'processing',
			attempts: 1,
			maxAttempts: 3,
			priority: 0,
			backoffMs: 0,
			backoffType: 'fixed',
			createdAt: old,
			availableAt: old,
			processedAt: old
		});
		await drv.recoverStuck({ staleMs: 1000 });
		expect((await drv.listDue()).map((j) => j.id)).toEqual(['stuck']);
	});

	it('processes externally enqueued DB jobs via processPendingJobsOnce', async () => {
		const seen: number[] = [];
		defineJob({
			name: 'external',
			attempts: 1,
			handle: async ({ data }) => {
				seen.push(data.n);
			}
		});
		const { DatabaseQueueDriver } = await import('../../queue/database-driver.js');
		const drv = new DatabaseQueueDriver(adapter);
		const now = new Date();
		await drv.save({
			id: 'ext-1',
			name: 'external',
			data: { n: 42 },
			queue: 'default',
			status: 'pending',
			attempts: 0,
			maxAttempts: 1,
			priority: 0,
			backoffMs: 0,
			backoffType: 'fixed',
			createdAt: now,
			availableAt: now
		});
		const ran = await processPendingJobsOnce({ concurrency: 2 });
		expect(ran).toBe(1);
		expect(seen).toEqual([42]);
		const after = sqlite
			.prepare('SELECT status, attempts, completed_at FROM omni_queue_jobs WHERE id = ?')
			.get('ext-1') as any;
		expect(after.status).toBe('completed');
		expect(after.attempts).toBe(1);
		expect(after.completed_at).toBeTruthy();
	});
});

describe('queue (cron, chains, batches)', () => {
	beforeEach(() => {
		__resetQueueForTests();
		configureQueue({ driver: 'memory', default: 'default' });
		vi.useRealTimers();
	});

	afterEach(() => {
		__resetQueueForTests();
		vi.useRealTimers();
	});

	it('parses @every, aliases, and 5-field cron with timezone', async () => {
		const { parseCron } = await import('../../queue/cron.js');
		const every = parseCron('@every 5m');
		expect(every?.intervalMs).toBe(300_000);
		expect(parseCron('@daily', 'UTC')?.next(new Date('2026-01-01T12:00:00Z'))).toEqual(
			new Date('2026-01-02T00:00:00Z')
		);
		const everyFive = parseCron('*/5 * * * *');
		expect(everyFive?.next(new Date('2026-01-01T12:01:00Z')).toISOString()).toBe(
			'2026-01-01T12:05:00.000Z'
		);
		const weekdayMorning = parseCron('0 9 * * mon-fri', 'UTC');
		// 2026-01-01 is Thursday; next 09:00 UTC is same day
		expect(weekdayMorning?.next(new Date('2026-01-01T08:00:00Z')).toISOString()).toBe(
			'2026-01-01T09:00:00.000Z'
		);
		expect(parseCron('not a cron')).toBeNull();
	});

	it('registers cron jobs and dedupes ticks', async () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date('2026-01-01T12:00:00Z'));
		const seen: number[] = [];
		const job = defineJob({
			name: 'tick',
			cron: '@every 5s',
			handle: async () => {
				seen.push(Date.now());
			}
		});
		expect(job.name).toBe('tick');
		await vi.advanceTimersByTimeAsync(12_000);
		await drainQueue();
		expect(seen.length).toBe(2);
	});

	it('chains jobs by passing previous result and stops on failure', async () => {
		const { chain } = await import('../../queue/index.js');
		const seen: any[] = [];
		defineJob({
			name: 'first',
			attempts: 1,
			handle: async () => ({ value: 10 })
		});
		defineJob({
			name: 'second',
			attempts: 1,
			handle: async ({ data }) => {
				seen.push(data.__chainPrev);
				return data.__chainPrev.value * 2;
			}
		});
		defineJob({
			name: 'third',
			attempts: 1,
			handle: async ({ data }) => {
				seen.push(data.__chainPrev);
				throw new Error('stop here');
			}
		});
		defineJob({
			name: 'fourth',
			attempts: 1,
			handle: async () => {
				seen.push('should-not-run');
			}
		});
		const res = await chain(
			{ name: 'first', data: {} },
			{ name: 'second', data: ({ result }) => ({ extra: result.value }) },
			{ name: 'third', data: {} },
			{ name: 'fourth', data: {} }
		).dispatch();
		expect(res.status).toBe('failed');
		expect(res.failedAt).toBe(2);
		expect(res.jobs).toHaveLength(3);
		expect(seen).toEqual([{ value: 10 }, 20]);
	});

	it('tracks batch progress and invokes completion callbacks', async () => {
		const { batch } = await import('../../queue/index.js');
		const seen: number[] = [];
		const onComplete = vi.fn();
		defineJob({
			name: 'batch-item',
			attempts: 1,
			handle: async ({ data }) => {
				seen.push(data.n);
			}
		});
		const b = await batch('batch-item', [{ n: 1 }, { n: 2 }], { onComplete });
		expect(b.size).toBe(2);
		await drainQueue();
		const result = await b.wait();
		expect(result.progress.completed).toBe(2);
		expect(onComplete).toHaveBeenCalledTimes(1);
		expect(seen.sort()).toEqual([1, 2]);
	});
});

describe('queue (worker)', () => {
	beforeEach(() => {
		__resetQueueForTests();
		configureQueue({ driver: 'memory', default: 'default' });
		vi.useRealTimers();
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it('processes jobs concurrently up to concurrency', async () => {
		let inFlight = 0;
		let maxInFlight = 0;
		const job = defineJob({
			name: 'slow',
			attempts: 1,
			handle: async () => {
				inFlight++;
				maxInFlight = Math.max(maxInFlight, inFlight);
				await new Promise((r) => setTimeout(r, 15));
				inFlight--;
			}
		});
		const records = [];
		for (let i = 0; i < 4; i++) {
			records.push(await job.dispatch({}, { queue: 'custom', delay: '10s' }));
		}
		for (const rec of records) rec.availableAt = new Date(Date.now() - 1);
		const ran = await processPendingJobsOnce({ queues: ['custom'], concurrency: 2 });
		expect(ran).toBe(2);
		expect(maxInFlight).toBe(2);
	});

	it('stops gracefully and waits for in-flight jobs', async () => {
		const { startWorker } = await import('../../queue/worker.js');
		let finished = false;
		const longJob = defineJob({
			name: 'long',
			attempts: 1,
			handle: async () => {
				await new Promise((r) => setTimeout(r, 25));
				finished = true;
			}
		});
		const rec = await longJob.dispatch({}, { delay: '5s' });
		const worker = startWorker({ intervalMs: 5, concurrency: 1 });
		rec.availableAt = new Date(Date.now() - 1);
		await new Promise((r) => setTimeout(r, 5));
		await worker.stop();
		expect(worker.running).toBe(false);
		expect(finished).toBe(true);
	});

	it('recovers stuck database jobs on worker start', async () => {
		const { DatabaseSync } = await import('node:sqlite');
		const { startWorker } = await import('../../queue/worker.js');
		const { recoverStuckJobs } = await import('../../queue/index.js');
		const sqlite = new DatabaseSync(':memory:');
		configureQueue({
			driver: 'database',
			database: {
				execute: (sql: string) => {
					if (/^(SELECT|(UPDATE|INSERT) .* RETURNING)/i.test(sql.trim()))
						return sqlite.prepare(sql).all();
					sqlite.exec(sql);
					return [];
				}
			},
			pollIntervalMs: 10
		});
		await recoverStuckJobs(0);
		const old = new Date(Date.now() - 20 * 60_000).toISOString();
		sqlite.exec(
			`INSERT INTO omni_queue_jobs (id,name,data,queue,status,attempts,max_attempts,priority,available_at,created_at,processed_at) VALUES ('stuck','recovered','{}','default','processing',1,3,0,'${old}','${old}','${old}')`
		);
		let ran = false;
		defineJob({
			name: 'recovered',
			attempts: 3,
			handle: async () => {
				ran = true;
			}
		});
		const worker = startWorker({ intervalMs: 10, staleMs: 10 * 60_000, heartbeatMs: 1000 });
		await new Promise((r) => setTimeout(r, 30));
		await worker.stop();
		expect(ran).toBe(true);
		sqlite.close();
	});
});

describe('queue (redis / BullMQ driver)', () => {
	beforeEach(() => {
		__resetQueueForTests();
		configureQueue({ driver: 'memory', default: 'default' });
		vi.useRealTimers();
	});

	afterEach(() => {
		__resetQueueForTests();
		vi.useRealTimers();
	});

	it('enqueues jobs via BullMQ and runs workers with registered handlers', async () => {
		const added: Array<{ name: string; data: any; opts: any }> = [];
		let processor: ((job: any) => Promise<any>) | undefined;
		let failureHandler: ((job: any, error: Error) => void) | undefined;
		const closed = vi.fn();
		const fakeBullmq = {
			Queue: class {
				async add(name: string, data: any, opts: any) {
					added.push({ name, data, opts });
					return { id: opts.jobId ?? 'generated' };
				}
			},
			Worker: class {
				constructor(_name: string, fn: (job: any) => Promise<any>) {
					processor = fn;
				}
				on(event: string, fn: (job: any, error: Error) => void) {
					if (event === 'failed') failureHandler = fn;
				}
				async close() {
					closed();
				}
			}
		};
		configureQueue({ driver: 'redis', default: 'emails', redis: { bullmq: fakeBullmq } });
		const completed = vi.fn();
		const failed = vi.fn();
		defineJob({
			name: 'send',
			attempts: 3,
			backoff: { type: 'exponential', delay: 200 },
			handle: async ({ data, attempt }) => {
				if (data.fail) throw new Error('boom');
				return `done-${attempt}`;
			},
			completed,
			failed
		});
		const rec = await dispatch('send', { to: 'a@example.com' }, { priority: 5, uniqueKey: 'k1' });
		expect(added).toHaveLength(1);
		expect(added[0]).toMatchObject({ name: 'send', data: { to: 'a@example.com' } });
		expect(added[0].opts).toMatchObject({
			jobId: 'k1',
			attempts: 3,
			backoff: { type: 'exponential', delay: 200 },
			priority: 5
		});
		expect(rec.queue).toBe('emails');

		const { startWorker } = await import('../../queue/worker.js');
		const worker = startWorker({ concurrency: 2 });
		await new Promise((r) => setTimeout(r, 0));
		expect(processor).toBeDefined();
		const result = await processor!({
			id: '1',
			name: 'send',
			data: { to: 'a@example.com' },
			attemptsMade: 0,
			opts: { attempts: 3 }
		});
		expect(result).toBe('done-1');
		expect(completed).toHaveBeenCalledTimes(1);

		const failingJob = {
			id: '2',
			name: 'send',
			data: { fail: true },
			attemptsMade: 3,
			opts: { attempts: 3 }
		};
		await expect(processor!(failingJob)).rejects.toThrow('boom');
		failureHandler!(failingJob, new Error('boom'));
		expect(failed).toHaveBeenCalledTimes(1);

		await worker.stop();
		expect(closed).toHaveBeenCalled();
	});

	it('reports a clear error when bullmq is not installed', async () => {
		configureQueue({ driver: 'redis', default: 'default', redis: {} });
		await expect(dispatch('missing', {})).rejects.toThrow(/bullmq/);
	});
});

describe('queue (persisted cron slots)', () => {
	beforeEach(() => {
		__resetQueueForTests();
		configureQueue({ driver: 'memory', default: 'default' });
		vi.useRealTimers();
	});

	afterEach(() => {
		__resetQueueForTests();
		vi.useRealTimers();
	});

	it('claims cron slots across workers sharing a database', async () => {
		const { DatabaseSync } = await import('node:sqlite');
		const { DatabaseQueueDriver } = await import('../../queue/database-driver.js');
		const sqlite = new DatabaseSync(':memory:');
		const execute = (sql: string) => {
			if (/^(SELECT|(UPDATE|INSERT) .* RETURNING)/i.test(sql.trim()))
				return sqlite.prepare(sql).all();
			sqlite.exec(sql);
			return [];
		};
		const workerA = new DatabaseQueueDriver({ execute });
		const workerB = new DatabaseQueueDriver({ execute });
		const key = 'cron:tick:1000';
		expect(await workerA.claimCronSlot(key, 60_000)).toBe(true);
		expect(await workerB.claimCronSlot(key, 60_000)).toBe(false);

		// Backdate the run so a new slot window can be claimed.
		sqlite.prepare("UPDATE omni_cron_runs SET ran_at='2020-01-01T00:00:00.000Z'").run();
		expect(await workerB.claimCronSlot(key, 60_000)).toBe(true);
		sqlite.close();
	});
});

describe('queue (schema helpers)', () => {
	it('returns SQL to pre-create queue tables', () => {
		const stmts = getQueueSchemaSQL({ dialect: 'sqlite', table: 'jobs', cronTable: 'cron_runs' });
		expect(stmts).toHaveLength(3);
		expect(stmts[0]).toContain('CREATE TABLE IF NOT EXISTS jobs');
		expect(stmts[0]).toContain('unique_key');
		expect(stmts[1]).toContain('jobs_status_available_idx');
		expect(stmts[2]).toContain('CREATE TABLE IF NOT EXISTS cron_runs');
	});

	it('supports postgres/mysql dialect names', () => {
		expect(getQueueJobsSchemaSQL({ dialect: 'postgresql' })[0]).toContain('TEXT PRIMARY KEY');
		expect(getQueueJobsSchemaSQL({ dialect: 'mysql' })[0]).toContain('VARCHAR(191) PRIMARY KEY');
		expect(getQueueCronSchemaSQL({ dialect: 'mysql', cronTable: 'cron_runs' })[0]).toContain(
			'cron_runs'
		);
	});

	it('returns existing job for deterministic id and passes meta', async () => {
		let seenMeta: any = null;
		const job = defineJob({
			name: 'meta-job',
			handle: async (ctx: any) => {
				seenMeta = ctx.meta;
				return 'ok';
			}
		});

		const first = await job.dispatch({ a: 1 } as any, { id: 'job-1', meta: { tenantId: 't1' } });
		const second = await job.dispatch({ a: 2 } as any, { id: 'job-1', meta: { tenantId: 't2' } });
		expect(second.id).toBe(first.id);

		await job.dispatch({ a: 3 } as any, { id: 'job-2', meta: { tenantId: 't1' } });
		await drainQueue();
		expect(seenMeta).toEqual({ tenantId: 't1' });
	});

	it('lists failed jobs and retries them', async () => {
		let n = 0;
		defineJob({
			name: 'retry-me',
			attempts: 1,
			handle: async () => {
				n++;
				if (n === 1) throw new Error('boom');
				return 'ok';
			}
		});

		const record = await dispatch('retry-me', {});
		await drainQueue();
		const failed = await listFailedJobs();
		expect(failed.some((j) => j.id === record.id)).toBe(true);

		const retried = await retryJob(record.id);
		expect(retried?.status).toBe('pending');
		await drainQueue();
		const done = await getJob(record.id);
		expect(done?.status).toBe('completed');
	});
});

import { describe, it, expect, beforeEach, vi, afterEach } from 'vite-plus/test';
import { z } from 'zod';
import {
	defineJob,
	configureQueue,
	dispatch,
	getQueueStatus,
	drainQueue,
	__resetQueueForTests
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
	expect(calls.some((s) => s.includes('INSERT OR REPLACE INTO'))).toBe(true);
	expect(calls.some((s) => s.includes('dbjob'))).toBe(true);
	__resetQueueForTests();
});

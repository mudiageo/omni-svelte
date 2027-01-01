import { parseDuration } from '../utils/duration.js';
import { JobTimeoutError } from '../errors.js';
import type { JobDefinition, JobRecord, RedisQueueConfig } from './types.js';

export interface RedisWorkerHandle {
	stop(): Promise<void>;
}

/**
 * Optional BullMQ-backed driver. Loads `bullmq` lazily so zero-config installs
 * do not need Redis dependencies. Public API stays functional (`configureQueue`).
 */
export class RedisQueueDriver {
	private bullmqPromise: Promise<any> | null = null;
	private workers: any[] = [];

	constructor(
		private config: RedisQueueConfig,
		private defaultQueue: string
	) {}

	private async getBullmq(): Promise<any> {
		if (this.config.bullmq) return this.config.bullmq;
		if (!this.bullmqPromise) {
			this.bullmqPromise = import(/* @vite-ignore */ 'bullmq').catch(() => {
				throw new Error('[omni] redis queue driver requires optional dependency "bullmq"');
			});
		}
		return this.bullmqPromise;
	}

	private async getQueue(name: string): Promise<any> {
		const b = await this.getBullmq();
		return new b.Queue(name, {
			connection: this.config.connection,
			prefix: this.config.prefix
		});
	}

	private toRecord(bullJob: any, def?: JobDefinition<any, any>): JobRecord<any> {
		return {
			id: String(bullJob.id ?? ''),
			name: bullJob.name,
			data: bullJob.data,
			queue: bullJob.queueName ?? this.defaultQueue,
			status: 'processing',
			attempts: bullJob.attemptsMade ?? 0,
			maxAttempts: bullJob.opts?.attempts ?? def?.attempts ?? 1,
			priority: bullJob.opts?.priority ?? 0,
			timeoutMs: def?.timeout !== undefined ? parseDuration(def.timeout) : undefined,
			backoffMs:
				typeof def?.backoff === 'number'
					? def.backoff
					: def?.backoff?.delay !== undefined
						? parseDuration(def.backoff.delay)
						: 1000,
			backoffType: typeof def?.backoff === 'object' ? (def.backoff.type ?? 'fixed') : 'fixed',
			createdAt: new Date(bullJob.timestamp ?? Date.now()),
			availableAt: new Date(bullJob.timestamp ?? Date.now())
		};
	}

	async enqueue(job: JobRecord<any>): Promise<void> {
		const queue = await this.getQueue(job.queue);
		await queue.add(job.name, job.data, {
			jobId: job.uniqueKey ?? undefined,
			delay: Math.max(0, job.availableAt.getTime() - Date.now()),
			attempts: job.maxAttempts,
			backoff: { type: job.backoffType, delay: Math.max(1, job.backoffMs) },
			priority: job.priority || undefined,
			removeOnComplete: true,
			removeOnFail: 100
		});
	}

	async start(
		handlers: Map<string, JobDefinition<any, any>>,
		opts: { queues?: string[]; concurrency?: number } = {}
	): Promise<RedisWorkerHandle> {
		const b = await this.getBullmq();
		const queueNames = new Set<string>(opts.queues?.length ? opts.queues : [this.defaultQueue]);
		if (!opts.queues?.length) {
			for (const def of handlers.values()) if (def.queue) queueNames.add(def.queue);
		}
		const concurrency = opts.concurrency ?? 1;
		for (const name of queueNames) {
			const worker = new b.Worker(
				name,
				async (bullJob: any) => {
					const def = handlers.get(bullJob.name);
					if (!def) throw new Error(`No handler registered for job: ${bullJob.name}`);
					const record = this.toRecord(bullJob, def);
					const controller = new AbortController();
					const timeoutMs = record.timeoutMs;
					let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
					try {
						const timeoutPromise = timeoutMs
							? new Promise<never>((_, reject) => {
									timeoutHandle = setTimeout(() => {
										controller.abort();
										reject(new JobTimeoutError(bullJob.name, timeoutMs));
									}, timeoutMs);
								})
							: null;
						const resultPromise = Promise.resolve(
							def.handle({
								data: bullJob.data,
								job: record,
								attempt: (bullJob.attemptsMade ?? 0) + 1,
								signal: controller.signal
							})
						);
						const result = timeoutPromise
							? await Promise.race([resultPromise, timeoutPromise])
							: await resultPromise;
						await def.completed?.({ data: bullJob.data, result, job: record });
						return result;
					} finally {
						if (timeoutHandle) clearTimeout(timeoutHandle);
					}
				},
				{
					connection: this.config.connection,
					prefix: this.config.prefix,
					concurrency
				}
			);
			worker.on('failed', (bullJob: any, error: Error) => {
				const def = bullJob && handlers.get(bullJob.name);
				if (def && bullJob && bullJob.attemptsMade >= (bullJob.opts?.attempts ?? 1)) {
					void def.failed?.({
						data: bullJob.data,
						error,
						attempts: bullJob.attemptsMade,
						job: this.toRecord(bullJob, def)
					});
				}
			});
			this.workers.push(worker);
		}
		return {
			stop: async () => {
				await Promise.all(this.workers.map((w) => w.close()));
				this.workers = [];
			}
		};
	}
}

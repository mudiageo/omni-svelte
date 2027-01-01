export type Duration = string | number;

export interface QueueDatabaseAdapter {
	execute(sql: string): Promise<unknown>;
}

export interface RedisQueueConfig {
	/** ioredis connection options or an existing Redis client. */
	connection?: any;
	/** BullMQ key prefix. */
	prefix?: string;
	/** BullMQ queue name (defaults to `default`). */
	queueName?: string;
	/** Optional preloaded `bullmq` module (useful for tests or custom bundlers). */
	bullmq?: any;
}

export interface QueueHooks {
	onEnqueue?: (job: JobRecord<any>) => void | Promise<void>;
	onComplete?: (job: JobRecord<any>) => void | Promise<void>;
	onFail?: (job: JobRecord<any>, error: unknown) => void | Promise<void>;
}

export interface QueueConfig {
	default?: string;
	driver?: 'memory' | 'redis' | 'database';
	concurrency?: number;
	/** Database adapter for driver='database' (expects execute(sql) returning rows/ok). */
	database?: QueueDatabaseAdapter;
	/** Poll interval for workers using database driver (ms). */
	pollIntervalMs?: number;
	/** BullMQ/Redis connection options for driver='redis'. */
	redis?: RedisQueueConfig;
	/** Observability hooks. */
	hooks?: QueueHooks;
}

export interface JobDispatchOptions {
	/** Explicit job id (also used as deterministic dedupe id). */
	id?: string;
	queue?: string;
	delay?: Duration;
	priority?: number;
	attempts?: number;
	backoff?: number | { type?: 'fixed' | 'exponential'; delay: Duration };
	timeout?: Duration;
	uniqueFor?: Duration;
	/** Explicit deduplication key (overrides payload-derived key). */
	uniqueKey?: string;
	/** Alias for uniqueKey. */
	dedupeKey?: string;
	/** Arbitrary metadata/context carried with the job (tenantId, requestId, etc). */
	meta?: Record<string, unknown>;
	/** Use a specific DB adapter/transaction for this enqueue (database driver). */
	db?: QueueDatabaseAdapter;
	/** Alias for db (transaction handle). */
	tx?: QueueDatabaseAdapter;
}

export interface JobRecord<T = unknown> {
	id: string;
	name: string;
	data: T;
	queue: string;
	status: 'pending' | 'processing' | 'completed' | 'failed';
	attempts: number;
	maxAttempts: number;
	priority: number;
	timeoutMs?: number;
	backoffMs: number;
	backoffType: 'fixed' | 'exponential';
	createdAt: Date;
	availableAt: Date;
	processedAt?: Date;
	completedAt?: Date;
	failedAt?: Date;
	error?: string;
	result?: unknown;
	uniqueKey?: string;
	meta?: Record<string, unknown>;
}

export interface JobContext<T = unknown> {
	data: T;
	job: JobRecord<T>;
	attempt: number;
	signal: AbortSignal;
	meta?: Record<string, unknown>;
}

export interface JobDefinition<TInput = unknown, TResult = unknown> {
	name: string;
	queue?: string;
	schema?: { parse: (input: unknown) => TInput };
	attempts?: number;
	backoff?: number | { type?: 'fixed' | 'exponential'; delay: Duration };
	timeout?: Duration;
	uniqueFor?: Duration;
	handle: (ctx: JobContext<TInput>) => Promise<TResult> | TResult;
	failed?: (ctx: {
		data: TInput;
		error: unknown;
		attempts: number;
		job: JobRecord<TInput>;
	}) => Promise<void> | void;
	completed?: (ctx: {
		data: TInput;
		result: TResult;
		job: JobRecord<TInput>;
	}) => Promise<void> | void;
}

export interface JobHandle<TInput = unknown, _TResult = unknown> {
	name: string;
	dispatch: (data: TInput, options?: JobDispatchOptions) => Promise<JobRecord<TInput>>;
	dispatchMany: (items: TInput[], options?: JobDispatchOptions) => Promise<JobRecord<TInput>[]>;
	enqueue: (data: TInput, options?: JobDispatchOptions) => Promise<JobRecord<TInput>>;
}

export interface QueueDriver {
	name: string;
	enqueue<T>(job: JobRecord<T>): Promise<void>;
	/** Optional: drain/process pending jobs (used by memory driver/tests). */
	processNext?: () => Promise<boolean>;
	size?: () => number;
}

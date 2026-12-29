import { getQueueConfig, processPendingJobsOnce, recoverStuckJobs } from './index.js';

export interface StartWorkerOptions {
	queues?: string[];
	concurrency?: number;
	intervalMs?: number;
	signal?: AbortSignal;
	/** How long a database `processing` job can go without completing before recovery (default 10m). */
	staleMs?: number;
	/** Interval between stuck-job recovery heartbeats (default 60s). */
	heartbeatMs?: number;
}

export interface WorkerHandle {
	readonly running: boolean;
	/** Stop polling; waits for in-flight jobs to finish unless `immediate` is true. */
	stop(options?: { immediate?: boolean; timeoutMs?: number }): Promise<void>;
	/** Wait for the worker loop to exit. */
	done: Promise<void>;
}

export function startWorker(options: StartWorkerOptions = {}): WorkerHandle {
	const cfg = getQueueConfig() as any;
	const intervalMs = options.intervalMs ?? cfg.pollIntervalMs ?? 1000;
	const queues = options.queues;
	const concurrency = options.concurrency ?? cfg.concurrency ?? 1;
	const staleMs = options.staleMs ?? 10 * 60 * 1000;
	const heartbeatMs = options.heartbeatMs ?? 60_000;
	let running = true;
	let timer: ReturnType<typeof setTimeout> | undefined;
	let resolveSleep: (() => void) | undefined;
	const heartbeatTimer = setInterval(() => {
		if (!running) return;
		void recoverStuckJobs(staleMs).catch((err) =>
			console.error('[omni] queue heartbeat error:', err)
		);
	}, heartbeatMs);
	heartbeatTimer.unref?.();

	const stopPolling = () => {
		running = false;
		if (timer) clearTimeout(timer);
		resolveSleep?.();
		if (heartbeatTimer) clearInterval(heartbeatTimer);
	};
	options.signal?.addEventListener('abort', stopPolling, { once: true });

	const done = (async () => {
		// Clear leftover stuck jobs on worker start.
		try {
			await recoverStuckJobs(staleMs);
		} catch (err) {
			console.error('[omni] queue recovery error:', err);
		}
		while (running) {
			try {
				await processPendingJobsOnce({ queues, concurrency });
			} catch (err) {
				console.error('[omni] queue worker error:', err);
			}
			if (!running) break;
			await new Promise<void>((r) => {
				resolveSleep = r;
				timer = setTimeout(() => {
					resolveSleep = undefined;
					r();
				}, intervalMs);
			});
		}
	})();

	const handle: WorkerHandle = {
		get running() {
			return running;
		},
		done,
		async stop(opts = {}) {
			stopPolling();
			if (opts.immediate) return;
			const timeoutMs = opts.timeoutMs ?? 30_000;
			await Promise.race([
				done,
				new Promise<void>((resolve) => {
					const t = setTimeout(resolve, timeoutMs);
					t.unref?.();
				})
			]);
		}
	};
	return handle;
}

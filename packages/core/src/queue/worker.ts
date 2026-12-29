import { getQueueConfig, processPendingJobsOnce } from './index.js';

export interface StartWorkerOptions {
	queues?: string[];
	concurrency?: number;
	intervalMs?: number;
	signal?: AbortSignal;
}

export async function startWorker(options: StartWorkerOptions = {}) {
	const cfg = getQueueConfig() as any;
	const intervalMs = options.intervalMs ?? cfg.pollIntervalMs ?? 1000;
	const queues = options.queues;
	const concurrency = options.concurrency ?? cfg.concurrency ?? 1;
	let running = true;
	let timer: ReturnType<typeof setTimeout> | undefined;

	const stop = () => {
		running = false;
		if (timer) clearTimeout(timer);
	};
	options.signal?.addEventListener('abort', stop, { once: true });

	// simple polling loop (stops after current iteration when aborted)
	while (running) {
		try {
			await processPendingJobsOnce({ queues, concurrency });
		} catch (err) {
			console.error('[omni] queue worker error:', err);
		}
		if (!running) break;
		await new Promise<void>((r) => {
			timer = setTimeout(r, intervalMs);
		});
	}
}

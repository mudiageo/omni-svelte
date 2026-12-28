import { getQueueConfig, processPendingJobsOnce } from './index.js';

export interface StartWorkerOptions {
	queues?: string[];
	concurrency?: number;
	intervalMs?: number;
	signal?: AbortSignal;
}

export async function startWorker(options: StartWorkerOptions = {}) {
	const intervalMs = options.intervalMs ?? 1000;
	const queues = options.queues;
	const concurrency = options.concurrency ?? getQueueConfig().concurrency ?? 1;
	let running = true;

	const stop = () => {
		running = false;
	};
	options.signal?.addEventListener('abort', stop, { once: true });

	// simple polling loop
	while (running) {
		await processPendingJobsOnce({ queues, concurrency });
		await new Promise((r) => setTimeout(r, intervalMs));
	}
}

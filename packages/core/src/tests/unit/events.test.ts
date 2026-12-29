import { describe, it, expect, beforeEach, vi } from 'vite-plus/test';
import {
	defineEvent,
	defineListener,
	registerListeners,
	on,
	once,
	emit,
	listenerCount,
	__resetEventsForTests
} from '../../events/index.js';
import { __resetQueueForTests, drainQueue, configureQueue } from '../../queue/index.js';

describe('events', () => {
	beforeEach(() => {
		__resetEventsForTests();
		__resetQueueForTests();
		configureQueue({ driver: 'memory', default: 'default' });
	});

	it('supports typed event defs with emit/on', async () => {
		const userRegistered = defineEvent<{ id: string }>('user.registered');
		const seen: string[] = [];
		on(userRegistered, (payload) => {
			seen.push(payload.id);
		});

		await emit(userRegistered, { id: 'u1' });
		expect(seen).toEqual(['u1']);
	});

	it('supports legacy string events', async () => {
		const seen: any[] = [];
		on('legacy', (p) => seen.push(p));
		await emit('legacy', { ok: true });
		expect(seen).toEqual([{ ok: true }]);
	});

	it('supports once listeners', async () => {
		const e = defineEvent<number>('count');
		const seen: number[] = [];
		once(e, (n) => seen.push(n));
		await emit(e, 1);
		await emit(e, 2);
		expect(seen).toEqual([1]);
	});

	it('registers sync listeners', async () => {
		const evt = defineEvent<{ email: string }>('user.created');
		const seen: string[] = [];
		const listener = defineListener({
			name: 'capture-email',
			event: evt,
			handle: async ({ data }) => {
				seen.push(data.email);
			}
		});

		const unregister = registerListeners([listener]);
		await emit(evt, { email: 'a@example.com' });
		expect(seen).toEqual(['a@example.com']);
		expect(listenerCount(evt)).toBe(1);

		unregister();
		expect(listenerCount(evt)).toBe(0);
	});

	it('routes queued listeners through the queue', async () => {
		vi.useFakeTimers();
		const evt = defineEvent<{ email: string }>('user.queued');
		const seen: string[] = [];

		const listener = defineListener({
			name: 'queued-capture',
			event: evt,
			queue: 'events',
			delay: 10,
			handle: async ({ data }) => {
				seen.push(data.email);
			}
		});

		registerListeners([listener]);
		await emit(evt, { email: 'q@example.com' });

		// queued, not run yet
		expect(seen).toEqual([]);
		await vi.advanceTimersByTimeAsync(20);
		await drainQueue();
		expect(seen).toEqual(['q@example.com']);
		vi.useRealTimers();
	});

	it('treats attempts/backoff/timeout as queued listener options', async () => {
		const evt = defineEvent<{ n: number }>('user.retry');
		let attempts = 0;
		const listener = defineListener({
			name: 'retry-capture',
			event: evt,
			attempts: 2,
			backoff: 0,
			handle: async () => {
				attempts++;
				if (attempts < 2) throw new Error('fail once');
			}
		});

		registerListeners([listener]);
		await emit(evt, { n: 1 });
		for (let i = 0; i < 20; i++) {
			await drainQueue();
			if (attempts >= 2) break;
			await new Promise((r) => setTimeout(r, 10));
		}
		expect(attempts).toBe(2);
	});
});

import { describe, it, expect, beforeEach, vi } from 'vite-plus/test';
import {
	defineEvent,
	defineListener,
	registerListeners,
	on,
	once,
	emit,
	off,
	eventNames,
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
		try {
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
		} finally {
			vi.useRealTimers();
		}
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

	it('isolates handler errors', async () => {
		const e = defineEvent<number>('err');
		const seen: number[] = [];
		const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
		on(e, () => {
			throw new Error('boom');
		});
		on(e, (n) => seen.push(n));
		await emit(e, 1);
		expect(seen).toEqual([1]);
		expect(spy).toHaveBeenCalled();
		spy.mockRestore();
	});

	it('off() removes one or all events and eventNames() reflects registry', async () => {
		const a = defineEvent<void>('a');
		const b = defineEvent<void>('b');
		on(a, () => {});
		on(b, () => {});
		expect(eventNames().sort()).toEqual(['a', 'b']);
		off(a);
		expect(eventNames()).toEqual(['b']);
		off();
		expect(eventNames()).toEqual([]);
	});

	it('validates defineEvent/defineListener', () => {
		expect(() => defineEvent('')).toThrow(/name is required/);
		expect(() => defineListener({ name: '', event: 'x', handle: async () => {} } as any)).toThrow(
			/name is required/
		);
		expect(() =>
			defineListener({ name: 'x', event: '' as any, handle: async () => {} } as any)
		).toThrow(/event is required/);
		expect(() => defineListener({ name: 'x', event: 'e' } as any)).toThrow(/handle is required/);
	});

	it('once listeners are removed before await (no double-call on concurrent emit)', async () => {
		const e = defineEvent<void>('once.concurrent');
		let calls = 0;
		let resolve!: () => void;
		const gate = new Promise<void>((r) => (resolve = r));
		once(e, async () => {
			calls++;
			await gate;
		});
		const p1 = emit(e);
		const p2 = emit(e); // should not call handler again
		resolve();
		await Promise.all([p1, p2]);
		expect(calls).toBe(1);
		expect(listenerCount(e)).toBe(0);
	});

	it('accepts queued listener retry/timeout options', async () => {
		vi.useFakeTimers();
		try {
			const evt = defineEvent<void>('timeouted');
			const seen: string[] = [];
			const listener = defineListener({
				name: 'timeout-listener',
				event: evt,
				queue: 'events',
				timeout: 1000,
				attempts: 1,
				handle: async () => {
					seen.push('ran');
				}
			});
			registerListeners([listener]);
			await emit(evt);
			await vi.runAllTimersAsync();
			await drainQueue();
			expect(seen).toEqual(['ran']);
		} finally {
			vi.useRealTimers();
		}
	});

	it('supports afterCommit and fail-fast mode', async () => {
		const seen: string[] = [];
		let committed = false;
		const e = defineEvent<string>('e.after');

		on(e, () => {
			seen.push('a');
		});
		on(e, () => {
			throw new Error('boom');
		});
		on(e, () => {
			seen.push('b');
		});

		await expect(emit(e, 'x', { mode: 'fail-fast' })).rejects.toThrow('boom');
		expect(seen).toEqual(['a']); // stopped at failure

		seen.length = 0;
		await emit(e, 'x', {
			afterCommit: async (run) => {
				expect(seen).toEqual([]);
				committed = true;
				await run();
			}
		});
		expect(committed).toBe(true);
		expect(seen).toEqual(['a', 'b']);
	});
});

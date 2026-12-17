import { describe, it, expect, vi, beforeEach } from 'vite-plus/test';

const redisMockState = vi.hoisted(() => {
	const store = new Map<string, { value: string; expiresAt: number | null }>();
	const sets = new Map<string, Set<string>>();

	const getEntry = (key: string) => {
		const entry = store.get(key);
		if (!entry) return null;
		if (entry.expiresAt !== null && entry.expiresAt <= Date.now()) {
			store.delete(key);
			return null;
		}
		return entry;
	};

	const client = {
		get: vi.fn(async (key: string) => getEntry(key)?.value ?? null),
		set: vi.fn(async (key: string, value: string, ...args: any[]) => {
			let expiresAt: number | null = null;
			for (let i = 0; i < args.length; i++) {
				if (String(args[i]).toUpperCase() === 'EX')
					expiresAt = Date.now() + Number(args[i + 1]) * 1000;
				if (String(args[i]).toUpperCase() === 'PX') expiresAt = Date.now() + Number(args[i + 1]);
			}
			store.set(key, { value, expiresAt });
			return 'OK';
		}),
		del: vi.fn(async (...keys: string[]) => {
			let count = 0;
			for (const key of keys) {
				if (store.delete(key)) count++;
				if (sets.delete(key)) count++;
			}
			return count;
		}),
		exists: vi.fn(async (key: string) => (getEntry(key) ? 1 : 0)),
		mget: vi.fn(async (keys: string[]) => keys.map((key) => getEntry(key)?.value ?? null)),
		pttl: vi.fn(async (key: string) => {
			const entry = getEntry(key);
			if (!entry) return -2;
			if (entry.expiresAt === null) return -1;
			return Math.max(0, entry.expiresAt - Date.now());
		}),
		pipeline: vi.fn(() => {
			const ops: Array<() => Promise<any>> = [];
			const pipe: any = {
				set: (key: string, value: string, ...args: any[]) => {
					ops.push(() => client.set(key, value, ...args));
					return pipe;
				},
				del: (...keys: string[]) => {
					ops.push(() => client.del(...keys));
					return pipe;
				},
				sadd: (key: string, value: string) => {
					ops.push(async () => {
						const set = sets.get(key) ?? new Set<string>();
						set.add(value);
						sets.set(key, set);
						return set.size;
					});
					return pipe;
				},
				exec: async () => {
					for (const op of ops) await op();
					return [];
				}
			};
			return pipe;
		}),
		sadd: vi.fn(async (key: string, value: string) => {
			const set = sets.get(key) ?? new Set<string>();
			set.add(value);
			sets.set(key, set);
			return set.size;
		}),
		smembers: vi.fn(async (key: string) => [...(sets.get(key) ?? [])]),
		flushdb: vi.fn(async () => {
			store.clear();
			sets.clear();
			return 'OK';
		}),
		eval: vi.fn(async (_script: string, _n: number, key: string, by: number) => {
			const entry = getEntry(key);
			let val = 0;
			if (entry) {
				try {
					val = Number(JSON.parse(entry.value).data ?? 0);
				} catch {
					val = 0;
				}
			}
			val = val + Number(by);
			// Simulate Redis script semantics: plain SET clears TTL unless script preserves it.
			const preservesTtl = _script.includes('PEXPIRE') || _script.includes('KEEPTTL');
			store.set(key, {
				value: JSON.stringify({ data: val }),
				expiresAt: preservesTtl ? (entry?.expiresAt ?? null) : null
			});
			return String(val);
		})
	};

	return { store, sets, client, getEntry };
});

vi.mock('ioredis', () => ({
	default: vi.fn(function MockRedis() {
		return redisMockState.client;
	})
}));

import { cache } from '../../cache/index.js';
import { RedisCacheStore } from '../../cache/drivers/redis.js';

describe('Redis cache driver', () => {
	beforeEach(() => {
		redisMockState.store.clear();
		redisMockState.sets.clear();
		vi.clearAllMocks();
	});

	it('is registered by default on the global cache manager', async () => {
		cache.configure({
			default: 'redis',
			stores: {
				redis: { driver: 'redis', ttl: 60 }
			}
		});

		await cache.set('hello', 'world');
		expect(await cache.get('hello')).toBe('world');
	});

	it('is exported for manual wiring', () => {
		expect(typeof RedisCacheStore).toBe('function');
		const store = new RedisCacheStore({});
		expect(store).toBeTruthy();
	});

	it('stores and retrieves values', async () => {
		const store = new RedisCacheStore({});
		await store.set('name', 'omni');
		expect(await store.get('name')).toBe('omni');
		expect(await store.has('name')).toBe(true);
	});

	it('increments and decrements numeric values', async () => {
		const store = new RedisCacheStore({});
		expect(await store.increment('counter', 2)).toBe(2);
		expect(await store.increment('counter', 3)).toBe(5);
		expect(await store.decrement('counter', 1)).toBe(4);
	});

	it('preserves TTL when incrementing an existing key', async () => {
		const store = new RedisCacheStore({});
		await store.set('counter', 1, { ttl: 60 });

		const value = await store.increment('counter');

		expect(value).toBe(2);
		const ttl = await store.ttl('counter');
		expect(ttl).not.toBeNull();
		expect(ttl as number).toBeGreaterThan(0);
	});

	it('supports tags and flushes tagged keys', async () => {
		const store = new RedisCacheStore({});
		await store.tags('posts', 'user:1').set('post:10', { id: 10 });
		await store.tags('posts').set('post:11', { id: 11 });

		expect(await store.get('post:10')).toEqual({ id: 10 });
		await store.tags('posts').flush();

		expect(await store.get('post:10')).toBeNull();
		expect(await store.get('post:11')).toBeNull();
	});
});

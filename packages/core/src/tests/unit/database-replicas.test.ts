import { describe, it, expect } from 'vite-plus/test';
import { normalizeReplicaConfig } from '../../database/database.js';

describe('database replicas config', () => {
	it('normalizes string replica URL', () => {
		expect(normalizeReplicaConfig('postgres://replica/db')).toEqual({
			url: 'postgres://replica/db'
		});
	});

	it('preserves replica object config', () => {
		expect(
			normalizeReplicaConfig({ url: 'libsql://replica.turso.io', authToken: 'token' })
		).toEqual({
			url: 'libsql://replica.turso.io',
			authToken: 'token'
		});
	});
});

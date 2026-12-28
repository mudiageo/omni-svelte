import { describe, it, expect } from 'vite-plus/test';
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolveOmniDriverSpecifier } from '../../database/database.js';

describe('resolveOmniDriverSpecifier', () => {
	it('resolves an Omni-owned driver to a file URL', () => {
		const resolved = resolveOmniDriverSpecifier('drizzle-orm/postgres-js');
		expect(resolved.startsWith('file://')).toBe(true);
		const p = fileURLToPath(resolved);
		expect(p.replace(/\\/g, '/')).toContain('drizzle-orm');
		expect(existsSync(p)).toBe(true);
	});

	it('resolves the same target as the local package require fallback can find', () => {
		// In this repo/dev context the fallback path should resolve to an installed dep.
		const resolved = fileURLToPath(resolveOmniDriverSpecifier('@libsql/client'));
		const direct = createRequire(import.meta.url).resolve('@libsql/client');
		expect(resolved).toBe(direct);
	});
});

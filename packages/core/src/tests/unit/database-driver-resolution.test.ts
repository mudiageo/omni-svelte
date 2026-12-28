import { describe, it, expect } from 'vite-plus/test';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolveOmniDriverSpecifier } from '../../database/database.js';

describe('resolveOmniDriverSpecifier', () => {
	it('resolves an Omni-owned driver to a file URL (fallback/dev path)', () => {
		const resolved = resolveOmniDriverSpecifier('drizzle-orm/postgres-js');
		expect(resolved.startsWith('file://')).toBe(true);
		const p = fileURLToPath(resolved);
		expect(p.replace(/\\/g, '/')).toContain('drizzle-orm');
		expect(existsSync(p)).toBe(true);
	});

	it('prefers the installed omni-svelte package anchor (pnpm-strict SSR case)', () => {
		const root = mkdtempSync(join(tmpdir(), 'omni-driver-resolve-'));
		const omniDir = join(root, 'node_modules', 'omni-svelte');
		const driverDir = join(root, 'node_modules', 'fake-driver');
		mkdirSync(omniDir, { recursive: true });
		mkdirSync(driverDir, { recursive: true });

		writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'app', private: true }));
		writeFileSync(
			join(omniDir, 'package.json'),
			JSON.stringify({
				name: 'omni-svelte',
				type: 'module',
				exports: { './database': './database.js' }
			})
		);
		writeFileSync(join(omniDir, 'database.js'), 'export {};\n');
		writeFileSync(
			join(driverDir, 'package.json'),
			JSON.stringify({ name: 'fake-driver', type: 'module', main: 'index.js' })
		);
		writeFileSync(join(driverDir, 'index.js'), 'export const ok = true;\n');

		const resolved = resolveOmniDriverSpecifier('fake-driver', root);
		expect(resolved).toBe(pathToFileURL(join(driverDir, 'index.js')).href);

		// Sanity: this fake driver is NOT resolvable from this test module location.
		const testRequire = createRequire(import.meta.url);
		expect(() => testRequire.resolve('fake-driver')).toThrow();
	});

	it('falls back to module-relative resolution when no omni-svelte anchor exists', () => {
		const root = mkdtempSync(join(tmpdir(), 'omni-driver-fallback-'));
		writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'app', private: true }));
		mkdirSync(join(root, 'node_modules'), { recursive: true });

		const resolved = fileURLToPath(resolveOmniDriverSpecifier('@libsql/client', root));
		const direct = createRequire(import.meta.url).resolve('@libsql/client');
		expect(resolved).toBe(direct);
	});
});

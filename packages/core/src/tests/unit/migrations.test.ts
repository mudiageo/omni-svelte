import { describe, it, expect, vi, beforeEach, afterEach } from 'vite-plus/test';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const execaMock = vi.fn();
vi.mock('execa', () => ({ execa: (...args: unknown[]) => execaMock(...args) }));

import {
	formatMigrationError,
	runMigrations,
	shouldRunAutoMigrate
} from '../../vite/migrations.js';

describe('auto-migrate guard', () => {
	it('runs by default only in the dev server', () => {
		expect(shouldRunAutoMigrate({ command: 'serve' })).toBe(true);
		expect(shouldRunAutoMigrate({ command: 'build' })).toBe(false);
		expect(shouldRunAutoMigrate({ command: 'serve', isCI: true })).toBe(false);
		expect(shouldRunAutoMigrate({ command: 'serve', isSvelteKitSync: true })).toBe(false);
	});

	it('respects explicit autoMigrate settings', () => {
		expect(
			shouldRunAutoMigrate({ command: 'serve', migrationsConfig: { autoMigrate: false } })
		).toBe(false);
		expect(
			shouldRunAutoMigrate({ command: 'build', migrationsConfig: { autoMigrate: true } })
		).toBe(true);
	});
});

describe('formatMigrationError', () => {
	it('surfaces underlying cause and stderr instead of only the wrapper message', () => {
		const err = {
			message: 'Failed query: SELECT ...',
			stderr: 'ERROR: permission denied for table organizations',
			cause: { message: 'permission denied', code: '42501' }
		};
		const formatted = formatMigrationError(err);
		expect(formatted).toContain('permission denied');
		expect(formatted).toContain('code: 42501');
		expect(formatted).toContain('ERROR: permission denied for table organizations');
	});
});

describe('runMigrations', () => {
	let root: string;
	let originalUrl: string | undefined;

	beforeEach(() => {
		root = mkdtempSync(join(tmpdir(), 'omni-migrations-'));
		writeFileSync(join(root, 'drizzle.config.ts'), 'export default {};');
		originalUrl = process.env.DATABASE_URL;
		process.env.DATABASE_URL = 'postgresql://user:pass@localhost:5432/app';
		execaMock.mockReset();
		execaMock.mockResolvedValue({ stdout: '', stderr: '' });
	});

	afterEach(() => {
		if (originalUrl === undefined) delete process.env.DATABASE_URL;
		else process.env.DATABASE_URL = originalUrl;
		rmSync(root, { recursive: true, force: true });
	});

	it('delegates to drizzle-kit push with the full project config', async () => {
		await runMigrations(root, 'push', false);
		expect(execaMock).toHaveBeenCalledWith(
			'npx',
			['drizzle-kit', 'push', '--force'],
			expect.objectContaining({ cwd: root })
		);
	});

	it('uses drizzle-kit migrate when strategy is migrate', async () => {
		await runMigrations(root, 'migrate', false);
		expect(execaMock).toHaveBeenCalledWith(
			'npx',
			['drizzle-kit', 'migrate'],
			expect.objectContaining({ cwd: root })
		);
	});

	it('propagates drizzle-kit failures without swallowing the error', async () => {
		execaMock.mockRejectedValue(new Error('drizzle-kit push failed'));
		await expect(runMigrations(root, 'push', false)).rejects.toThrow('drizzle-kit push failed');
	});
});

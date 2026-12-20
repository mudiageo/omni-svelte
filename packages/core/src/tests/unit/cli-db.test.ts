import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const { runPackageExecMock } = vi.hoisted(() => ({
	runPackageExecMock: vi.fn()
}));

vi.mock('../../cli/utils/package-manager.js', () => ({
	runPackageExec: runPackageExecMock,
	runPackageScript: vi.fn()
}));

vi.mock('../../cli/utils/project.js', () => ({
	isSvelteKitProject: () => true
}));

import {
	buildDrizzleCommandArgs,
	handleDbCommand,
	loadEnvForDb,
	resolveDrizzleConfigPath
} from '../../cli/commands/db.js';

const tempRoot = join(tmpdir(), `omni-cli-db-${Date.now()}`);

describe('omni db drizzle commands', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mkdirSync(tempRoot, { recursive: true });
		runPackageExecMock.mockResolvedValue({ name: 'npm', cwd: tempRoot });
		delete process.env.DATABASE_URL;
		delete process.env.OTHER_ENV;
	});

	afterEach(() => {
		delete process.env.DATABASE_URL;
		delete process.env.OTHER_ENV;
		rmSync(tempRoot, { recursive: true, force: true });
	});

	it('finds a default drizzle config or uses the explicit path', () => {
		expect(resolveDrizzleConfigPath(tempRoot)).toBeUndefined();

		const defaultConfig = join(tempRoot, 'drizzle.config.ts');
		writeFileSync(defaultConfig, 'export default {};');
		expect(resolveDrizzleConfigPath(tempRoot)).toBe(defaultConfig);

		const explicitPath = join(tempRoot, 'custom/drizzle.config.ts');
		expect(resolveDrizzleConfigPath(tempRoot, explicitPath)).toBe(explicitPath);
	});

	it('builds drizzle-kit args with the resolved config', () => {
		expect(buildDrizzleCommandArgs('push', '/cfg.ts')).toEqual(['push', '--config', '/cfg.ts']);
		expect(buildDrizzleCommandArgs('migrate')).toEqual(['migrate']);
	});

	it('loads .env and .env.local without overriding shell values', () => {
		writeFileSync(
			join(tempRoot, '.env'),
			['DATABASE_URL=postgres://env/db', 'OTHER_ENV=from-env'].join(String.fromCharCode(10))
		);
		writeFileSync(
			join(tempRoot, '.env.local'),
			['DATABASE_URL=postgres://local/db', 'LOCAL_ONLY=1'].join(String.fromCharCode(10))
		);
		process.env.OTHER_ENV = 'from-shell';

		loadEnvForDb(tempRoot);

		expect(process.env.DATABASE_URL).toBe('postgres://env/db');
		expect(process.env.OTHER_ENV).toBe('from-shell');
	});

	it('runs drizzle-kit through the package exec with inherited output', async () => {
		await handleDbCommand({
			action: 'push',
			cwd: tempRoot,
			config: 'drizzle.config.ts',
			dbUrl: 'postgres://localhost/db'
		});

		expect(runPackageExecMock).toHaveBeenCalledWith(
			'drizzle-kit',
			['push', '--config', 'drizzle.config.ts'],
			tempRoot,
			undefined,
			{ env: expect.objectContaining({ DATABASE_URL: 'postgres://localhost/db' }) }
		);
	});

	it('runs migrate through drizzle-kit cli', async () => {
		await handleDbCommand({ action: 'migrate', cwd: tempRoot });

		expect(runPackageExecMock).toHaveBeenCalledWith(
			'drizzle-kit',
			['migrate'],
			tempRoot,
			undefined,
			{
				env: expect.any(Object)
			}
		);
	});
});

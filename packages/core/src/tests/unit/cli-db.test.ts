import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const { pushMock, pullMock, generateMock, checkMock, upMock, runPackageExecMock } = vi.hoisted(
	() => ({
		pushMock: vi.fn(),
		pullMock: vi.fn(),
		generateMock: vi.fn(),
		checkMock: vi.fn(),
		upMock: vi.fn(),
		runPackageExecMock: vi.fn()
	})
);

vi.mock('drizzle-kit/cli', () => ({
	push: pushMock,
	pull: pullMock,
	generate: generateMock,
	check: checkMock,
	up: upMock
}));

vi.mock('../../cli/utils/package-manager.js', () => ({
	runPackageExec: runPackageExecMock,
	runPackageScript: vi.fn()
}));

vi.mock('../../cli/utils/project.js', () => ({
	isSvelteKitProject: () => true
}));

import {
	buildDrizzleSdkOptions,
	handleDbCommand,
	reportDrizzleSdkResult,
	resolveDrizzleConfigPath
} from '../../cli/commands/db.js';

const tempRoot = join(tmpdir(), `omni-cli-db-${Date.now()}`);

describe('omni db programmatic Drizzle commands', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mkdirSync(tempRoot, { recursive: true });
		pushMock.mockResolvedValue({ status: 'ok', dialect: 'postgresql' });
		pullMock.mockResolvedValue({ status: 'ok', schemaPath: 'src/db/schema.ts' });
		generateMock.mockResolvedValue({ status: 'no_changes' });
		checkMock.mockResolvedValue({ status: 'ok', dialect: 'postgresql' });
		upMock.mockResolvedValue({ status: 'ok', upgraded: ['0001_init'] });
	});

	afterEach(() => {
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

	it('builds SDK options with URL overrides only for push/pull', () => {
		expect(buildDrizzleSdkOptions('push', '/cfg.ts', 'postgres://localhost/db')).toEqual({
			config: '/cfg.ts',
			url: 'postgres://localhost/db'
		});
		expect(buildDrizzleSdkOptions('generate', '/cfg.ts', 'postgres://localhost/db')).toEqual({
			config: '/cfg.ts'
		});
		expect(buildDrizzleSdkOptions('migrate')).toEqual({});
	});

	it('calls the drizzle-kit SDK instead of shelling out', async () => {
		await handleDbCommand({
			action: 'push',
			cwd: tempRoot,
			config: 'drizzle.config.ts',
			dbUrl: 'postgres://localhost/db'
		});

		expect(pushMock).toHaveBeenCalledWith({
			config: join(tempRoot, 'drizzle.config.ts'),
			url: 'postgres://localhost/db'
		});
		expect(runPackageExecMock).not.toHaveBeenCalled();
	});

	it('maps migrate to the SDK up command', async () => {
		await handleDbCommand({ action: 'migrate', cwd: tempRoot });
		expect(upMock).toHaveBeenCalled();
		expect(runPackageExecMock).not.toHaveBeenCalled();
	});

	it('throws a readable error for SDK error responses', () => {
		expect(() =>
			reportDrizzleSdkResult('push', {
				status: 'error',
				error: { code: 'AUTH_FAILED', message: 'bad credentials' }
			})
		).toThrow(/bad credentials.*AUTH_FAILED/);
	});

	it('throws when the SDK asks for confirmation hints', () => {
		expect(() =>
			reportDrizzleSdkResult('push', { status: 'missing_hints', unresolved: [{}, {}] })
		).toThrow(/needs 2 confirmation hint/);
	});
});

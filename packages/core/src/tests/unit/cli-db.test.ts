import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EventEmitter } from 'node:events';

const {
	runPackageExecMock,
	runPackageScriptMock,
	sdkPushMock,
	sdkPullMock,
	sdkGenerateMock,
	sdkCheckMock,
	sdkUpMock,
	spawnMock,
	logInfoMock,
	logSuccessMock,
	logStepMock
} = vi.hoisted(() => ({
	runPackageExecMock: vi.fn(),
	runPackageScriptMock: vi.fn(),
	sdkPushMock: vi.fn(),
	sdkPullMock: vi.fn(),
	sdkGenerateMock: vi.fn(),
	sdkCheckMock: vi.fn(),
	sdkUpMock: vi.fn(),
	spawnMock: vi.fn(),
	logInfoMock: vi.fn(),
	logSuccessMock: vi.fn(),
	logStepMock: vi.fn()
}));

vi.mock('node:child_process', () => ({ spawn: spawnMock }));

vi.mock('../../cli/utils/package-manager.js', () => ({
	runPackageExec: runPackageExecMock,
	runPackageScript: runPackageScriptMock
}));

vi.mock('../../cli/utils/project.js', () => ({
	isSvelteKitProject: () => true
}));

vi.mock('@clack/prompts', () => ({
	cancel: vi.fn(),
	log: {
		step: logStepMock,
		info: logInfoMock,
		success: logSuccessMock,
		warn: vi.fn()
	}
}));

vi.mock('drizzle-kit/cli', () => ({
	push: sdkPushMock,
	pull: sdkPullMock,
	generate: sdkGenerateMock,
	check: sdkCheckMock,
	up: sdkUpMock
}));

import {
	buildDrizzleSdkOptions,
	describeMissingHints,
	extractDrizzleOutputTail,
	handleDbCommand,
	loadEnvForDb,
	reportDrizzleSdkResult,
	resolveDrizzleConfigPath,
	resolveDrizzleKitBin
} from '../../cli/commands/db.js';

const tempRoot = join(tmpdir(), `omni-cli-db-${Date.now()}`);

describe('omni db drizzle commands', () => {
	const originalDatabaseUrl = process.env.DATABASE_URL;
	const originalOtherEnv = process.env.OTHER_ENV;

	beforeEach(() => {
		vi.clearAllMocks();
		mkdirSync(tempRoot, { recursive: true });
		runPackageExecMock.mockResolvedValue({ name: 'npm', cwd: tempRoot });
		sdkPushMock.mockResolvedValue({ status: 'ok' });
		sdkPullMock.mockResolvedValue({ status: 'ok', schemaPath: 'schema.ts' });
		sdkGenerateMock.mockResolvedValue({ status: 'ok', migration_path: 'drizzle/0001.sql' });
		sdkCheckMock.mockResolvedValue({ status: 'no_changes' });
		sdkUpMock.mockResolvedValue({ status: 'ok', upgraded: ['0001'] });
		delete process.env.DATABASE_URL;
		delete process.env.OTHER_ENV;
	});

	afterEach(() => {
		if (originalDatabaseUrl === undefined) delete process.env.DATABASE_URL;
		else process.env.DATABASE_URL = originalDatabaseUrl;
		if (originalOtherEnv === undefined) delete process.env.OTHER_ENV;
		else process.env.OTHER_ENV = originalOtherEnv;
		rmSync(tempRoot, { recursive: true, force: true });
	});

	it('finds a default drizzle config or uses the explicit path', () => {
		expect(resolveDrizzleConfigPath(tempRoot)).toBeUndefined();

		const defaultConfig = join(tempRoot, 'drizzle.config.ts');
		writeFileSync(defaultConfig, 'export default {};');
		expect(resolveDrizzleConfigPath(tempRoot)).toBe(defaultConfig);

		expect(resolveDrizzleConfigPath(tempRoot, 'custom/drizzle.config.ts')).toBe(
			join(tempRoot, 'custom/drizzle.config.ts')
		);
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
		expect(process.env.LOCAL_ONLY).toBe('1');
	});

	it('builds drizzle-kit SDK options with config and db url only for supported commands', () => {
		expect(buildDrizzleSdkOptions('push', '/cfg.ts', 'postgres://db')).toEqual({
			config: '/cfg.ts',
			url: 'postgres://db'
		});
		expect(buildDrizzleSdkOptions('pull', undefined, 'postgres://db')).toEqual({
			url: 'postgres://db'
		});
		expect(buildDrizzleSdkOptions('generate', '/cfg.ts', 'postgres://db')).toEqual({
			config: '/cfg.ts'
		});
		expect(buildDrizzleSdkOptions('migrate', '/cfg.ts', 'postgres://db')).toEqual({
			config: '/cfg.ts'
		});
	});

	it('runs drizzle-kit through the SDK and reports success', async () => {
		await handleDbCommand({
			action: 'push',
			cwd: tempRoot,
			config: 'drizzle.config.ts',
			dbUrl: 'postgres://localhost/db'
		});

		expect(sdkPushMock).toHaveBeenCalledWith({
			config: join(tempRoot, 'drizzle.config.ts'),
			url: 'postgres://localhost/db'
		});
		expect(runPackageExecMock).not.toHaveBeenCalled();
		expect(logStepMock).toHaveBeenCalledWith(expect.stringContaining('drizzle-kit push'));
		expect(logSuccessMock).toHaveBeenCalledWith('drizzle-kit push completed.');
		// --db-url should not leak into process env after command
		expect(process.env.DATABASE_URL).toBeUndefined();
	});

	it('loads project env for SDK commands so DATABASE_URL from .env is available', async () => {
		writeFileSync(join(tempRoot, '.env'), 'DATABASE_URL=postgres://env/db\n');
		sdkPushMock.mockImplementation(async () => {
			expect(process.env.DATABASE_URL).toBe('postgres://env/db');
			return { status: 'ok' };
		});

		await handleDbCommand({ action: 'push', cwd: tempRoot });

		expect(sdkPushMock).toHaveBeenCalledWith({});
	});

	it('reports generated migration path and no-change status', async () => {
		await handleDbCommand({ action: 'generate', cwd: tempRoot, config: 'drizzle.config.ts' });
		expect(logSuccessMock).toHaveBeenCalledWith(expect.stringContaining('drizzle/0001.sql'));

		await handleDbCommand({ action: 'check', cwd: tempRoot, config: 'drizzle.config.ts' });
		expect(logInfoMock).toHaveBeenCalledWith('No schema changes detected.');
	});

	it('surfaces SDK errors and missing hints as failures', () => {
		expect(() =>
			reportDrizzleSdkResult('push', {
				status: 'error',
				error: { code: 'SQLITE_ERROR', message: 'boom', sql: 'DROP TABLE x' }
			})
		).toThrow(/boom.*SQLITE_ERROR.*DROP TABLE x/);

		expect(() =>
			reportDrizzleSdkResult('push', { status: 'missing_hints', unresolved: [{}, {}] })
		).toThrow(/2 confirmation hint/);

		expect(() =>
			reportDrizzleSdkResult('push', {
				status: 'error',
				error: {
					code: 'command_output_error',
					command: 'push',
					stage: 'ddl',
					dialect: 'postgresql'
				}
			})
		).toThrow(/command_output_error.*stage: ddl.*dialect: postgresql/);
	});

	it('runs migrate through the SDK up command', async () => {
		await handleDbCommand({ action: 'migrate', cwd: tempRoot, config: 'drizzle.config.ts' });

		expect(sdkUpMock).toHaveBeenCalledWith({ config: join(tempRoot, 'drizzle.config.ts') });
		expect(logSuccessMock).toHaveBeenCalledWith('Applied 1 migration(s).');
	});

	it('reports completion when drizzle-kit SDK exits the process with code 0', async () => {
		sdkGenerateMock.mockImplementationOnce(async () => {
			(process as NodeJS.Process & { exit: (code?: number) => never }).exit(0);
		});

		await expect(
			handleDbCommand({ action: 'generate', cwd: tempRoot, config: 'drizzle.config.ts' })
		).resolves.toBeUndefined();

		expect(logSuccessMock).toHaveBeenCalledWith('drizzle-kit generate completed.');
	});

	it('surfaces non-zero drizzle-kit SDK process exits as errors', async () => {
		sdkPushMock.mockImplementationOnce(async () => {
			(process as NodeJS.Process & { exit: (code?: number) => never }).exit(1);
		});

		await expect(handleDbCommand({ action: 'push', cwd: tempRoot })).rejects.toThrow(
			/drizzle-kit push exited with code 1/
		);
	});

	it('ignores synthetic exit envelope when drizzle-kit catches the intercepted exit', async () => {
		sdkGenerateMock.mockImplementationOnce(async () => {
			try {
				(process as NodeJS.Process & { exit: (code?: number) => never }).exit(0);
			} catch (error) {
				return {
					status: 'error',
					error: {
						code: 'internal_error',
						message: error instanceof Error ? error.message : String(error)
					}
				};
			}
		});

		await expect(
			handleDbCommand({ action: 'generate', cwd: tempRoot, config: 'drizzle.config.ts' })
		).resolves.toBeUndefined();

		expect(logSuccessMock).toHaveBeenCalledWith('drizzle-kit generate completed.');
	});

	it('recovers real JSON error envelope written before intercepted non-zero exit', async () => {
		sdkPushMock.mockImplementationOnce(async () => {
			process.stdout.write(
				JSON.stringify({
					status: 'error',
					error: { code: 'config_error', message: 'Cannot connect to database' }
				}) + '\n'
			);
			try {
				(process as NodeJS.Process & { exit: (code?: number) => never }).exit(1);
			} catch (error) {
				return {
					status: 'error',
					error: {
						code: 'internal_error',
						message: error instanceof Error ? error.message : String(error)
					}
				};
			}
		});

		await expect(
			handleDbCommand({ action: 'push', cwd: tempRoot, config: 'drizzle.config.ts' })
		).rejects.toThrow(/Cannot connect to database/);
	});

	it('includes unresolved table/column details in missing_hints errors', () => {
		const message = describeMissingHints('generate', {
			status: 'missing_hints',
			unresolved: [
				{ table: 'user', column: 'email_verified', reason: 'rename or recreate' },
				'organizations.name'
			]
		});
		expect(message).toContain('2 confirmation hint(s)');
		expect(message).toContain('user: email_verified: rename or recreate');
		expect(message).toContain('- organizations.name');
	});

	it('strips ANSI and resolves carriage-return overwrites in captured output', () => {
		const output =
			'\x1b[33mGenerating 50%\x1b[0m\r\x1b[31mERROR: permission denied for table user\x1b[0m\n' +
			'[omni:db] internal debug line\n' +
			'last line';
		expect(extractDrizzleOutputTail(output)).toBe(
			'ERROR: permission denied for table user\nlast line'
		);
	});

	it('spawns the installed drizzle-kit CLI with inherited stdio for interactive generate', async () => {
		writeFileSync(join(tempRoot, 'drizzle.config.ts'), 'export default {};');

		// Resolves from omni-svelte's own deps (not the user's project node_modules).
		const bin = resolveDrizzleKitBin();
		expect(bin).toBeTruthy();
		expect(bin!.replaceAll('\\', '/')).toMatch(/drizzle-kit\/.*bin\.(cjs|mjs|js)$/);

		const child = new EventEmitter();
		spawnMock.mockReturnValue(child);

		const originalIsTTY = process.stdin.isTTY;
		(process.stdin as { isTTY?: boolean }).isTTY = true;
		try {
			const promise = handleDbCommand({
				action: 'generate',
				cwd: tempRoot,
				config: 'drizzle.config.ts'
			});
			child.emit('close', 0);
			await promise;

			expect(spawnMock).toHaveBeenCalledTimes(1);
			const [cmd, args, opts] = spawnMock.mock.calls[0] as [
				string,
				string[],
				Record<string, unknown>
			];
			expect(cmd).toBe(process.execPath);
			expect(String(args[0]).replaceAll('\\', '/')).toMatch(/drizzle-kit\/.*bin\.(cjs|mjs|js)$/);
			expect(args.slice(1)).toEqual(['generate', '--config', join(tempRoot, 'drizzle.config.ts')]);
			expect(opts).toEqual(expect.objectContaining({ cwd: tempRoot, stdio: 'inherit' }));
			expect(sdkGenerateMock).not.toHaveBeenCalled();
			expect(logSuccessMock).toHaveBeenCalledWith('drizzle-kit generate completed.');
		} finally {
			(process.stdin as { isTTY?: boolean }).isTTY = originalIsTTY;
		}
	});
	it('keeps studio on the CLI (long-running, not in SDK)', async () => {
		writeFileSync(join(tempRoot, '.env'), 'DATABASE_URL=postgres://env/db\n');

		await handleDbCommand({ action: 'studio', cwd: tempRoot });

		expect(runPackageExecMock).toHaveBeenCalledWith(
			'drizzle-kit',
			['studio'],
			tempRoot,
			undefined,
			{ env: expect.objectContaining({ DATABASE_URL: 'postgres://env/db' }) }
		);
	});
});

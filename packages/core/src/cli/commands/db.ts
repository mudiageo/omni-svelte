import { cancel, log } from '@clack/prompts';
import pc from 'picocolors';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseEnv } from 'node:util';
import { runPackageExec, runPackageScript } from '../utils/package-manager.js';
import { isSvelteKitProject } from '../utils/project.js';

export type DbAction =
	| 'seed'
	| 'studio'
	| 'push'
	| 'pull'
	| 'generate'
	| 'check'
	| 'migrate'
	| 'rollback'
	| 'fresh';

export interface DbCommandOptions {
	dbUrl?: string;
	action: DbAction;
	cwd?: string;
	config?: string;
	script?: string;
}

type DrizzleAction = 'push' | 'pull' | 'generate' | 'check' | 'migrate';

const CONFIG_FILENAMES = [
	'drizzle.config.ts',
	'drizzle.config.mts',
	'drizzle.config.js',
	'drizzle.config.mjs'
];

export function resolveDrizzleConfigPath(cwd: string, config?: string): string | undefined {
	if (config) return resolve(cwd, config);

	const found = CONFIG_FILENAMES.map((filename) => join(cwd, filename)).find((path) =>
		existsSync(path)
	);

	return found;
}

export function loadEnvForDb(cwd: string): void {
	for (const filename of ['.env', '.env.local']) {
		const file = join(cwd, filename);
		if (!existsSync(file)) continue;
		try {
			const parsed = parseEnv(readFileSync(file, 'utf8'));
			for (const [key, value] of Object.entries(parsed)) {
				if (process.env[key] === undefined) process.env[key] = value;
			}
		} catch {
			// Ignore unreadable/malformed env files; explicit --db-url or shell env still works.
		}
	}
}

export function buildDrizzleCommandArgs(action: DrizzleAction, config?: string): string[] {
	return [action, ...(config ? ['--config', config] : [])];
}

export async function handleDbCommand(options: DbCommandOptions): Promise<void> {
	const cwd = options.cwd ?? process.cwd();

	// Guard: only allow running in a SvelteKit project
	if (!isSvelteKitProject(cwd)) {
		cancel(
			`@sveltejs/kit not found in ${pc.bold(cwd)}.\nRun ${pc.cyan('omni db')} from within a SvelteKit project.`
		);
		process.exitCode = 1;
		return;
	}

	switch (options.action) {
		case 'seed':
			await runDbSeed(cwd, options.script);
			break;
		case 'studio':
			await runDrizzleStudio(cwd, options.config, options.dbUrl);
			break;
		case 'push':
		case 'pull':
		case 'generate':
		case 'check':
		case 'migrate':
			await runDrizzleCommand(options.action, cwd, options.config, options.dbUrl);
			break;
		case 'rollback':
			log.warn('Rollback workflow depends on your migration strategy.');
			log.info('Run `omni db check` and apply a manual rollback migration if needed.');
			break;
		case 'fresh':
			log.warn('Fresh reset is not automated yet for safety.');
			log.info('Drop your schema/database manually, then run `omni db migrate`.');
			break;
		default:
			throw new Error(`Unknown DB command: ${options.action}`);
	}
}

async function runDbSeed(cwd: string, script = 'db:seed') {
	log.step(`Running ${pc.bold(script)} script...`);
	await runPackageScript(script, [], cwd);
}

async function runDrizzleCommand(
	action: DrizzleAction,
	cwd: string,
	config?: string,
	dbUrl?: string
) {
	const configPath = resolveDrizzleConfigPath(cwd, config);
	loadEnvForDb(cwd);
	if (dbUrl) process.env.DATABASE_URL = dbUrl;

	const args = buildDrizzleCommandArgs(action, config ?? configPath);
	log.step(`Running ${pc.bold(`drizzle-kit ${action}`)}...`);

	await runPackageExec('drizzle-kit', args, cwd, undefined, {
		env: { ...process.env, ...(dbUrl ? { DATABASE_URL: dbUrl } : {}) }
	});
}

async function runDrizzleStudio(cwd: string, config?: string, dbUrl?: string) {
	// Keep studio on the CLI: it needs the loaded config/schema runtime and starts a
	// long-running server, which is not exposed by the Drizzle Kit SDK.
	const configPath = resolveDrizzleConfigPath(cwd, config);
	loadEnvForDb(cwd);
	if (dbUrl) process.env.DATABASE_URL = dbUrl;

	log.step(`Running ${pc.bold('drizzle-kit studio')}...`);
	await runPackageExec(
		'drizzle-kit',
		['studio', ...(config ? ['--config', config] : configPath ? ['--config', configPath] : [])],
		cwd,
		undefined,
		{
			env: { ...process.env, ...(dbUrl ? { DATABASE_URL: dbUrl } : {}) }
		}
	);
}

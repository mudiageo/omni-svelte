import { cancel, confirm, isCancel, log, select } from '@clack/prompts';
import pc from 'picocolors';
import { spawn } from 'node:child_process';
import {
	cpSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync
} from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative, resolve } from 'node:path';
import { parseEnv } from 'node:util';
import {
	AUTH_SCHEMA_CONFIG_SPECIFIER,
	AUTH_SCHEMA_FILE,
	AUTH_SCHEMA_META_FILE,
	DEFAULT_DRIZZLE_SCHEMA_PATH
} from '../../paths.js';
import { MARKER as DRIZZLE_CONFIG_MARKER } from '../../vite/drizzle-config.js';
import {
	detectDialectFromSchemaContent,
	normalizeDialect,
	resolveDatabaseConfig,
	toDrizzleConfigDialect,
	type DatabaseDialect
} from '../../database/dialect.js';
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
	| 'fresh'
	| 'switch';

export interface DbCommandOptions {
	dbUrl?: string;
	action: DbAction;
	cwd?: string;
	config?: string;
	script?: string;
	dialect?: string;
}

type SdkAction = 'push' | 'pull' | 'generate' | 'check' | 'migrate';

interface DrizzleSdkResult {
	status?: string;
	dialect?: string;
	migration_path?: string;
	schemaPath?: string;
	upgraded?: string[];
	unresolved?: readonly unknown[];
	error?: {
		code?: string;
		message?: string;
		sql?: string;
		command?: string;
		stage?: string;
		[key: string]: unknown;
	};
}

const SDK_COMMANDS: Record<SdkAction, string> = {
	push: 'push',
	pull: 'pull',
	generate: 'generate',
	check: 'check',
	migrate: 'up'
};

const CONFIG_FILENAMES = [
	'drizzle.config.ts',
	'drizzle.config.mts',
	'drizzle.config.js',
	'drizzle.config.mjs'
];

const ANSI_ESCAPE = new RegExp(`${String.fromCharCode(27)}\\[[0-9;?]*[A-Za-z]`, 'g');

export function resolveDrizzleConfigPath(cwd: string, config?: string): string | undefined {
	if (config) return resolve(cwd, config);

	return CONFIG_FILENAMES.map((filename) => join(cwd, filename)).find((path) => existsSync(path));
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

export function buildDrizzleSdkOptions(
	action: SdkAction,
	configPath?: string,
	dbUrl?: string
): Record<string, unknown> {
	const options: Record<string, unknown> = {};

	if (configPath) options.config = configPath;
	if (dbUrl && (action === 'push' || action === 'pull')) options.url = dbUrl;

	return options;
}

function describeSdkError(action: SdkAction, result: DrizzleSdkResult): string {
	const error = result.error;
	if (!error) return `drizzle-kit ${action} failed`;

	const parts = [
		error.message || `drizzle-kit ${action} failed`,
		error.code && `(${error.code})`,
		error.stage && `stage: ${error.stage}`,
		error.sql && `SQL: ${error.sql}`
	].filter(Boolean) as string[];

	// drizzle-kit SDK errors sometimes carry details under custom keys (e.g. `errors` for schema issues).
	// Include serializable scalar/array details so users see the real failure instead of only a code.
	for (const [key, value] of Object.entries(error)) {
		if (['message', 'code', 'stage', 'sql'].includes(key)) continue;
		if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
			parts.push(`${key}: ${value}`);
			continue;
		}
		if (value === null || typeof value !== 'object') continue;
		try {
			const json = JSON.stringify(value);
			if (json && json.length <= 1000) parts.push(`${key}: ${json}`);
		} catch {
			// Ignore non-serializable error metadata.
		}
	}

	return parts.join(' ');
}

/**
 * Strips ANSI codes and resolves `\r` TTY overwrites, returning the last
 * non-empty output lines captured from drizzle-kit before it exited.
 */
export function extractDrizzleOutputTail(text: string, maxLines = 30): string {
	const cleaned = text.replace(ANSI_ESCAPE, '');
	const lines = cleaned
		.split(/\r\n|\n/)
		.map((line) => {
			const segments = line
				.split('\r')
				.map((segment) => segment.trimEnd())
				.filter((segment) => segment.trim().length > 0);
			return segments[segments.length - 1] ?? '';
		})
		.filter((line) => line.length > 0 && !line.includes('[omni:db]'));
	const tail = lines.slice(-maxLines).join('\n');
	if (tail) return tail;
	// Fallback: show raw tail so we don't lose non-line/ANSI-only output.
	const raw = cleaned.replace(/\s+/g, ' ').trim();
	return raw ? raw.slice(-800) : '';
}

export function describeMissingHints(action: SdkAction, result: DrizzleSdkResult): string {
	const count = result.unresolved?.length ?? 0;
	const details = (result.unresolved ?? [])
		.map((item) => {
			if (typeof item === 'string') return `- ${item}`;
			if (!item || typeof item !== 'object') return undefined;
			const rec = item as Record<string, unknown>;
			const parts = [
				rec.table ?? rec.tableName,
				rec.column ?? rec.columnName,
				rec.statement ?? rec.sql,
				rec.reason ?? rec.hint
			]
				.map((p) => (typeof p === 'string' || typeof p === 'number' ? String(p) : undefined))
				.filter(Boolean);
			if (parts.length) return `- ${parts.join(': ')}`;
			try {
				const json = JSON.stringify(rec);
				return json && json.length <= 500 ? `- ${json}` : undefined;
			} catch {
				return undefined;
			}
		})
		.filter(Boolean)
		.slice(0, 30)
		.join('\n');

	const guidance = process.stdin.isTTY
		? "Answer drizzle-kit's interactive prompts, or rerun with --force/--auto for non-interactive use."
		: 'Rerun in an interactive terminal so drizzle-kit can prompt for confirmations, or pass --force/--auto.';
	return (
		`drizzle-kit ${action} needs ${count} confirmation hint(s).` +
		(details ? `\n${details}` : '') +
		`\n${guidance}`
	);
}

export function reportDrizzleSdkResult(action: SdkAction, result: DrizzleSdkResult): void {
	if (result.status === 'error') {
		throw new Error(describeSdkError(action, result));
	}

	if (result.status === 'missing_hints') {
		throw new Error(describeMissingHints(action, result));
	}

	if (result.status === 'no_changes') {
		log.info('No schema changes detected.');
		return;
	}

	if (result.status === 'ok') {
		if (action === 'generate' && result.migration_path) {
			log.success(`Migration generated: ${pc.bold(result.migration_path)}`);
		} else if (action === 'pull' && result.schemaPath) {
			log.success(`Schema introspected: ${pc.bold(result.schemaPath)}`);
		} else if (action === 'migrate' && result.upgraded?.length) {
			log.success(`Applied ${result.upgraded.length} migration(s).`);
		} else {
			log.success(`drizzle-kit ${action} completed.`);
		}
		return;
	}

	throw new Error(`Unexpected drizzle-kit ${action} response: ${result.status ?? 'unknown'}`);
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
		case 'switch':
			await runDbSwitch(cwd, options.config, options.dialect);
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

type SwitchDialect = DatabaseDialect;

function formatDialectLabel(dialect: SwitchDialect): string {
	switch (dialect) {
		case 'pg':
			return 'PostgreSQL (postgres-js)';
		case 'mysql':
			return 'MySQL (mysql2)';
		case 'sqlite':
			return 'SQLite (libsql, local file)';
	}
}

export function parseSchemaPathsFromDrizzleConfig(content: string): string[] {
	const arrayMatch = content.match(/schema\s*:\s*\[([^\]]+)\]/m);
	const singleMatch = content.match(/schema\s*:\s*['"]([^'"]+)['"]/m);
	const raw = arrayMatch
		? [...arrayMatch[1].matchAll(/['"]([^'"]+)['"]/g)].map((m) => m[1])
		: singleMatch
			? [singleMatch[1]]
			: [];
	return raw.filter((p) => !p.includes('.omni/auth-schema'));
}

function isGeneratedSchemaFile(filePath: string): boolean {
	if (!existsSync(filePath)) return false;
	try {
		const content = readFileSync(filePath, 'utf8');
		return content.includes('Auto-generated by omni-svelte');
	} catch {
		return false;
	}
}

function collectGeneratedFiles(targetPath: string): string[] {
	if (!existsSync(targetPath)) return [];
	let s;
	try {
		s = statSync(targetPath);
	} catch {
		return [];
	}
	if (s.isFile()) {
		return isGeneratedSchemaFile(targetPath) ? [targetPath] : [];
	}
	if (s.isDirectory()) {
		const out: string[] = [];
		for (const entry of readdirSync(targetPath, { withFileTypes: true })) {
			const full = join(targetPath, entry.name);
			if (entry.isDirectory()) out.push(...collectGeneratedFiles(full));
			else if (
				entry.isFile() &&
				/\.(ts|js|mts|mjs)$/.test(entry.name) &&
				isGeneratedSchemaFile(full)
			) {
				out.push(full);
			}
		}
		return out;
	}
	return [];
}

function resolveGeneratedSchemaTargets(cwd: string, configPath?: string): string[] {
	const targets = new Set<string>();
	if (configPath && existsSync(configPath)) {
		const content = readFileSync(configPath, 'utf8');
		for (const schemaPath of parseSchemaPathsFromDrizzleConfig(content)) {
			const normalized = schemaPath.replace(/\\/g, '/');
			if (normalized.includes('*')) {
				// Directory glob like ./src/lib/db/server/**/*.ts -> back up the directory.
				const base = normalized.split('*')[0].replace(/\/$/, '');
				if (base) targets.add(resolve(cwd, base));
			} else {
				targets.add(resolve(cwd, normalized));
			}
		}
	}

	// Common default when no config/parse result is available.
	if (targets.size === 0) {
		const fallback = resolve(cwd, DEFAULT_DRIZZLE_SCHEMA_PATH);
		if (existsSync(fallback)) targets.add(fallback);
	}

	return [...targets];
}

function backupPath(cwd: string, source: string, backupRoot: string): string | undefined {
	if (!existsSync(source)) return undefined;
	const rel = relative(cwd, source);
	const safeRel = rel.startsWith('..') ? source.replace(/[:\\/]/g, '_') : rel;
	const destination = join(backupRoot, safeRel);
	mkdirSync(dirname(destination), { recursive: true });
	cpSync(source, destination, { recursive: true, force: true });
	return destination;
}

function isKnownGeneratedArtifact(target: string): boolean {
	const normalized = target.replace(/\\/g, '/');
	return (
		normalized.endsWith('/.omni/auth-schema.ts') ||
		normalized.endsWith('/.omni/auth-schema.meta.json') ||
		normalized === AUTH_SCHEMA_FILE ||
		normalized.endsWith(`/${AUTH_SCHEMA_FILE}`) ||
		normalized.endsWith(`/${AUTH_SCHEMA_META_FILE}`)
	);
}

function removeGeneratedTarget(target: string): string[] {
	if (!existsSync(target)) return [];
	let s;
	try {
		s = statSync(target);
	} catch {
		return [];
	}
	if (s.isFile()) {
		// Remove known .omni artifacts, or configured schema outputs that carry the omni marker.
		if (isKnownGeneratedArtifact(target) || isGeneratedSchemaFile(target)) {
			rmSync(target, { force: true });
			return [target];
		}
		return [];
	}
	if (s.isDirectory()) {
		// Never recursively delete arbitrary dirs; only remove marker-marked generated files.
		const files = collectGeneratedFiles(target);
		for (const file of files) rmSync(file, { force: true });
		return files;
	}
	return [];
}

export function detectCurrentDialect(cwd: string, configPath?: string): SwitchDialect | undefined {
	// Prefer explicit drizzle.config.ts dialect.
	if (configPath && existsSync(configPath)) {
		const content = readFileSync(configPath, 'utf8');
		const match = content.match(/dialect\s*:\s*['"]([^'"]+)['"]/m);
		const normalized = normalizeDialect(match?.[1]);
		if (normalized) return normalized;
	}

	// Fall back to generated auth schema / schema files.
	const authSchema = join(cwd, AUTH_SCHEMA_FILE);
	if (existsSync(authSchema)) {
		const detected = detectDialectFromSchemaContent(readFileSync(authSchema, 'utf8'));
		if (detected) return detected;
	}

	return undefined;
}

export function assertDrizzleConfigSwitchable(cwd: string, configPath: string | undefined): string {
	const targetPath = configPath ?? join(cwd, 'drizzle.config.ts');
	if (!existsSync(targetPath)) return targetPath;
	const existing = readFileSync(targetPath, 'utf8');
	if (!existing.trimStart().startsWith(DRIZZLE_CONFIG_MARKER)) {
		throw new Error(
			`${pc.bold(relative(cwd, targetPath))} is not omni-managed (missing marker). ` +
				`Update its dialect to the target dialect manually, or add the "${DRIZZLE_CONFIG_MARKER}" marker as the first line if you want omni to manage it.`
		);
	}
	return targetPath;
}

export function updateDrizzleConfigForDialect(
	cwd: string,
	configPath: string | undefined,
	dialect: SwitchDialect,
	opts: { hadAuthSchema?: boolean } = {}
): string {
	const targetPath = configPath ?? join(cwd, 'drizzle.config.ts');
	const exists = existsSync(targetPath);
	const existing = exists ? readFileSync(targetPath, 'utf8') : '';

	if (exists && !existing.trimStart().startsWith(DRIZZLE_CONFIG_MARKER)) {
		// Safety net (should be pre-validated by assertDrizzleConfigSwitchable).
		throw new Error(
			`${pc.bold(relative(cwd, targetPath))} is not omni-managed (missing marker). ` +
				`Update its dialect to '${toDrizzleConfigDialect(dialect)}' manually.`
		);
	}

	// Preserve schema/out/auth schema wiring when we can parse it.
	const schemaPaths = existing ? parseSchemaPathsFromDrizzleConfig(existing) : [];
	const schemaGlob = schemaPaths[0] ?? DEFAULT_DRIZZLE_SCHEMA_PATH;
	const outMatch = existing.match(/out\s*:\s*['"]([^'"]+)['"]/m);
	const migrationsOut = outMatch?.[1] ?? './drizzle';
	const hadAuthSchema = opts.hadAuthSchema ?? existsSync(join(cwd, AUTH_SCHEMA_FILE));
	const authSchemaPath = hadAuthSchema ? AUTH_SCHEMA_CONFIG_SPECIFIER : undefined;
	const verbose = !/verbose\s*:\s*false/m.test(existing);
	const strict = !/strict\s*:\s*false/m.test(existing);

	// Preserve extra non-auth schema entries when present.
	const extraSchemaPaths = schemaPaths.slice(1).filter((p) => !p.includes('.omni/auth-schema'));
	const schemaField = extraSchemaPaths.length > 0 ? [schemaGlob, ...extraSchemaPaths] : schemaGlob;

	const next = buildDrizzleConfigContentWithSchemaField(
		schemaField,
		migrationsOut,
		toDrizzleConfigDialect(dialect),
		verbose,
		strict,
		authSchemaPath,
		undefined,
		'camel'
	);
	writeFileSync(targetPath, next, 'utf8');
	return targetPath;
}

function buildDrizzleConfigContentWithSchemaField(
	schema: string | string[],
	migrationsOut: string,
	dialect: string,
	verbose = true,
	strict = true,
	authSchemaPath?: string,
	sqliteFallbackUrl?: string,
	introspectCasing: 'camel' | 'preserve' = 'camel'
): string {
	const schemaValues = [...(Array.isArray(schema) ? schema : [schema])];
	if (authSchemaPath && !schemaValues.includes(authSchemaPath)) schemaValues.push(authSchemaPath);
	const schemaLine =
		schemaValues.length === 1
			? `\tschema: '${schemaValues[0]}',`
			: `\tschema: [${schemaValues.map((s) => `'${s}'`).join(', ')}],`;

	const isSqlite = dialect === 'sqlite';
	const envGuard = isSqlite
		? []
		: [`if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is not set');`, ``];
	const credentialsLine = isSqlite
		? `\tdbCredentials: { url: process.env.DATABASE_URL ?? '${sqliteFallbackUrl ?? 'file:./data/local.db'}', ...(process.env.DATABASE_AUTH_TOKEN ? { authToken: process.env.DATABASE_AUTH_TOKEN } : {}) },`
		: `\tdbCredentials: { url: process.env.DATABASE_URL },`;

	return [
		`${DRIZZLE_CONFIG_MARKER} Run \`pnpm dev\` to refresh.`,
		`// Source: vite.config.ts → omniSvelte plugin option schema.output.drizzle`,
		`import { defineConfig } from '${'omni-svelte'}/drizzle/kit';`,
		``,
		...envGuard,
		`export default defineConfig({`,
		schemaLine,
		`\tout: '${migrationsOut}',`,
		`\tdialect: '${dialect}',`,
		credentialsLine,
		`\tintrospect: { casing: '${introspectCasing}' },`,
		`\tverbose: ${verbose},`,
		`\tstrict: ${strict},`,
		`});`,
		``
	].join('\n');
}

async function runDbSwitch(cwd: string, config?: string, dialectArg?: string) {
	loadEnvForDb(cwd);
	const configPath = resolveDrizzleConfigPath(cwd, config);

	if (dialectArg !== undefined && !normalizeDialect(dialectArg)) {
		throw new Error(`Unsupported dialect "${String(dialectArg)}". Use: pg, mysql, or sqlite.`);
	}

	let target = normalizeDialect(dialectArg);
	if (!target) {
		const selected = await select<SwitchDialect>({
			message: 'Select the target database dialect',
			options: [
				{ value: 'sqlite', label: 'SQLite — local file / libsql (zero-config)' },
				{ value: 'pg', label: 'PostgreSQL — postgres-js' },
				{ value: 'mysql', label: 'MySQL — mysql2' }
			]
		});
		if (isCancel(selected)) {
			cancel('Operation cancelled');
			return;
		}
		target = selected;
	}

	const current = detectCurrentDialect(cwd, configPath) ?? resolveDatabaseConfig().dialect;
	log.info(`Current dialect: ${pc.bold(formatDialectLabel(current))}`);
	log.info(`Target dialect:  ${pc.bold(formatDialectLabel(target))}`);

	if (current === target) {
		log.success(`Already using ${formatDialectLabel(target)}.`);
		return;
	}

	// Validate before mutating anything.
	const drizzleConfigTarget = assertDrizzleConfigSwitchable(cwd, configPath);
	const hadAuthSchema = existsSync(join(cwd, AUTH_SCHEMA_FILE));
	const generatedTargets = [
		join(cwd, AUTH_SCHEMA_FILE),
		join(cwd, AUTH_SCHEMA_META_FILE),
		...resolveGeneratedSchemaTargets(cwd, configPath)
	];

	const shouldContinue = await confirm({
		message: `Switch to ${formatDialectLabel(target)}? This will back up generated schema artifacts and remove generated schema files so they regenerate cleanly.`,
		initialValue: false
	});
	if (isCancel(shouldContinue) || !shouldContinue) {
		cancel('Operation cancelled');
		return;
	}

	const stamp = new Date().toISOString().replace(/[:.]/g, '-');
	const backupRoot = join(
		cwd,
		'.omni',
		'backups',
		`dialect-switch-${current}-to-${target}-${stamp}`
	);
	mkdirSync(backupRoot, { recursive: true });

	const backedUp: string[] = [];
	const removed: string[] = [];
	for (const targetPath of [...new Set(generatedTargets)]) {
		const dest = backupPath(cwd, targetPath, backupRoot);
		if (dest) {
			backedUp.push(relative(cwd, targetPath));
			const removedFiles = removeGeneratedTarget(targetPath);
			for (const f of removedFiles) removed.push(relative(cwd, f));
		}
	}

	const drizzleConfigPath = updateDrizzleConfigForDialect(
		cwd,
		configPath ?? drizzleConfigTarget,
		target,
		{
			hadAuthSchema
		}
	);

	log.success(`Backed up ${backedUp.length} artifact(s) to ${pc.bold(relative(cwd, backupRoot))}`);
	if (backedUp.length > 0) {
		log.info(`Backed up: ${backedUp.map((p) => pc.dim(p)).join(', ')}`);
	}
	if (removed.length > 0) {
		log.info(`Removed generated schema file(s): ${removed.map((p) => pc.dim(p)).join(', ')}`);
	} else {
		log.warn('No generated schema files were removed (only backups were created).');
	}
	log.success(
		`Updated ${pc.bold(relative(cwd, drizzleConfigPath))} for ${formatDialectLabel(target)}.`
	);

	const nextUrl =
		target === 'sqlite'
			? 'file:./data/local.db'
			: target === 'mysql'
				? 'mysql://user:password@localhost:3306/mydb'
				: 'postgres://user:password@localhost:5432/mydb';
	log.info('Next steps:');
	log.info(`  1. Set ${pc.bold('DATABASE_URL')} for ${target} (example: ${pc.cyan(nextUrl)})`);
	if (target === 'sqlite') {
		log.info(
			`     For remote Turso/libsql, also set ${pc.bold('DATABASE_AUTH_TOKEN')} (and use a libsql:// URL).`
		);
	}
	log.info(
		`  2. Run ${pc.cyan('omni dev')} (or ${pc.cyan('vp dev')}) to regenerate schemas/models for the new dialect`
	);
	log.info(
		`  3. Run ${pc.cyan('omni db push')} or ${pc.cyan('omni db migrate')} against the target database`
	);
}

async function runDbSeed(cwd: string, script = 'db:seed') {
	log.step(`Running ${pc.bold(script)} script...`);
	await runPackageScript(script, [], cwd);
}

/**
 * Locates the drizzle-kit CLI binary shipped with omni-svelte's dependencies.
 * Resolved from this package (not the user's project) so consumers don't need
 * drizzle-kit installed in their own node_modules (pnpm won't hoist it).
 */
export function resolveDrizzleKitBin(): string | undefined {
	try {
		const require = createRequire(import.meta.url);
		const entry = require.resolve('drizzle-kit');
		const packageDir = dirname(entry);
		const pkgPath = join(packageDir, 'package.json');
		if (existsSync(pkgPath)) {
			const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as {
				bin?: string | Record<string, string>;
			};
			const binRel = typeof pkg.bin === 'string' ? pkg.bin : pkg.bin?.['drizzle-kit'];
			if (binRel) {
				const binPath = resolve(packageDir, binRel);
				if (existsSync(binPath)) return binPath;
			}
		}
		const fallback = join(packageDir, 'bin.js');
		return existsSync(fallback) ? fallback : undefined;
	} catch {
		return undefined;
	}
}

/**
 * Runs drizzle-kit as a child process with inherited stdio so its interactive
 * rename/data-loss prompts and real-time TTY rendering work as designed.
 */
async function runDrizzleCli(
	action: SdkAction,
	cwd: string,
	configPath?: string,
	dbUrl?: string
): Promise<boolean> {
	const bin = resolveDrizzleKitBin();
	if (!bin) return false;

	const args = [bin, action];
	if (configPath) args.push('--config', configPath);

	await new Promise<void>((resolvePromise, reject) => {
		const child = spawn(process.execPath, args, {
			cwd,
			stdio: 'inherit',
			env: { ...process.env, ...(dbUrl ? { DATABASE_URL: dbUrl } : {}) }
		});
		child.on('error', reject);
		child.on('close', (code, signal) => {
			if (code === 0) resolvePromise();
			else
				reject(
					new Error(
						`drizzle-kit ${action} failed (${signal ? `signal ${signal}` : `exit code ${String(code)}`})`
					)
				);
		});
	});
	log.success(`drizzle-kit ${action} completed.`);
	return true;
}

async function runDrizzleCommand(action: SdkAction, cwd: string, config?: string, dbUrl?: string) {
	const debugDb = process.env.OMNI_DEBUG_DB === '1' || process.env.OMNI_DEBUG_DB === 'true';
	const dbg = (message: string) => {
		if (debugDb) log.info(`[omni:db] ${message}`);
	};

	const configPath = resolveDrizzleConfigPath(cwd, config);
	loadEnvForDb(cwd);

	// drizzle-kit's interactive confirmation prompts only work when it owns the
	// TTY. For generate/push in a terminal, run its CLI directly instead of
	// invoking the SDK in-process and returning `missing_hints`.
	if (
		process.stdin.isTTY &&
		(action === 'generate' || action === 'push') &&
		(await runDrizzleCli(action, cwd, configPath, dbUrl))
	) {
		return;
	}

	const sdkOptions = buildDrizzleSdkOptions(action, configPath, dbUrl);
	dbg(`cwd=${cwd}`);
	dbg(`config=${configPath ?? '(none)'}`);
	dbg(`DATABASE_URL=${process.env.DATABASE_URL ? '(set)' : '(unset)'}`);

	log.step(`Running ${pc.bold(`drizzle-kit ${action}`)}...`);

	const sdk = (await import('drizzle-kit/cli')) as unknown as Record<string, unknown>;
	const command = sdk[SDK_COMMANDS[action]] as
		| ((opts: Record<string, unknown>) => Promise<DrizzleSdkResult>)
		| undefined;

	if (typeof command !== 'function') {
		throw new Error(`drizzle-kit SDK does not expose the ${action} command.`);
	}
	dbg(`loaded drizzle-kit/cli command=${SDK_COMMANDS[action]}`);

	const previousUrl = process.env.DATABASE_URL;
	if (dbUrl) process.env.DATABASE_URL = dbUrl;

	const realExit = process.exit.bind(process);
	let exitCode: number | undefined;
	let exitStack = '';
	const exitSentinel = new Error('__OMNI_DRIZZLE_KIT_EXIT__');
	const captured: string[] = [];
	const capture = (chunk: unknown) => {
		const text =
			typeof chunk === 'string'
				? chunk
				: chunk instanceof Uint8Array
					? Buffer.from(chunk).toString('utf8')
					: String(chunk ?? '');
		if (text) captured.push(text);
		if (captured.length > 120) captured.splice(0, captured.length - 120);
	};
	const origStdoutWrite = process.stdout.write.bind(process.stdout);
	const origStderrWrite = process.stderr.write.bind(process.stderr);
	(process.stdout.write as unknown) = ((chunk: unknown, ...args: unknown[]) => {
		capture(chunk);
		return (origStdoutWrite as any)(chunk, ...args);
	}) as typeof process.stdout.write;
	(process.stderr.write as unknown) = ((chunk: unknown, ...args: unknown[]) => {
		capture(chunk);
		return (origStderrWrite as any)(chunk, ...args);
	}) as typeof process.stderr.write;
	(process as NodeJS.Process & { exit: (code?: number) => never }).exit = ((code?: number) => {
		exitCode = typeof code === 'number' ? code : 0;
		exitStack = new Error('process.exit stack').stack?.split('\n').slice(1, 8).join('\n') ?? '';
		dbg(`intercepted process.exit(${String(exitCode)})`);
		if (debugDb && exitStack) dbg(`exit stack:\n${exitStack}`);
		throw exitSentinel;
	}) as typeof process.exit;

	const isSyntheticExitError = (error: unknown) =>
		error === exitSentinel ||
		(error instanceof Error && error.message === '__OMNI_DRIZZLE_KIT_EXIT__') ||
		(typeof (error as { message?: unknown } | undefined)?.message === 'string' &&
			(error as { message: string }).message.includes('__OMNI_DRIZZLE_KIT_EXIT__'));
	const isSyntheticExitEnvelope = (result: unknown) => {
		const msg = (result as { error?: { message?: unknown } } | undefined)?.error?.message;
		return typeof msg === 'string' && msg.includes('__OMNI_DRIZZLE_KIT_EXIT__');
	};
	const extractEnvelopeFromCaptured = (): DrizzleSdkResult | undefined => {
		const text = captured.join('');
		// drizzle-kit handlers often write the JSON envelope to stdout before calling process.exit().
		// Because we intercept exit (and drizzle-kit may then wrap our sentinel), recover that envelope.
		const lines = text
			.split(/\r?\n/)
			.map((l) => l.trim())
			.filter(Boolean);
		for (let i = lines.length - 1; i >= 0; i--) {
			const line = lines[i];
			if (!line.startsWith('{') || !line.includes('"status"')) continue;
			try {
				const parsed = JSON.parse(line) as DrizzleSdkResult;
				if (
					parsed &&
					typeof parsed === 'object' &&
					'status' in (parsed as Record<string, unknown>)
				) {
					if (!isSyntheticExitEnvelope(parsed)) return parsed;
				}
			} catch {
				// ignore
			}
		}
		// Fallback: attempt to parse any JSON object blobs.
		const candidates = text.match(/\{[^\n\r]*\}/g) ?? [];
		for (let i = candidates.length - 1; i >= 0; i--) {
			const candidate = candidates[i];
			if (!candidate.includes('"status"')) continue;
			try {
				const parsed = JSON.parse(candidate) as DrizzleSdkResult;
				if (
					parsed &&
					typeof parsed === 'object' &&
					'status' in (parsed as Record<string, unknown>)
				) {
					if (!isSyntheticExitEnvelope(parsed)) return parsed;
				}
			} catch {
				// ignore
			}
		}
		return undefined;
	};
	const drizzleOutputTail = () => extractDrizzleOutputTail(captured.join(''));

	try {
		dbg('calling drizzle-kit SDK...');
		const result = await command(sdkOptions);
		dbg(
			`sdk returned (exitCode=${String(exitCode)}, status=${String((result as { status?: unknown } | undefined)?.status)})`
		);
		if (debugDb) {
			try {
				dbg(`sdk result=${JSON.stringify(result)}`);
			} catch {
				dbg('sdk result=[unserializable]');
			}
		}
		if (exitCode !== undefined) {
			const recovered = extractEnvelopeFromCaptured();
			if (debugDb) {
				dbg(`captured chunks=${String(captured.length)} chars=${String(captured.join('').length)}`);
				const rawPreview = captured.join('').slice(0, 1200);
				if (rawPreview) dbg(`captured preview=${JSON.stringify(rawPreview)}`);
			}
			if (exitCode === 0) {
				if (result && typeof result === 'object' && !isSyntheticExitEnvelope(result)) {
					dbg('exit intercepted but real envelope returned; reporting envelope');
					reportDrizzleSdkResult(action, result);
					return;
				}
				if (recovered && !isSyntheticExitEnvelope(recovered)) {
					dbg('exit intercepted; recovered real envelope from captured output');
					reportDrizzleSdkResult(action, recovered);
					return;
				}
				dbg('exit intercepted with synthetic/no envelope; reporting generic completion');
				log.success(`drizzle-kit ${action} completed.`);
				return;
			}
			if (result && typeof result === 'object' && !isSyntheticExitEnvelope(result)) {
				// drizzle-kit may have converted our intercepted exit into an envelope; prefer real envelope details.
				dbg('non-zero exit intercepted but real envelope returned; reporting envelope');
				reportDrizzleSdkResult(action, result);
				return;
			}
			if (recovered && !isSyntheticExitEnvelope(recovered)) {
				dbg('non-zero exit intercepted; recovered real envelope from captured output');
				reportDrizzleSdkResult(action, recovered);
				return;
			}
			const tail = drizzleOutputTail();
			const rawLen = captured.join('').length;
			if (tail) {
				log.error(`[omni:db] drizzle-kit output before exit:\n${tail}`);
				const compact = tail.replace(/\s+/g, ' ').slice(0, 500);
				throw new Error(`drizzle-kit ${action} exited with code ${exitCode}: ${compact}`);
			}
			if (debugDb && exitStack) dbg(`process.exit call stack:\n${exitStack}`);
			if (rawLen > 0) {
				const rawPreview = captured
					.join('')
					.replace(ANSI_ESCAPE, '')
					.replace(/\s+/g, ' ')
					.trim()
					.slice(-500);
				throw new Error(
					`drizzle-kit ${action} exited with code ${exitCode} (captured ${rawLen} chars, no parseable message). Output: ${rawPreview}`
				);
			}
			throw new Error(
				`drizzle-kit ${action} exited with code ${exitCode}. No readable output was captured; run in an interactive terminal to see drizzle-kit prompts, or set OMNI_DEBUG_DB=1.`
			);
		}
		reportDrizzleSdkResult(action, result);
	} catch (error) {
		dbg(
			`caught error (exitCode=${String(exitCode)}, synthetic=${String(isSyntheticExitError(error))})`
		);
		if (debugDb) {
			const err = error as { name?: unknown; message?: unknown; stack?: unknown } | undefined;
			dbg(`caught error name=${String(err?.name ?? 'unknown')}`);
			dbg(`caught error message=${String(err?.message ?? String(error))}`);
			if (typeof err?.stack === 'string')
				dbg(`caught error stack=${err.stack.split('\n').slice(0, 8).join('\n')}`);
		}
		if (exitCode !== undefined) {
			if (exitCode === 0) {
				log.success(`drizzle-kit ${action} completed.`);
				return;
			}
			if (isSyntheticExitError(error)) {
				const tail = drizzleOutputTail();
				throw new Error(
					`drizzle-kit ${action} exited with code ${String(exitCode)}` +
						(tail ? `: ${tail.replace(/\s+/g, ' ').slice(0, 500)}` : '.')
				);
			}
			throw error;
		}
		throw error;
	} finally {
		process.exit = realExit;
		(process.stdout.write as unknown) = origStdoutWrite as unknown as typeof process.stdout.write;
		(process.stderr.write as unknown) = origStderrWrite as unknown as typeof process.stderr.write;
		if (dbUrl) {
			if (previousUrl === undefined) delete process.env.DATABASE_URL;
			else process.env.DATABASE_URL = previousUrl;
		}
		dbg('cleanup complete');
	}
}

async function runDrizzleStudio(cwd: string, config?: string, dbUrl?: string) {
	// Drizzle Kit studio is a long-running CLI server and is not exposed via the SDK.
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

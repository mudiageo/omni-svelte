import type { Plugin, ResolvedConfig } from 'vite';
import type { OmniConfig } from '../config/types.js';
import { resolve } from 'path';
import { existsSync, mkdirSync } from 'fs';
import { dirname } from 'path';
import { loadEnv } from 'vite';
import { execa } from 'execa';
import {
	detectDialectMismatches,
	maskDatabaseUrl,
	resolveDatabaseConfig
} from '../database/dialect.js';

export interface AutoMigrateGuardOptions {
	migrationsConfig?: { autoMigrate?: boolean };
	command: 'build' | 'serve';
	isCI?: boolean;
	isSvelteKitSync?: boolean;
}

/**
 * Auto-migrate is a development convenience only. Never push schemas during
 * `vp build`, `svelte-kit sync` (triggered by install `prepare` hooks), or CI
 * unless the user explicitly opts in with `auth.migrations.autoMigrate: true`.
 */
export function shouldRunAutoMigrate(options: AutoMigrateGuardOptions): boolean {
	if (options.migrationsConfig?.autoMigrate === false) return false;
	if (options.migrationsConfig?.autoMigrate === true) return true;
	return options.command === 'serve' && !options.isCI && !options.isSvelteKitSync;
}

function isSvelteKitSyncProcess(): boolean {
	const args = process.argv.slice(1);
	return args.some((arg) => arg.includes('svelte-kit')) && args.includes('sync');
}

export function formatMigrationError(error: unknown): string {
	const err = error as {
		message?: string;
		stderr?: string;
		cause?: { message?: string; code?: string };
	};
	const parts = [
		err?.message,
		err?.cause?.message,
		err?.cause?.code && `code: ${err.cause.code}`,
		err?.stderr && !err?.message?.includes(err.stderr) ? err.stderr.trim() : undefined
	].filter(Boolean) as string[];
	return parts.join(' | ') || 'Unknown migration error';
}

/**
 * Vite plugin for automatic database migrations
 * Runs after schema generation to sync database with generated schemas
 */
export function omniMigrationsPlugin(omniConfig: OmniConfig, root: string): Plugin {
	let hasRun = false;
	let resolvedConfig: ResolvedConfig;

	return {
		name: 'omni:migrations',
		enforce: 'post', // Run after other plugins including SvelteKit

		// Capture resolved config with loaded env vars
		configResolved(config) {
			resolvedConfig = config;

			// Load environment variables from .env files
			const mode = config.mode || 'development';
			const envDir = config.envDir || root;
			const loadedEnv = loadEnv(mode, envDir, '');

			// Merge loaded env into process.env
			Object.assign(process.env, loadedEnv);
		},

		async buildStart() {
			// Only run once
			if (hasRun) return;

			const migrationsConfig = omniConfig?.auth?.migrations;
			const verbose = omniConfig?.schema?.dev?.logLevel !== 'silent';

			const guard = {
				migrationsConfig,
				command: resolvedConfig?.command ?? 'serve',
				isCI: Boolean(process.env.CI),
				isSvelteKitSync: isSvelteKitSyncProcess()
			};

			if (!shouldRunAutoMigrate(guard)) {
				if (verbose) {
					if (migrationsConfig?.autoMigrate === false) {
						console.log('⏭️  Auto-migration disabled, skipping...');
					} else if (guard.isSvelteKitSync) {
						console.log('⏭️  Skipping auto-migration during svelte-kit sync');
					} else if (guard.isCI) {
						console.log('⏭️  Skipping auto-migration in CI; run `omni db migrate` explicitly');
					} else {
						console.log(
							'⏭️  Skipping auto-migration outside dev server; run `omni db push` explicitly'
						);
					}
				}
				return;
			}

			try {
				await runMigrations(root, migrationsConfig?.strategy || 'push', verbose, omniConfig);
				hasRun = true;
			} catch (error) {
				const errorMsg = formatMigrationError(error);

				if (verbose) {
					console.warn('⚠️  Migration failed:', errorMsg);

					// Provide helpful error messages
					if (
						errorMsg.includes('password authentication failed') ||
						errorMsg.includes('ECONNREFUSED') ||
						errorMsg.includes('ECONNRESET')
					) {
						console.warn('   💡 Database connection error. Check your DATABASE_URL');
						console.warn('   💡 Migrations will run automatically when database is available');
					} else {
						console.warn('   💡 You can run migrations manually with: omni db push');
					}
				}
			}
		}
	};
}

/**
 * Run database migrations through `drizzle-kit` using the project's
 * `drizzle.config.ts`, so the full schema (user tables + auth tables) is
 * always included and no long-lived database client can leak on failure.
 */
async function runMigrations(
	root: string,
	strategy: 'push' | 'migrate',
	verbose: boolean,
	omniConfig?: OmniConfig
): Promise<void> {
	const explicitDialect =
		omniConfig?.database?.dialect ??
		omniConfig?.schema?.generation?.drizzle?.dialect ??
		omniConfig?.database?.connection?.dialect;
	const resolved = resolveDatabaseConfig({ explicitDialect });

	// For pg/mysql we need a URL to connect
	if (resolved.dialect !== 'sqlite' && !resolved.url) {
		if (verbose) {
			console.log(`⏭️  No DATABASE_URL configured for ${resolved.dialect}, skipping migrations`);
		}
		return;
	}

	// Pause auto-migrate if there is a dialect mismatch between config/env and schemas on disk
	const schemaPath = omniConfig?.schema?.output?.drizzle?.path;
	const mismatches = detectDialectMismatches({
		root,
		resolved,
		explicitDialect,
		schemaPath
	});
	if (mismatches.length > 0) {
		for (const m of mismatches) {
			console.warn(`⚠️  [omni-svelte] ${m.message}`);
		}
		return;
	}

	const configPath = resolve(root, 'drizzle.config.ts');
	if (!existsSync(configPath)) {
		if (verbose) {
			console.log('⏭️  No drizzle.config.ts found, skipping migrations');
		}
		return;
	}

	if (verbose) {
		console.log('🗄️  Running database migrations...');
		console.log(
			`   📍 Database: ${resolved.dialect} (${resolved.source}) → ${maskDatabaseUrl(resolved.url)}`
		);
	}

	if (resolved.dialect === 'sqlite' && resolved.url.startsWith('file:')) {
		const filePath = resolved.url.slice('file:'.length).split('?')[0];
		if (filePath && filePath !== ':memory:') {
			mkdirSync(dirname(resolve(root, filePath)), { recursive: true });
		}
	}

	const args =
		strategy === 'migrate' ? ['drizzle-kit', 'migrate'] : ['drizzle-kit', 'push', '--force'];

	await execa('npx', args, {
		cwd: root,
		env: { ...process.env, DATABASE_URL: resolved.url },
		stdio: verbose ? 'inherit' : 'pipe'
	});

	if (verbose) {
		console.log(
			strategy === 'migrate'
				? '   ✅ Migrations applied successfully'
				: `   ✅ ${resolved.dialect} schema synchronized successfully`
		);
	}
}

export { runMigrations };

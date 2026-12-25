import type { Plugin, ResolvedConfig } from 'vite';
import type { OmniConfig } from '../config/types.js';
import { resolve } from 'path';
import { existsSync, mkdirSync } from 'fs';
import { dirname } from 'path';
import { pathToFileURL } from 'url';
import { loadEnv } from 'vite';
import { execa } from 'execa';
import {
	detectDialectMismatches,
	maskDatabaseUrl,
	resolveDatabaseConfig
} from '../database/dialect.js';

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

			// Skip if auto-migrate is disabled
			if (migrationsConfig?.autoMigrate === false) {
				if (verbose) {
					console.log('⏭️  Auto-migration disabled, skipping...');
				}
				return;
			}

			try {
				await runMigrations(root, migrationsConfig?.strategy || 'push', verbose, omniConfig);
				hasRun = true;
			} catch (error) {
				const errorMsg = error instanceof Error ? error.message : String(error);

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
						console.warn('   💡 You can run migrations manually with: npx drizzle-kit push');
					}
				}
			}
		}
	};
}

/**
 * Run database migrations using drizzle-kit (dialect-aware).
 * - pg: uses drizzle-kit/api-postgres pushSchema
 * - sqlite / mysql: invokes `drizzle-kit push --force` using the project's drizzle.config.ts
 *   (because drizzle-kit 1.0.0-rc.6 only ships programmatic pushSchema for postgres).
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

	// Check if auth schema exists
	const authSchemaPath = resolve(root, '.omni/auth-schema.ts');
	if (!existsSync(authSchemaPath)) {
		if (verbose) {
			console.log('⏭️  No auth schema found, skipping migrations');
		}
		return;
	}

	if (verbose) {
		console.log('🗄️  Running database migrations...');
		console.log(
			`   📍 Database: ${resolved.dialect} (${resolved.source}) → ${maskDatabaseUrl(resolved.url)}`
		);
	}

	if (resolved.dialect === 'sqlite') {
		if (resolved.url.startsWith('file:')) {
			const filePath = resolved.url.slice('file:'.length).split('?')[0];
			if (filePath && filePath !== ':memory:') {
				mkdirSync(dirname(resolve(root, filePath)), { recursive: true });
			}
		}
		await execa('npx', ['drizzle-kit', 'push', '--force'], {
			cwd: root,
			env: { ...process.env, DATABASE_URL: resolved.url },
			stdio: verbose ? 'inherit' : 'pipe'
		});
		if (verbose) {
			console.log('   ✅ SQLite schema synchronized successfully');
		}
		return;
	}

	if (resolved.dialect === 'mysql') {
		await execa('npx', ['drizzle-kit', 'push', '--force'], {
			cwd: root,
			env: { ...process.env, DATABASE_URL: resolved.url },
			stdio: verbose ? 'inherit' : 'pipe'
		});
		if (verbose) {
			console.log('   ✅ MySQL schema synchronized successfully');
		}
		return;
	}

	// PostgreSQL programmatic push via drizzle-kit/api-postgres
	const drizzleKit = await import('drizzle-kit/api-postgres');
	const { drizzle } = await import('drizzle-orm/postgres-js');
	const postgres = (await import('postgres')).default;

	const authSchemaModule = await import(pathToFileURL(authSchemaPath).href);
	const schemaImports: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(authSchemaModule)) {
		if (key !== 'default') {
			schemaImports[key] = value;
		}
	}

	if (verbose) {
		console.log('   📊 Schema tables:', Object.keys(schemaImports).join(', '));
	}

	const client = postgres(resolved.url);
	try {
		await client`SELECT 1`;
	} catch (connError: any) {
		await client.end();
		throw new Error(`Database connection failed: ${connError.message}`);
	}

	const db = drizzle(client, { schema: schemaImports }) as any;

	if (verbose) {
		console.log('   🚀 Pushing schema to database...');
	}

	const result = await drizzleKit.pushSchema(schemaImports, db);
	await client.end();

	if (result.hints?.length && verbose) {
		for (const h of result.hints) {
			console.warn('   ⚠️ ', h.hint);
		}
	}

	await result.apply();

	if (verbose && result.sqlStatements?.length > 0) {
		console.log('   ✅ Schema synchronized successfully');
		console.log(`   📝 Executed ${result.sqlStatements.length} statement(s)`);
	} else if (verbose) {
		console.log('   ✅ Schema already up to date');
	}
}

export { runMigrations };

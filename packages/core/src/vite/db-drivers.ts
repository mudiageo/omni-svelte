import { createRequire } from 'node:module';
import { loadEnvFile } from 'node:process';
import { join } from 'node:path';
import type { Plugin } from 'vite';
import type { OmniConfig } from '../types.js';
import type { DatabaseDialect } from '../database/dialect.js';
import { resolveDatabaseConfig } from '../database/dialect.js';

/** All drivers used by each dialect (inactive dialects are externalised in SSR). */
export const DIALECT_DRIVER_SPECIFIERS: Record<DatabaseDialect, readonly string[]> = {
	sqlite: ['@libsql/client', 'drizzle-orm/libsql'],
	mysql: ['mysql2', 'mysql2/promise', 'drizzle-orm/mysql2'],
	pg: ['drizzle-orm/postgres-js', 'postgres']
};

/** Drivers owned by omni-svelte (resolvable from Omni's own dependency tree). */
export const OMNI_OWNED_DRIVERS: Record<DatabaseDialect, readonly string[]> = {
	sqlite: ['@libsql/client', 'drizzle-orm/libsql'],
	mysql: ['drizzle-orm/mysql2'],
	pg: ['drizzle-orm/postgres-js', 'postgres']
};

export const ALL_DB_DRIVER_SPECIFIERS: readonly string[] =
	Object.values(DIALECT_DRIVER_SPECIFIERS).flat();

function resolveDialect(omniConfig: OmniConfig, root: string): DatabaseDialect {
	// Load .env without overriding already-set process.env values (e.g. Vercel builds)
	try {
		loadEnvFile(join(root, '.env'));
	} catch (err: any) {
		if (err?.code !== 'ENOENT') throw err;
	}
	return resolveDatabaseConfig({
		explicitDialect:
			omniConfig.database?.dialect ??
			omniConfig.schema?.generation?.drizzle?.dialect ??
			omniConfig.database?.connection?.dialect
	}).dialect;
}

/**
 * Externalise inactive dialect drivers in SSR so bundlers don't pull unused
 * dialects into the server build. The active dialect's Omni-owned drivers are
 * bundled from Omni's own dependency tree instead, which is required for
 * serverless deployments (e.g. Vercel, where `process.cwd()` is not the app
 * root and pnpm-strict hides Omni's dependencies from the app's bundle).
 */
export function getDbDriverExternal(omniConfig: OmniConfig, root = process.cwd()): string[] {
	const bundled = new Set(OMNI_OWNED_DRIVERS[resolveDialect(omniConfig, root)]);
	return ALL_DB_DRIVER_SPECIFIERS.filter((id) => !bundled.has(id));
}

export function plugin_omni_db_drivers(omniConfig: OmniConfig): Plugin {
	return {
		name: 'vite-plugin-omni-db-drivers',
		config(userConfig) {
			const root = userConfig.root || process.cwd();
			const dialect = resolveDialect(omniConfig, root);

			// Resolve from Omni's own package tree (pnpm-strict safe, no process.cwd() at runtime).
			const requireFromOmni = createRequire(import.meta.url);
			const alias = OMNI_OWNED_DRIVERS[dialect].map((id) => ({
				find: id,
				replacement: requireFromOmni.resolve(id)
			}));

			return {
				define: {
					__OMNI_DB_DIALECT__: JSON.stringify(dialect)
				},
				resolve: {
					alias
				},
				ssr: {
					external: getDbDriverExternal(omniConfig, root)
				}
			};
		}
	};
}

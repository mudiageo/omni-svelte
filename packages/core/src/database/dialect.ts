import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { AUTH_SCHEMA_FILE, LOCAL_SQLITE_FILE } from '../paths.js';

export type DatabaseDialect = 'pg' | 'mysql' | 'sqlite';
export type DrizzleConfigDialect = 'postgresql' | 'mysql' | 'sqlite';
export type DialectSource = 'config' | 'env' | 'fallback';

export const DEFAULT_SQLITE_PATH = LOCAL_SQLITE_FILE;
export const DEFAULT_SQLITE_URL = `file:${DEFAULT_SQLITE_PATH}`;

export interface ResolvedDatabaseConfig {
	dialect: DatabaseDialect;
	drizzleDialect: DrizzleConfigDialect;
	url: string;
	authToken?: string;
	source: DialectSource;
	isRemote: boolean;
}

export interface ResolveDatabaseOptions {
	/** Explicit dialect from omni config (e.g. schema.generation.drizzle.dialect) */
	explicitDialect?: string;
	/** Explicit connection URL (takes precedence over process.env.DATABASE_URL) */
	url?: string;
	/** Auth token for remote libsql/Turso URLs */
	authToken?: string;
	/** Environment map (defaults to process.env) */
	env?: NodeJS.ProcessEnv;
}

export function normalizeDialect(input?: string | null): DatabaseDialect | undefined {
	if (!input) return undefined;
	const value = input.trim().toLowerCase();
	if (value === 'pg' || value === 'postgres' || value === 'postgresql') return 'pg';
	if (value === 'mysql' || value === 'mysql2') return 'mysql';
	if (value === 'sqlite' || value === 'sqlite3' || value === 'libsql' || value === 'turso') {
		return 'sqlite';
	}
	return undefined;
}

export function toDrizzleConfigDialect(dialect: DatabaseDialect): DrizzleConfigDialect {
	if (dialect === 'pg') return 'postgresql';
	return dialect;
}

export function inferDialectFromUrl(url?: string | null): DatabaseDialect | undefined {
	if (!url) return undefined;
	const trimmed = url.trim().toLowerCase();
	if (trimmed.startsWith('postgres://') || trimmed.startsWith('postgresql://')) return 'pg';
	if (trimmed.startsWith('mysql://') || trimmed.startsWith('mysql2://')) return 'mysql';
	if (
		trimmed.startsWith('file:') ||
		trimmed.startsWith('sqlite:') ||
		trimmed.startsWith('libsql://') ||
		trimmed === ':memory:' ||
		/\.(sqlite|sqlite3|db)(\?.*)?$/.test(trimmed)
	) {
		return 'sqlite';
	}
	return undefined;
}

export function isRemoteUrl(url: string): boolean {
	const trimmed = url.trim().toLowerCase();
	if (trimmed.startsWith('file:') || trimmed === ':memory:') return false;
	if (trimmed.startsWith('sqlite:') && !trimmed.includes('://')) return false;
	return trimmed.includes('://');
}

export function maskDatabaseUrl(url: string): string {
	return url.replace(/:[^:@/]+@/, ':****@');
}

/**
 * Single source of truth for resolving database dialect and connection URL.
 * Precedence: explicit config > DATABASE_URL inference > SQLite local file fallback.
 */
export function resolveDatabaseConfig(
	options: ResolveDatabaseOptions = {}
): ResolvedDatabaseConfig {
	const env = options.env ?? process.env;
	const rawUrl = options.url ?? env.DATABASE_URL;
	const explicitDialect = normalizeDialect(options.explicitDialect);
	const inferredDialect = inferDialectFromUrl(rawUrl);
	const authToken = options.authToken ?? env.DATABASE_AUTH_TOKEN;

	if (explicitDialect) {
		const url = rawUrl || (explicitDialect === 'sqlite' ? DEFAULT_SQLITE_URL : '');
		return {
			dialect: explicitDialect,
			drizzleDialect: toDrizzleConfigDialect(explicitDialect),
			url,
			authToken,
			source: 'config',
			isRemote: url ? isRemoteUrl(url) : false
		};
	}

	if (inferredDialect && rawUrl) {
		return {
			dialect: inferredDialect,
			drizzleDialect: toDrizzleConfigDialect(inferredDialect),
			url: rawUrl,
			authToken,
			source: 'env',
			isRemote: isRemoteUrl(rawUrl)
		};
	}

	// Zero-config fallback: local SQLite file via libsql
	const url = rawUrl || DEFAULT_SQLITE_URL;
	return {
		dialect: 'sqlite',
		drizzleDialect: 'sqlite',
		url,
		authToken,
		source: 'fallback',
		isRemote: isRemoteUrl(url)
	};
}

export function getDatabaseAmbientType(dialect: DatabaseDialect): {
	importFrom: string;
	typeName: string;
} {
	switch (dialect) {
		case 'mysql':
			return { importFrom: 'drizzle-orm/mysql2', typeName: 'MySql2Database' };
		case 'sqlite':
			return { importFrom: 'drizzle-orm/libsql', typeName: 'LibSQLDatabase' };
		case 'pg':
		default:
			return { importFrom: 'drizzle-orm/postgres-js', typeName: 'PostgresJsDatabase' };
	}
}

export function getDriverPackageForDialect(dialect: DatabaseDialect): string {
	switch (dialect) {
		case 'mysql':
			return 'mysql2';
		case 'sqlite':
			return '@libsql/client';
		case 'pg':
		default:
			return 'postgres';
	}
}

/**
 * Inspect a generated Drizzle schema file to infer its dialect.
 */
export function detectDialectFromSchemaContent(content: string): DatabaseDialect | undefined {
	if (/\bpgTable\b|drizzle-orm\/pg-core|omni-svelte\/drizzle\/pg/.test(content)) return 'pg';
	if (/\bmysqlTable\b|drizzle-orm\/mysql-core|omni-svelte\/drizzle\/mysql/.test(content)) {
		return 'mysql';
	}
	if (/\bsqliteTable\b|drizzle-orm\/sqlite-core|omni-svelte\/drizzle\/sqlite/.test(content)) {
		return 'sqlite';
	}
	return undefined;
}

export interface DialectMismatch {
	kind: 'config-vs-url' | 'resolved-vs-schema' | 'resolved-vs-auth-schema';
	expected: DatabaseDialect;
	actual: DatabaseDialect;
	location: string;
	message: string;
}

/**
 * Collect dialect mismatches between explicit config, DATABASE_URL,
 * existing generated schema files, and .omni/auth-schema.ts.
 */
export function detectDialectMismatches(params: {
	root: string;
	resolved: ResolvedDatabaseConfig;
	explicitDialect?: string;
	url?: string;
	schemaPath?: string;
}): DialectMismatch[] {
	const mismatches: DialectMismatch[] = [];
	const explicit = normalizeDialect(params.explicitDialect);
	const fromUrl = inferDialectFromUrl(params.url ?? process.env.DATABASE_URL);

	if (explicit && fromUrl && explicit !== fromUrl) {
		mismatches.push({
			kind: 'config-vs-url',
			expected: explicit,
			actual: fromUrl,
			location: 'DATABASE_URL',
			message:
				`Dialect mismatch: config specifies "${explicit}", but DATABASE_URL points to "${fromUrl}". ` +
				`Update DATABASE_URL or schema.generation.drizzle.dialect.`
		});
	}

	// Inspect user schema output if present
	if (params.schemaPath) {
		const fullPath = join(params.root, params.schemaPath);
		const fileDialect = detectDialectAtPath(fullPath);
		if (fileDialect && fileDialect !== params.resolved.dialect) {
			mismatches.push({
				kind: 'resolved-vs-schema',
				expected: params.resolved.dialect,
				actual: fileDialect,
				location: params.schemaPath,
				message:
					`Dialect mismatch: resolved database is "${params.resolved.dialect}" (${params.resolved.source}), ` +
					`but ${params.schemaPath} uses "${fileDialect}" schema definitions. ` +
					`Auto-migrate is paused to prevent overwriting or pushing the wrong dialect.`
			});
		}
	}

	// Inspect .omni/auth-schema.ts if present
	const authSchemaRel = AUTH_SCHEMA_FILE;
	const authSchemaFull = join(params.root, authSchemaRel);
	const authDialect = detectDialectAtPath(authSchemaFull);
	if (authDialect && authDialect !== params.resolved.dialect) {
		mismatches.push({
			kind: 'resolved-vs-auth-schema',
			expected: params.resolved.dialect,
			actual: authDialect,
			location: authSchemaRel,
			message:
				`Dialect mismatch: resolved database is "${params.resolved.dialect}" (${params.resolved.source}), ` +
				`but ${authSchemaRel} uses "${authDialect}".`
		});
	}

	return mismatches;
}

function detectDialectAtPath(targetPath: string): DatabaseDialect | undefined {
	if (!existsSync(targetPath)) return undefined;
	const stat = statSync(targetPath);
	if (stat.isFile()) {
		return detectDialectFromSchemaContent(readFileSync(targetPath, 'utf-8'));
	}
	if (stat.isDirectory()) {
		for (const entry of readdirSync(targetPath)) {
			if (!entry.endsWith('.ts') && !entry.endsWith('.js')) continue;
			const full = join(targetPath, entry);
			if (statSync(full).isFile()) {
				const found = detectDialectFromSchemaContent(readFileSync(full, 'utf-8'));
				if (found) return found;
			}
		}
	}
	return undefined;
}

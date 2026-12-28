import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { loadEnvFile } from 'node:process';
import {
	getDriverPackageForDialect,
	resolveDatabaseConfig,
	type DatabaseDialect,
	type ResolvedDatabaseConfig
} from './dialect.js';

try {
	loadEnvFile();
} catch (e: any) {
	if (e?.code !== 'ENOENT') {
		throw e;
	}
}

export type AnyOmniDatabase = any;

export let database: AnyOmniDatabase = null;
export let activeDatabaseConfig: ResolvedDatabaseConfig | null = null;

export interface DatabasePoolConfig {
	max?: number;
	idle_timeout?: number;
	connect_timeout?: number;
}

export interface DatabaseReplicaConfig {
	url: string;
	authToken?: string;
}

export interface DatabaseConnectionConfig {
	url?: string; // Connection string takes priority
	authToken?: string; // Optional auth token for remote libsql/Turso
	/** Optional override. Prefer `database.dialect` for single-database apps. */
	dialect?: DatabaseDialect | 'postgresql';
	host?: string;
	port?: number;
	database?: string;
	username?: string;
	password?: string;
	ssl?: boolean;
	/** Connection pool options (Postgres/MySQL drivers). */
	pool?: DatabasePoolConfig;
}

export interface DatabaseConfig {
	enabled: boolean;
	/** Unified database dialect (optional; inferred from DATABASE_URL or defaults to SQLite). */
	dialect?: DatabaseDialect | 'postgresql';
	connection: DatabaseConnectionConfig;
	/** Read replicas. Queries can use db.$replica; writes/default go to primary. */
	replicas?: Array<string | DatabaseReplicaConfig>;
	schema: any;
}

function ensureLocalSqliteDir(url: string): void {
	if (!url.startsWith('file:')) return;
	const filePath = url.slice('file:'.length).split('?')[0];
	if (!filePath || filePath === ':memory:') return;
	const absDir = dirname(resolve(process.cwd(), filePath));
	mkdirSync(absDir, { recursive: true });
}

function isMissingModuleError(err: unknown): boolean {
	const code = (err as any)?.code;
	const msg = err instanceof Error ? err.message : String(err);
	return (
		code === 'ERR_MODULE_NOT_FOUND' ||
		code === 'MODULE_NOT_FOUND' ||
		msg.includes('Cannot find package') ||
		msg.includes('Cannot find module')
	);
}

function normalizeLibsqlUrl(url: string): string {
	const trimmed = url.trim();
	if (trimmed === ':memory:' || trimmed.startsWith('file:') || trimmed.startsWith('libsql://')) {
		return trimmed;
	}
	if (trimmed.startsWith('sqlite:') && !trimmed.includes('://')) {
		return `file:${trimmed.slice('sqlite:'.length)}`;
	}
	if (/\.(sqlite|sqlite3|db)(\?.*)?$/i.test(trimmed)) {
		return `file:${trimmed}`;
	}
	return trimmed;
}

async function createDrizzleInstance(
	resolved: ResolvedDatabaseConfig,
	schema?: any,
	pgObjectOpts?: Record<string, any>,
	poolConfig?: DatabasePoolConfig
): Promise<AnyOmniDatabase> {
	const driverPkg = getDriverPackageForDialect(resolved.dialect);

	try {
		// Use non-analyzable specifiers so SSR bundlers never pull optional
		// dialect drivers (e.g. mysql2 on a Postgres-only project) into the bundle.
		if (resolved.dialect === 'sqlite') {
			const libsqlUrl = normalizeLibsqlUrl(resolved.url);
			ensureLocalSqliteDir(libsqlUrl);
			const libsqlClientPkg = '@libsql/client';
			const libsqlDrizzlePkg = 'drizzle-orm/libsql';
			const { createClient } = await import(/* @vite-ignore */ libsqlClientPkg);
			const { drizzle } = await import(/* @vite-ignore */ libsqlDrizzlePkg);
			const client = createClient({
				url: libsqlUrl,
				...(resolved.authToken ? { authToken: resolved.authToken } : {})
			});
			return drizzle(client, { schema });
		}

		if (resolved.dialect === 'mysql') {
			const mysql2Pkg = 'mysql2/promise';
			const mysqlDrizzlePkg = 'drizzle-orm/mysql2';
			const mysql2 = await import(/* @vite-ignore */ mysql2Pkg);
			const { drizzle } = await import(/* @vite-ignore */ mysqlDrizzlePkg);
			const pool = mysql2.createPool({ uri: resolved.url, ...(poolConfig ?? {}) } as any);
			return drizzle(pool, { schema, mode: 'default' });
		}

		// PostgreSQL (default explicit server DB)
		const pgDrizzlePkg = 'drizzle-orm/postgres-js';
		const { drizzle } = await import(/* @vite-ignore */ pgDrizzlePkg);
		const connection = pgObjectOpts ?? { url: resolved.url, ...(poolConfig ?? {}) };
		return drizzle({ connection, schema });
	} catch (err) {
		if (isMissingModuleError(err)) {
			throw new Error(
				`[omni-svelte] Missing database driver "${driverPkg}" for dialect "${resolved.dialect}". ` +
					`Install it with: pnpm add ${driverPkg}`
			);
		}
		throw err;
	}
}

export function normalizeReplicaConfig(
	replica: string | DatabaseReplicaConfig
): DatabaseReplicaConfig {
	return typeof replica === 'string' ? { url: replica } : replica;
}

async function applyReplicas(primary: AnyOmniDatabase, replicaDbs: AnyOmniDatabase[]) {
	const mod = (await import('drizzle-orm')) as any;
	if (typeof mod.withReplicas !== 'function') {
		throw new Error(
			'[omni-svelte] Read replicas require a drizzle-orm version that exports withReplicas(). ' +
				'Upgrade drizzle-orm or remove database.replicas.'
		);
	}
	return mod.withReplicas(primary, replicaDbs as [any, ...any[]]);
}

export async function configureDatabase(config: DatabaseConfig) {
	const url = config?.connection?.url || process.env.DATABASE_URL;
	const hasPgFields =
		!!config?.connection?.host && !!config?.connection?.database && !!config?.connection?.username;

	const resolved = resolveDatabaseConfig({
		explicitDialect: config?.dialect ?? config?.connection?.dialect,
		url: url || undefined,
		authToken: config?.connection?.authToken
	});

	let pgObjectOpts: Record<string, any> | undefined;
	if (!url && hasPgFields) {
		pgObjectOpts = {
			host: config.connection.host,
			port: config.connection.port || 5432,
			database: config.connection.database,
			username: config.connection.username,
			password: config.connection.password,
			ssl: config.connection.ssl,
			...(config?.connection?.pool ?? {})
		};
	}

	activeDatabaseConfig = resolved;
	const primary = await createDrizzleInstance(
		resolved,
		config?.schema,
		pgObjectOpts,
		config?.connection?.pool
	);

	const replicas = (config?.replicas ?? []).map(normalizeReplicaConfig).filter((r) => r.url);
	if (replicas.length > 0) {
		const replicaDbs = await Promise.all(
			replicas.map((replica) => {
				const replicaResolved = resolveDatabaseConfig({
					explicitDialect: config?.dialect ?? config?.connection?.dialect ?? resolved.dialect,
					url: replica.url,
					authToken: replica.authToken ?? config?.connection?.authToken
				});
				return createDrizzleInstance(
					replicaResolved,
					config?.schema,
					undefined,
					config?.connection?.pool
				);
			})
		);
		database = await applyReplicas(primary, replicaDbs);
	} else {
		database = primary;
	}

	return database;
}

export function setDatabase(db: any) {
	database = db;
}

export function getDatabase(): AnyOmniDatabase {
	if (!database) {
		throw new Error('Database not initialized. Call configureDatabase() first.');
	}
	return database;
}

export {
	resolveDatabaseConfig,
	inferDialectFromUrl,
	normalizeDialect,
	toDrizzleConfigDialect,
	getDatabaseAmbientType,
	getDriverPackageForDialect,
	detectDialectFromSchemaContent,
	detectDialectMismatches,
	maskDatabaseUrl,
	DEFAULT_SQLITE_PATH,
	DEFAULT_SQLITE_URL
} from './dialect.js';
export type {
	DatabaseDialect,
	DrizzleConfigDialect,
	DialectSource,
	ResolvedDatabaseConfig,
	ResolveDatabaseOptions,
	DialectMismatch
} from './dialect.js';

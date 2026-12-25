import { describe, expect, it } from 'vite-plus/test';
import {
	DEFAULT_SQLITE_URL,
	detectDialectFromSchemaContent,
	getDatabaseAmbientType,
	inferDialectFromUrl,
	maskDatabaseUrl,
	normalizeDialect,
	resolveDatabaseConfig,
	toDrizzleConfigDialect
} from './dialect.js';
import { buildDrizzleConfigContent } from '../vite/drizzle-config.js';

describe('database dialect resolution', () => {
	it('normalizes dialect aliases', () => {
		expect(normalizeDialect('pg')).toBe('pg');
		expect(normalizeDialect('postgresql')).toBe('pg');
		expect(normalizeDialect('postgres')).toBe('pg');
		expect(normalizeDialect('mysql')).toBe('mysql');
		expect(normalizeDialect('mysql2')).toBe('mysql');
		expect(normalizeDialect('sqlite')).toBe('sqlite');
		expect(normalizeDialect('libsql')).toBe('sqlite');
		expect(normalizeDialect('turso')).toBe('sqlite');
		expect(normalizeDialect('unknown')).toBeUndefined();
	});

	it('infers dialect from DATABASE_URL', () => {
		expect(inferDialectFromUrl('postgres://user:pass@localhost:5432/app')).toBe('pg');
		expect(inferDialectFromUrl('postgresql://localhost/app')).toBe('pg');
		expect(inferDialectFromUrl('mysql://user:pass@localhost:3306/app')).toBe('mysql');
		expect(inferDialectFromUrl('file:./dev.db')).toBe('sqlite');
		expect(inferDialectFromUrl('libsql://my-db.turso.io')).toBe('sqlite');
		expect(inferDialectFromUrl('sqlite:./app.sqlite')).toBe('sqlite');
		expect(inferDialectFromUrl('./local.db')).toBe('sqlite');
		expect(inferDialectFromUrl('./local.sqlite')).toBe('sqlite');
		expect(inferDialectFromUrl(':memory:')).toBe('sqlite');
		expect(inferDialectFromUrl(undefined)).toBeUndefined();
	});

	it('applies precedence: explicit config > DATABASE_URL > SQLite fallback', () => {
		const fallback = resolveDatabaseConfig({ env: {} });
		expect(fallback.dialect).toBe('sqlite');
		expect(fallback.drizzleDialect).toBe('sqlite');
		expect(fallback.source).toBe('fallback');
		expect(fallback.url).toBe(DEFAULT_SQLITE_URL);
		expect(fallback.isRemote).toBe(false);

		const fromEnv = resolveDatabaseConfig({
			env: { DATABASE_URL: 'postgresql://u:p@localhost/db' }
		});
		expect(fromEnv.dialect).toBe('pg');
		expect(fromEnv.drizzleDialect).toBe('postgresql');
		expect(fromEnv.source).toBe('env');
		expect(fromEnv.isRemote).toBe(true);

		const fromConfig = resolveDatabaseConfig({
			explicitDialect: 'mysql',
			env: { DATABASE_URL: 'postgresql://u:p@localhost/db' }
		});
		expect(fromConfig.dialect).toBe('mysql');
		expect(fromConfig.source).toBe('config');
	});

	it('maps ambient $db types per dialect', () => {
		expect(getDatabaseAmbientType('pg')).toEqual({
			importFrom: 'drizzle-orm/postgres-js',
			typeName: 'PostgresJsDatabase'
		});
		expect(getDatabaseAmbientType('sqlite')).toEqual({
			importFrom: 'drizzle-orm/libsql',
			typeName: 'LibSQLDatabase'
		});
		expect(getDatabaseAmbientType('mysql')).toEqual({
			importFrom: 'drizzle-orm/mysql2',
			typeName: 'MySql2Database'
		});
	});

	it('converts pg to postgresql for drizzle.config.ts', () => {
		expect(toDrizzleConfigDialect('pg')).toBe('postgresql');
		expect(toDrizzleConfigDialect('mysql')).toBe('mysql');
		expect(toDrizzleConfigDialect('sqlite')).toBe('sqlite');
	});

	it('masks passwords in DATABASE_URL', () => {
		expect(maskDatabaseUrl('postgres://user:secret@localhost:5432/db')).toBe(
			'postgres://user:****@localhost:5432/db'
		);
	});

	it('detects dialect from generated schema content', () => {
		expect(detectDialectFromSchemaContent(`import { pgTable } from 'drizzle-orm/pg-core';`)).toBe(
			'pg'
		);
		expect(
			detectDialectFromSchemaContent(`import { mysqlTable } from 'omni-svelte/drizzle/mysql';`)
		).toBe('mysql');
		expect(
			detectDialectFromSchemaContent(`import { sqliteTable } from 'drizzle-orm/sqlite-core';`)
		).toBe('sqlite');
	});
});

describe('buildDrizzleConfigContent', () => {
	it('omits mandatory DATABASE_URL throw for sqlite', () => {
		const content = buildDrizzleConfigContent(
			'./src/lib/db/server/schema.ts',
			'./drizzle',
			'sqlite'
		);
		expect(content).not.toContain("throw new Error('DATABASE_URL is not set')");
		expect(content).toContain(`dialect: 'sqlite'`);
		expect(content).toContain(`process.env.DATABASE_URL ?? '${DEFAULT_SQLITE_URL}'`);
	});

	it('keeps DATABASE_URL guard for postgresql', () => {
		const content = buildDrizzleConfigContent(
			'./src/lib/db/server/schema.ts',
			'./drizzle',
			'postgresql'
		);
		expect(content).toContain("throw new Error('DATABASE_URL is not set')");
		expect(content).toContain(`dialect: 'postgresql'`);
	});
});

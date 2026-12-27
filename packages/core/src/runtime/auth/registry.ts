import { is, getTableName, getColumns } from 'drizzle-orm';
import { PgTable, getTableConfig as pgConfig } from 'drizzle-orm/pg-core';
import { MySqlTable, getTableConfig as mysqlConfig } from 'drizzle-orm/mysql-core';
import { SQLiteTable, getTableConfig as sqliteConfig } from 'drizzle-orm/sqlite-core';

import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { unlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';
import { read, write_if_changed_atomic } from '../../utils/filesystem.js';
import { AuthDiagnostic } from './diagnostics.js';
import {
	getVirtualRelationRegistry,
	type VirtualRelationRegistry
} from '../../schema/virtual-relations.js';
import { deriveKey } from '../../naming.js';
import { AUTH_SCHEMA_FILE } from '../../paths.js';

export { deriveKey } from '../../naming.js';

export type PkType = 'text' | 'uuid' | 'integer' | 'serial' | 'bigint';
export type Dialect = 'pg' | 'mysql' | 'sqlite';

export interface SystemColumn {
	name: string; // DB column name
	property: string; // Drizzle property name
	type: string; // Drizzle columnType, for example 'PgText'
	notNull: boolean;
	hasDefault: boolean;
	references?: { table: string; column: string };
}

export interface SystemSchema {
	tableName: string; // actual DB table name
	key: string; // stable key used by auth.* and string refs
	exportName: string; // export name in .omni/auth-schema.ts
	columns: SystemColumn[];
	primaryKey: { column: string; property: string; type: PkType } | null; // null = composite
	compositePrimaryKey: boolean;
	source: 'core' | { plugin: string };
	readonly: true;
}

export interface AuthRegistry {
	dialect: Dialect;
	schemas: Map<string, SystemSchema>; // by key
	hash: string; // content hash of .omni/auth-schema.ts
}

/**
 * Normalises a Drizzle `columnType` string (e.g. `'PgUUID'`, `'SQLiteInteger'`)
 * to one of the five canonical PK types. Returns `null` for unrecognised types
 * so callers can raise `AUTH002` with a clear message instead of silently
 * defaulting to the wrong type.
 *
 * Order of checks matters: `uuid` before `int`, `bigserial` before `serial`.
 */
export function normalizePkType(columnType: string): PkType | null {
	const t = columnType.toLowerCase();
	if (t.includes('uuid')) return 'uuid';
	if (t.includes('bigserial') || t.includes('bigint')) return 'bigint';
	if (t.includes('serial')) return 'serial';
	if (t.includes('int')) return 'integer';
	if (t.includes('text') || t.includes('varchar') || t.includes('char')) return 'text';
	return null;
}

function isTable(value: unknown, dialect: Dialect): boolean {
	if (dialect === 'pg') return is(value as any, PgTable);
	if (dialect === 'mysql') return is(value as any, MySqlTable);
	return is(value as any, SQLiteTable);
}

function getConfig(table: any, dialect: Dialect) {
	if (dialect === 'pg') return pgConfig(table);
	if (dialect === 'mysql') return mysqlConfig(table);
	return sqliteConfig(table);
}

export interface IntrospectOptions {
	dialect: Dialect;
	usePlural: boolean;
	/** table name -> plugin name, for tables contributed by Better Auth plugins */
	pluginTables?: Record<string, string>;
}

/**
 * Walks every export of a Better Auth Drizzle module and builds a
 * `Map<key, SystemSchema>`. Non-table exports are silently ignored.
 *
 * Throws:
 * - `AUTH002` — no Drizzle tables found in the module.
 * - `AUTH004` — two tables normalise to the same key (key collision).
 */
export function introspectAuthModule(
	mod: Record<string, unknown>,
	opts: IntrospectOptions
): Map<string, SystemSchema> {
	const out = new Map<string, SystemSchema>();

	for (const [exportName, value] of Object.entries(mod)) {
		if (!isTable(value, opts.dialect)) continue;

		const cfg: any = getConfig(value, opts.dialect);
		const tableName = getTableName(value as any);
		// Derive from the Drizzle export name (canonical camelCase) so SQL casing
		// and plurality never leak into AuthRegistry keys (`auth.twoFactor`).
		const key = deriveKey(exportName, opts.usePlural);

		if (out.has(key)) {
			throw new AuthDiagnostic(
				'AUTH004',
				`Tables "${out.get(key)!.tableName}" and "${tableName}" both normalize to key "${key}".`,
				'Check the usePlural option for Better Auth, or rename one of the tables.'
			);
		}

		const props = getColumns(value as any) as Record<string, any>;
		const propByColumn = new Map<string, string>(
			Object.entries(props).map(([prop, col]) => [col.name, prop])
		);

		// foreign keys: column name -> referenced table/column
		const fkByColumn = new Map<string, { table: string; column: string }>();
		for (const fk of cfg.foreignKeys ?? []) {
			const ref = fk.reference();
			ref.columns.forEach((c: any, i: number) => {
				fkByColumn.set(c.name, {
					table: getTableName(ref.foreignTable),
					column: ref.foreignColumns[i].name
				});
			});
		}

		const columns: SystemColumn[] = cfg.columns.map((c: any) => ({
			name: c.name,
			property: propByColumn.get(c.name) ?? c.name,
			type: c.columnType,
			notNull: !!c.notNull,
			hasDefault: !!c.hasDefault,
			references: fkByColumn.get(c.name)
		}));

		const compositePrimaryKey = (cfg.primaryKeys?.length ?? 0) > 0;
		const pkCols = cfg.columns.filter((c: any) => c.primary);
		let primaryKey: SystemSchema['primaryKey'] = null;
		if (!compositePrimaryKey && pkCols.length === 1) {
			const type = normalizePkType(pkCols[0].columnType);
			if (!type) {
				throw new AuthDiagnostic(
					'AUTH002',
					`Cannot determine primary-key type for ${tableName}.${pkCols[0].name} (${pkCols[0].columnType}).`
				);
			}
			primaryKey = {
				column: pkCols[0].name,
				property: propByColumn.get(pkCols[0].name) ?? pkCols[0].name,
				type
			};
		}

		out.set(key, {
			tableName,
			key,
			exportName,
			columns,
			primaryKey,
			compositePrimaryKey,
			source: opts.pluginTables?.[tableName] ? { plugin: opts.pluginTables[tableName] } : 'core',
			readonly: true
		});
	}

	if (out.size === 0) {
		throw new AuthDiagnostic(
			'AUTH002',
			`No tables found in ${AUTH_SCHEMA_FILE}.`,
			'Run the auth generate step first and check the dialect in your omni config.'
		);
	}
	return out;
}

/**
 * Renders schema/auth-registry declaration files (`.omni/*.d.ts`) that augment
 * `omni-svelte/schema`'s `AuthTables` and `AuthRelations` interfaces.
 * Keys and relation names are sorted for deterministic output (stable snapshots, no
 * spurious rewrites).
 */
export function renderSchemaDts(
	reg: AuthRegistry,
	virtualRegistry: VirtualRelationRegistry = getVirtualRelationRegistry(),
	schemaImportPath = '../src/lib/db/server/schema'
): string {
	const tableKeys = [...reg.schemas.keys()].sort();
	const allVirtual = virtualRegistry.getAll();
	const allAuthKeys = Array.from(new Set([...tableKeys, ...allVirtual.keys()])).sort();

	const relationBlocks: string[] = [];
	for (const sysKey of allAuthKeys) {
		const relMap = allVirtual.get(sysKey);
		const rels = relMap ? [...relMap.values()].sort((a, b) => a.name.localeCompare(b.name)) : [];
		if (rels.length === 0) {
			relationBlocks.push(`    ${JSON.stringify(sysKey)}: {};`);
		} else {
			const lines = rels.map((r) => {
				return `      ${JSON.stringify(r.name)}: { kind: ${JSON.stringify(r.kind)}; target: typeof import(${JSON.stringify(schemaImportPath)}).${r.targetTable} };`;
			});
			relationBlocks.push(`    ${JSON.stringify(sysKey)}: {\n${lines.join('\n')}\n    };`);
		}
	}

	const relationLines =
		relationBlocks.length > 0
			? ['  interface AuthRelations {', ...relationBlocks, '  }']
			: ['  interface AuthRelations {}'];

	return [
		'// AUTO-GENERATED by omni-svelte. DO NOT EDIT.',
		`// registry hash: ${reg.hash}`,
		"declare module 'omni-svelte/schema' {",
		'  interface AuthTables {',
		...tableKeys.map((k) => `    ${JSON.stringify(k)}: true;`),
		'  }',
		'',
		...relationLines,
		'}',
		'export {};',
		''
	].join('\n');
}

export const renderRegistryDts = renderSchemaDts;

export interface BuildRegistryOptions extends IntrospectOptions {
	/** Project root — the directory that contains generated `.omni/` files. */
	root: string;
	/**
	 * Optional module loader override. When omitted, the registry loads
	 * the generated auth schema module via a native dynamic `import()` (using
	 * `pathToFileURL`). Pass a custom loader only in tests that need to inject
	 * mock modules without hitting the filesystem.
	 */
	loadModule?: (absPath: string) => Promise<Record<string, unknown>>;
}

/** Process-level cache — invalidated whenever the file content hash changes. */
let cached: AuthRegistry | null = null;

// used to track options too in the hash, so if they chage the registry is rebuilt
let cachedKey: string | null = null;

/**
 * Returns the most recently built `AuthRegistry`, or `null` if
 * `buildAuthRegistry` has not been called yet in this process.
 *
 * Downstream code (generators, resolvers) should call this instead of
 * holding their own reference to the registry object.
 */
export function getAuthRegistry(): AuthRegistry | null {
	return cached;
}

const OMNI_DRIZZLE_IMPORT = /from\s+["']omni-svelte\/drizzle\/(pg|mysql|sqlite)["']/g;

/**
 * Resolve `drizzle-orm` subpaths even when this module is bundled into an app's
 * SSR output, where `import.meta.url` no longer points inside `omni-svelte`.
 * Falling back to the installed `omni-svelte` package keeps the same Drizzle
 * instance (and table brand symbols) as the rest of the framework.
 */
export function resolveDrizzleSpecifier(specifier: string, anchor = import.meta.url): string {
	try {
		return createRequire(anchor).resolve(specifier);
	} catch {
		// Bundled SSR output moves import.meta.url outside the installed package.
		// Resolve from the project root's `omni-svelte` entry so the same Drizzle
		// instance (and table brand symbols) is used.
		const cwdRequire = createRequire(join(process.cwd(), 'package.json'));
		try {
			const installedEntry = cwdRequire.resolve('omni-svelte/database');
			return createRequire(installedEntry).resolve(specifier);
		} catch {
			try {
				return cwdRequire.resolve(specifier);
			} catch {
				throw new Error(
					`[omni-svelte] Cannot resolve "${specifier}" from the installed omni-svelte package.`
				);
			}
		}
	}
}

/**
 * Loads `.omni/auth-schema.ts` for introspection.
 *
 * Generated auth schemas import `omni-svelte/drizzle/<dialect>`, which resolves
 * via package self-reference to `dist/drizzle/<dialect>.js`. That build output
 * does not exist while OmniSvelte builds itself (`vp build` runs before
 * `prepack`), so a native import would fail with ERR_MODULE_NOT_FOUND.
 *
 * When those imports are present, rewrite them to temporary shims that
 * re-export `drizzle-orm` and `drizzle-orm/<dialect>-core` resolved from this
 * module. This guarantees the same Drizzle instance (and table brand symbols)
 * as `introspectAuthModule` without requiring `dist/` to exist, and preserves
 * `omni-svelte/drizzle/*` version pinning in consumer-generated schemas.
 */
export async function loadAuthSchemaModule(file: string): Promise<Record<string, unknown>> {
	const source = read(file);
	const dialects = new Set<string>();
	for (const match of source.matchAll(OMNI_DRIZZLE_IMPORT)) dialects.add(match[1]);

	if (dialects.size === 0) {
		return (await import(pathToFileURL(file).href + `?t=${Date.now()}`)) as Record<string, unknown>;
	}

	const suffix = `${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
	const tempPaths: string[] = [];
	let rewritten = source;

	for (const dialect of dialects) {
		const rootUrl = pathToFileURL(resolveDrizzleSpecifier('drizzle-orm')).href;
		const coreUrl = pathToFileURL(resolveDrizzleSpecifier(`drizzle-orm/${dialect}-core`)).href;
		const casingUrl = pathToFileURL(
			resolveDrizzleSpecifier(`drizzle-orm/${dialect}-core/casing`)
		).href;
		const shimPath = join(dirname(file), `.omni-drizzle-${dialect}-${suffix}.mjs`);
		await writeFile(
			shimPath,
			`export * from ${JSON.stringify(rootUrl)};\nexport * from ${JSON.stringify(coreUrl)};\nexport * from ${JSON.stringify(casingUrl)};\n`
		);
		tempPaths.push(shimPath);
		rewritten = rewritten.replace(
			new RegExp(`from\\s+["']omni-svelte\\/drizzle\\/${dialect}["']`, 'g'),
			`from ${JSON.stringify(pathToFileURL(shimPath).href)}`
		);
	}

	const { outputText } = ts.transpileModule(rewritten, {
		compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 }
	});
	const tempPath = join(dirname(file), `.omni-auth-schema-introspect-${suffix}.mjs`);
	await writeFile(tempPath, outputText);
	tempPaths.push(tempPath);

	try {
		return (await import(pathToFileURL(tempPath).href + `?t=${Date.now()}`)) as Record<
			string,
			unknown
		>;
	} finally {
		await Promise.all(tempPaths.map((p) => unlink(p).catch(() => {})));
	}
}

/**
 * Reads `.omni/auth-schema.ts`, introspects every exported Drizzle table,
 * writes `.omni/schema.d.ts` and `.omni/auth-registry.d.ts`, and returns the `AuthRegistry`.
 *
 * Results are cached by the SHA-256 hash of the source file — a second call
 * with an unchanged file returns the same object reference (useful for
 * verifying cache hits in tests).
 *
 * Throws `AuthDiagnostic(AUTH002)` when the file is missing.
 * Throws `AuthDiagnostic(AUTH004)` when two tables normalise to the same key.
 */
export async function buildAuthRegistry(opts: BuildRegistryOptions): Promise<AuthRegistry> {
	const file = join(opts.root, '.omni', 'auth-schema.ts');
	if (!existsSync(file)) {
		throw new AuthDiagnostic('AUTH002', `Missing ${file}.`, 'Run the auth generate step.');
	}

	let source: string;
	try {
		source = read(file);
	} catch {
		throw new AuthDiagnostic('AUTH002', `Missing ${file}.`, 'Run the auth generate step.');
	}

	const hash = createHash('sha256').update(source).digest('hex').slice(0, 16);
	const cacheKey = JSON.stringify([
		opts.root,
		opts.dialect,
		opts.usePlural,
		opts.pluginTables ?? {},
		hash
	]);
	if (cached && cachedKey === cacheKey) return cached;

	const mod = opts.loadModule ? await opts.loadModule(file) : await loadAuthSchemaModule(file);

	const registry: AuthRegistry = {
		dialect: opts.dialect,
		schemas: introspectAuthModule(mod, opts),
		hash
	};

	// write_if_changed skips the disk write when content is identical,
	// preventing unnecessary filesystem churn on repeated builds.
	const dtsContent = renderSchemaDts(registry);
	write_if_changed_atomic(join(opts.root, '.omni', 'schema.d.ts'), dtsContent);
	write_if_changed_atomic(join(opts.root, '.omni', 'auth-registry.d.ts'), dtsContent);
	cached = registry;
	cachedKey = cacheKey;
	return registry;
}

/** Clears the process-level cache and cachedKey. Call in `beforeEach` for tests that need a clean slate. */
export function resetAuthRegistryCache() {
	cached = cachedKey = null;
}

/** Sets the in-memory cached registry directly (useful for unit tests without filesystem access). */
export function setAuthRegistry(reg: AuthRegistry | null) {
	cached = reg;
}

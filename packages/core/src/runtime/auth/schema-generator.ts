import { existsSync } from 'fs';
import { resolve } from 'path';
import { pathToFileURL } from 'url';
import { mkdirp, write_if_changed, read } from '../../utils/filesystem.js';
import { runtime_directory } from '../../utils/index.js';
import { drizzleAdapter } from '@better-auth/drizzle-adapter/relations-v2';
import crypto from 'crypto';
import { loadAuthSchemaModule } from './registry.js';
import { AUTH_SCHEMA_FILE, AUTH_SCHEMA_META_FILE } from '../../paths.js';

/**
 * Producer version recorded in `.omni/auth-schema.meta.json` and hashed into
 * `configHash`. Bump whenever the emitted schema format changes (for example,
 * switching emitters or relation format) so stale cached schemas regenerate.
 */
export const SCHEMA_GENERATOR_VERSION = '2.1-snake-case-default';

export interface AuthAdapterConfig {
	provider?: 'pg' | 'mysql' | 'sqlite';
	camelCase?: boolean;
	usePlural?: boolean;
}

export interface SchemaMetadata {
	configHash: string;
	generatedAt: number;
	version: string;
	/** Effective auth DB naming recorded when the schema was generated. */
	naming?: { camelCase: boolean; usePlural: boolean };
}

/** Returns the effective auth DB naming recorded alongside a generated schema. */
export function readAuthSchemaMetadata(projectRoot: string): SchemaMetadata | null {
	try {
		return JSON.parse(read(resolve(projectRoot, AUTH_SCHEMA_META_FILE)));
	} catch {
		return null;
	}
}

/**
 * Hash auth configuration for change detection using SHA-256
 * @param config - Better Auth configuration object
 * @param adapterConfig - Adapter options that affect generated schema output
 * @returns SHA-256 hash of relevant config
 */
export function hashAuthConfig(config: any, adapterConfig?: AuthAdapterConfig): string {
	const relevantConfig = {
		generatorVersion: SCHEMA_GENERATOR_VERSION,
		database: adapterConfig?.provider ?? config.database?.type,
		camelCase: adapterConfig?.camelCase ?? config.camelCase ?? false,
		usePlural: adapterConfig?.usePlural ?? config.usePlural ?? false,
		plugins: config.plugins?.map((p: any) => ({
			id: p.id || p.name || p.$id,
			// Include plugin config that affects schema
			tables: p.schema?.tables
		})),
		user: {
			additionalFields: config.user?.additionalFields
		}
	};

	return crypto.createHash('sha256').update(JSON.stringify(relevantConfig)).digest('hex');
}

/**
 * Check if schema needs regeneration based on config changes or generator version
 */
export function shouldRegenerateSchema(projectRoot: string, configHash: string): boolean {
	const metadataPath = resolve(projectRoot, AUTH_SCHEMA_META_FILE);

	if (!existsSync(metadataPath)) return true;

	try {
		const metadata: SchemaMetadata = JSON.parse(read(metadataPath));
		return metadata.configHash !== configHash || metadata.version !== SCHEMA_GENERATOR_VERSION;
	} catch {
		return true;
	}
}

/**
 * Save metadata about generated schema
 */
export function saveMetadata(
	projectRoot: string,
	configHash: string,
	adapterConfig?: AuthAdapterConfig,
	authOptions?: any
): void {
	const metadata: SchemaMetadata = {
		configHash,
		generatedAt: Date.now(),
		version: SCHEMA_GENERATOR_VERSION,
		naming: {
			camelCase: adapterConfig?.camelCase ?? authOptions?.camelCase ?? false,
			usePlural: adapterConfig?.usePlural ?? authOptions?.usePlural ?? false
		}
	};

	const metadataPath = resolve(projectRoot, AUTH_SCHEMA_META_FILE);
	write_if_changed(metadataPath, JSON.stringify(metadata, null, 2));
}

/**
 * Get the generated Drizzle auth schema module for the Drizzle adapter.
 *
 * Better Auth 1.7.3+ enables `advanced.database.validateSchema` by default in
 * every environment. Its Drizzle adapter checks `config.schema` for Drizzle
 * `Table` instances, so production cannot pass `getAuthTables(config)` (plain
 * Better Auth table descriptors) — doing so reports every table as missing and
 * rejects auth requests. Both development and production therefore load the
 * generated `.omni/auth-schema.ts` Drizzle module.
 *
 * @param projectRoot - Project root directory
 * @param config - Better Auth configuration
 * @param isDev - Whether in development mode (controls verbose regeneration logs)
 * @param adapterConfig - Adapter options that affect schema generation
 * @returns Drizzle schema module for the Drizzle adapter
 */
export async function getAuthSchema(
	projectRoot: string,
	config: any,
	isDev: boolean,
	adapterConfig?: AuthAdapterConfig
): Promise<any> {
	const hash = hashAuthConfig(config, adapterConfig);
	const authSchemaPath = resolve(projectRoot, AUTH_SCHEMA_FILE);

	// Check if file exists or if regeneration is needed
	const schemaExists = existsSync(authSchemaPath);
	const shouldRegenerate = !schemaExists || shouldRegenerateSchema(projectRoot, hash);

	if (shouldRegenerate) {
		if (isDev) console.log('🔧 Regenerating auth schema (config changed)...');
		await generateAuthSchema(projectRoot, authSchemaPath, isDev);
		saveMetadata(projectRoot, hash, adapterConfig, config);
	}

	return loadAuthSchemaModule(authSchemaPath);
}

/**
 * Generate Drizzle schema from Better Auth configuration using
 * `@better-auth/drizzle-adapter/relations-v2`.
 *
 * @param projectRoot - Project root directory
 * @param outputPath - Where to write schema file
 * @param verbose - Log progress messages
 * @param forceRegenerate - Skip change detection and always regenerate
 */
export async function generateAuthSchema(
	projectRoot: string,
	outputPath: string,
	verbose: boolean = false,
	forceRegenerate: boolean = false
): Promise<void> {
	try {
		// Create temp folder if needed
		const tempDir = resolve(projectRoot, '.omni');
		if (!existsSync(tempDir)) mkdirp(tempDir);

		// Load Better Auth config
		const authConfigPath = resolve(projectRoot, runtime_directory, 'auth/__generated__/config.js');

		if (!existsSync(authConfigPath)) {
			throw new Error(`Auth config not found at ${runtime_directory}/auth/__generated__/config.js`);
		}

		// Dynamically import the auth config
		const configModule = await import(pathToFileURL(authConfigPath).href + `?t=${Date.now()}`); // Add timestamp query parameter for cache-busting
		const authOptions = configModule.default;
		const adapterConfig: AuthAdapterConfig | undefined = configModule.adapterConfig;

		if (!authOptions) {
			throw new Error('Invalid auth config - no default export');
		}

		// Check if schema file exists
		const schemaExists = existsSync(outputPath);

		const hash = hashAuthConfig(authOptions, adapterConfig);
		// Check if regeneration needed (always regenerate if file doesn't exist)
		if (!forceRegenerate && schemaExists && !shouldRegenerateSchema(projectRoot, hash)) {
			if (verbose) console.log('   ✅ Schema up to date (no config changes)');
			return;
		}

		// Generate Drizzle schema from Better Auth config
		if (verbose) console.log('   🔨 Generating schema from config...');
		const schemaCode = await generateDrizzleSchemaCode(authOptions, outputPath, adapterConfig);

		// Write to output file
		write_if_changed(outputPath, schemaCode);

		if (!existsSync(outputPath)) {
			throw new Error('Failed to generate schema file');
		}

		// Save metadata for change detection
		saveMetadata(projectRoot, hash, adapterConfig, authOptions);

		if (verbose) console.log('   ✅ Schema generated successfully');
	} catch (error) {
		throw new Error(`Failed to generate auth schema: ${error}`);
	}
}

/**
 * Normalize legacy Omni bigint field shapes (`{ type: 'number', fieldConfig: { mode: 'bigint' } }`)
 * to Better Auth's `{ bigint: true }` flag without mutating the caller's config.
 */
function normalizeFieldMap(fields: Record<string, any>): Record<string, any> | null {
	let changed = false;
	const next: Record<string, any> = {};

	for (const [name, field] of Object.entries(fields)) {
		if (
			field &&
			typeof field === 'object' &&
			field.type === 'number' &&
			field.fieldConfig?.mode === 'bigint' &&
			field.bigint !== true
		) {
			next[name] = { ...field, bigint: true };
			changed = true;
		} else {
			next[name] = field;
		}
	}

	return changed ? next : null;
}

/** @internal Exported for unit-testing only. */
export function normalizeBigintFields(authOptions: any): any {
	if (!authOptions || typeof authOptions !== 'object') return authOptions;

	let result = authOptions;

	if (authOptions.user?.additionalFields && typeof authOptions.user.additionalFields === 'object') {
		const normalized = normalizeFieldMap(authOptions.user.additionalFields);
		if (normalized) {
			result = {
				...result,
				user: {
					...authOptions.user,
					additionalFields: normalized
				}
			};
		}
	}

	if (Array.isArray(authOptions.plugins)) {
		let pluginsChanged = false;
		const nextPlugins = authOptions.plugins.map((plugin: any) => {
			if (!plugin?.schema || typeof plugin.schema !== 'object') return plugin;
			let schemaChanged = false;
			const nextSchema: Record<string, any> = {};

			for (const [tableName, tableDef] of Object.entries(plugin.schema as Record<string, any>)) {
				if (tableDef?.fields && typeof tableDef.fields === 'object') {
					const normalized = normalizeFieldMap(tableDef.fields);
					if (normalized) {
						nextSchema[tableName] = { ...tableDef, fields: normalized };
						schemaChanged = true;
						continue;
					}
				}
				nextSchema[tableName] = tableDef;
			}

			if (!schemaChanged) return plugin;
			pluginsChanged = true;
			return { ...plugin, schema: nextSchema };
		});

		if (pluginsChanged) {
			result = { ...result, plugins: nextPlugins };
		}
	}

	return result;
}

/**
 * Rewrite `drizzle-orm` and `drizzle-orm/<dialect>-core` imports to the Omni
 * re-export for the active dialect, preserving `defineRelationsPart` and all
 * generated relations intact.
 */
function rewriteDrizzleImports(code: string, databaseType: 'pg' | 'mysql' | 'sqlite'): string {
	return code.replace(
		/from\s+["']drizzle-orm(?:\/[a-z]+-core)?["']/g,
		`from "omni-svelte/drizzle/${databaseType}"`
	);
}

/**
 * Generate complete Drizzle schema code (including Drizzle Relations v2
 * `defineRelationsPart` exports) via `@better-auth/drizzle-adapter/relations-v2`.
 *
 * @internal Exported for unit-testing only.
 */
export async function generateDrizzleSchemaCode(
	authOptions: any,
	outputPath: string,
	adapterConfig?: AuthAdapterConfig
): Promise<string> {
	const databaseType: 'pg' | 'mysql' | 'sqlite' =
		adapterConfig?.provider ?? authOptions.database?.type ?? 'pg';
	const camelCase = adapterConfig?.camelCase ?? authOptions.camelCase ?? false;
	const usePlural = adapterConfig?.usePlural ?? authOptions.usePlural ?? false;

	const normalizedOptions = normalizeBigintFields(authOptions);
	const adapter = drizzleAdapter(
		{},
		{
			provider: databaseType,
			camelCase,
			usePlural
		}
	)(normalizedOptions);

	if (typeof adapter.createSchema !== 'function') {
		throw new Error('@better-auth/drizzle-adapter/relations-v2 did not expose createSchema()');
	}

	const result = await (adapter.createSchema as any)({ file: outputPath });

	if (!result?.code) {
		throw new Error('@better-auth/drizzle-adapter/relations-v2 did not return Drizzle schema code');
	}

	return rewriteDrizzleImports(result.code, databaseType);
}

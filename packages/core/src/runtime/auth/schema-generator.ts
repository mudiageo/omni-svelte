import { existsSync } from 'fs';
import { resolve } from 'path';
import { pathToFileURL } from 'url';
import { mkdirp, write_if_changed, read } from '../../utils/filesystem.js';
import { runtime_directory } from '../../utils/index.js';
import { generateDrizzleSchema } from 'auth/api';
import { getAuthTables } from 'better-auth/db';
import crypto from 'crypto';

interface SchemaMetadata {
	configHash: string;
	generatedAt: number;
	version: string;
}

/**
 * Hash auth configuration for change detection using SHA-256
 * @param config - Better Auth configuration object
 * @returns SHA-256 hash of relevant config
 */
export function hashAuthConfig(config: any): string {
	const relevantConfig = {
		database: config.database?.type,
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
 * Check if schema needs regeneration based on config changes
 */
export function shouldRegenerateSchema(projectRoot: string, configHash: string): boolean {
	const metadataPath = resolve(projectRoot, '.omni/auth-schema.meta.json');

	if (!existsSync(metadataPath)) return true;

	try {
		const metadata: SchemaMetadata = JSON.parse(read(metadataPath));
		return metadata.configHash !== configHash;
	} catch {
		return true;
	}
}

/**
 * Save metadata about generated schema
 */
export function saveMetadata(projectRoot: string, configHash: string): void {
	const metadata: SchemaMetadata = {
		configHash,
		generatedAt: Date.now(),
		version: '1.0'
	};

	const metadataPath = resolve(projectRoot, '.omni/auth-schema.meta.json');
	write_if_changed(metadataPath, JSON.stringify(metadata, null, 2));
}

/**
 * Get auth schema with hybrid approach:
 * - Development: Generate files for IDE autocomplete and inspection
 * - Production: Use direct getAuthTables for performance
 *
 * @param projectRoot - Project root directory
 * @param config - Better Auth configuration
 * @param isDev - Whether in development mode
 * @returns Schema object for Drizzle adapter
 */
export async function getAuthSchema(
	projectRoot: string,
	config: any,
	isDev: boolean
): Promise<any> {
	const hash = hashAuthConfig(config);
	// Production: use direct generation (no caching needed - recreated on each start)
	if (!isDev) return getAuthTables(config);

	// Development: generate files for IDE
	const authSchemaPath = resolve(projectRoot, '.omni/auth-schema.ts');

	// Check if file exists or if regeneration is needed
	const schemaExists = existsSync(authSchemaPath);
	const shouldRegenerate = !schemaExists || shouldRegenerateSchema(projectRoot, hash);

	if (shouldRegenerate) {
		console.log('🔧 Regenerating auth schema (config changed)...');
		await generateAuthSchema(projectRoot, authSchemaPath, true);
		saveMetadata(projectRoot, hash);
	}

	try {
		const authModule = await import(pathToFileURL(authSchemaPath).href);
		return authModule;
	} catch (error) {
		console.warn('⚠️  Failed to load auth schema file, falling back to direct generation:', error);
		// Fallback to direct generation if file load fails
		return getAuthTables(config);
	}
}

/**
 * Generate Drizzle schema from Better Auth configuration using `auth/api`.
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

		if (!authOptions) {
			throw new Error('Invalid auth config - no default export');
		}

		// Check if schema file exists
		const schemaExists = existsSync(outputPath);

		const hash = hashAuthConfig(authOptions);
		// Check if regeneration needed (always regenerate if file doesn't exist)
		if (!forceRegenerate && schemaExists && !shouldRegenerateSchema(projectRoot, hash)) {
			if (verbose) console.log('   ✅ Schema up to date (no config changes)');
			return;
		}

		// Generate Drizzle schema from Better Auth config
		if (verbose) console.log('   🔨 Generating schema from config...');
		const schemaCode = await generateDrizzleSchemaCode(authOptions, outputPath);

		// Write to output file
		write_if_changed(outputPath, schemaCode);

		if (!existsSync(outputPath)) {
			throw new Error('Failed to generate schema file');
		}

		// Save metadata for change detection
		saveMetadata(projectRoot, hash);

		if (verbose) console.log('   ✅ Schema generated successfully');
	} catch (error) {
		throw new Error(`Failed to generate auth schema: ${error}`);
	}
}

/**
 * Generate complete Drizzle schema code from Better Auth options via `auth/api`,
 * rewriting `drizzle-orm` imports to the Omni re-export for the active dialect.
 */
async function generateDrizzleSchemaCode(authOptions: any, outputPath: string): Promise<string> {
	const databaseType = authOptions.database?.type || 'pg';
	const result = await generateDrizzleSchema({
		options: authOptions,
		adapter: {
			id: 'drizzle',
			options: { provider: databaseType, camelCase: true }
		} as any,
		file: outputPath
	});

	if (!result.code) {
		throw new Error('auth/api did not return Drizzle schema code');
	}

	// drizzle-orm 1.0.0-rc.x no longer exports `relations()`; Omni does not consume the
	// Drizzle relation exports from this file (AuthSchemaSync / buildAuthRegistry ignore them).
	const code = result.code
		.replace(
			/import\s*\{([^}]*)\}\s*from\s*["']drizzle-orm["'];?\n?/g,
			(_match, specifiers: string) => {
				const kept = specifiers
					.split(',')
					.map((s) => s.trim())
					.filter((s) => s && s !== 'relations');
				return kept.length ? `import { ${kept.join(', ')} } from "drizzle-orm";\n` : '';
			}
		)
		.replace(/^export const \w+Relations = relations\([\s\S]*?^\}\)\);\n\n?/gm, '');

	return code.replace(
		/from\s+["']drizzle-orm(?:\/[a-z]+-core)?["']/g,
		`from "omni-svelte/drizzle/${databaseType}"`
	);
}

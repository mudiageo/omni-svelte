import { sveltekit } from '@sveltejs/kit/vite';
import type { OmniConfig, OmniSvelteConfig } from '../types.js';
import type { FSWatcher as ViteFSWatcher, Plugin, ResolvedConfig } from 'vite';
import type { FSWatcher } from 'chokidar';
import type { Schema } from '../schema/types.js';
import { existsSync, readFileSync } from 'fs';
import { resolve, join } from 'path';
import { pathToFileURL } from 'url';
import { generateSchemaFiles, initializeSchemaConfig, setupSchemaWatcher } from './schema.js';
import { generateDrizzleConfig } from './drizzle-config.js';
import { runtime_directory } from '../utils/index.js';
import { generateAuthConfig } from '../runtime/auth/generator.js';
import { buildAuthRegistry } from '../runtime/auth/registry.js';
import { omniMigrationsPlugin } from './migrations.js';
import { getDatabaseAmbientType, resolveDatabaseConfig } from '../database/dialect.js';
import { AUTH_SCHEMA_FILE } from '../paths.js';
import { resolveNamingConfig } from '../naming.js';
import type { KitConfig } from '@sveltejs/kit';

// In development use pkg as import so svelte-package does not rewrite generated strings to relative paths
const pkg = 'omni-svelte';

/**
 * Returns the omni-svelte Vite plugins **without** injecting `sveltekit()`.
 *
 * Use this when you want to manage `sveltekit()` yourself — for example when
 * using a custom fork, a different SvelteKit version, or when you need to control
 * plugin ordering precisely.
 *
 * ```ts
 * // vite.config.ts
 * import { sveltekit } from '@sveltejs/kit/vite';
 * import { omni } from 'omni-svelte/vite';
 *
 * export default defineConfig({
 *   plugins: [
 *     sveltekit(), // fully under your control
 *     ...omni({ database: { ... }, schema: { ... } })
 *   ]
 * });
 * ```
 *
 * > **Note:** When using `omni()` directly you are responsible for enabling
 * > `kit.experimental.remoteFunctions` and `compilerOptions.experimental.async`
 * > in your SvelteKit config if you want remote functions to work.
 */
export function omni(omniConfig: OmniConfig = {} as OmniConfig): Plugin[] {
	const corePlugin = omniCorePlugin(omniConfig);
	// Attach on a plugin object (not the outer array) so it survives `...omni()` spreading
	// in `omniSvelte()` and user `vite.config.ts` files.
	(corePlugin as any).omniNaming = resolveNamingConfig(omniConfig);
	return [
		corePlugin,
		plugin_auth_resolver(omniConfig),
		plugin_omni_virtual_aliases(omniConfig),
		plugin_auth_codegen(omniConfig),
		{
			name: 'omni:migrations-wrapper',
			async configResolved(resolvedConfig: ResolvedConfig) {
				if (omniConfig) {
					const migrationsPlugin = omniMigrationsPlugin(omniConfig, resolvedConfig.root);
					const configResolvedHook =
						typeof migrationsPlugin.configResolved === 'function'
							? migrationsPlugin.configResolved
							: (migrationsPlugin.configResolved as any)?.handler;
					if (configResolvedHook) await configResolvedHook.call(this, resolvedConfig);

					const buildStartHook =
						typeof migrationsPlugin.buildStart === 'function'
							? migrationsPlugin.buildStart
							: (migrationsPlugin.buildStart as any)?.handler;
					if (buildStartHook) await buildStartHook.call(this, {});
				}
			}
		}
	];
}

/**
 * Internal plugin that was previously exported as `omni()`. Renamed to
 * `omniCorePlugin` to distinguish it from the public `omni()` array helper.
 */
function omniCorePlugin(omniConfig: OmniConfig = {} as OmniConfig): Plugin {
	let config: ResolvedConfig;

	let userHooksServer: string | null = null;
	let userHooksClient: string | null = null;
	let userHooksServerExt: '.ts' | '.js' = '.ts';
	let userHooksClientExt: '.ts' | '.js' = '.ts';
	let schemaWatcher: FSWatcher | null = null;
	const schemasRef = { current: [] as Schema[] }; // Use reference object for schemas

	const virtualUserHooksServerId = () => `virtual:user-hooks/server${userHooksServerExt}`;
	const virtualUserHooksClientId = () => `virtual:user-hooks/client${userHooksClientExt}`;

	return {
		name: 'omni-svelte',

		config() {
			// Keep optional database drivers external in SSR so Rolldown never bundles
			// unused dialects (e.g. mysql2 on a Postgres-only app).
			return {
				ssr: {
					external: [
						'mysql2',
						'mysql2/promise',
						'drizzle-orm/mysql2',
						'@libsql/client',
						'drizzle-orm/libsql',
						'drizzle-orm/postgres-js',
						'postgres'
					]
				}
			};
		},

		async configResolved(resolvedConfig) {
			config = resolvedConfig;

			// Detect if sveltekit() was added alongside omniSvelte(), which causes SvelteKit
			// to initialise twice. 'vite-plugin-sveltekit-setup' is always registered by sveltekit().
			const sveltekitPluginCount = resolvedConfig.plugins.filter(
				(p) => p.name === 'vite-plugin-sveltekit-setup'
			).length;
			if (sveltekitPluginCount > 1) {
				// TODO: add docs URL when available
				throw new Error(
					`[omni-svelte] Conflict: sveltekit() and omniSvelte() are both in your Vite plugins array.\n\n` +
						`omniSvelte() includes SvelteKit internally — remove sveltekit() from your plugins,\n` +
						`or switch to the omni() export if you want to manage SvelteKit yourself.`
				);
			}

			// Initialize schema configuration
			const schemaConfig = await initializeSchemaConfig(omniConfig, config.root);
			if (schemaConfig) {
				omniConfig.schema = schemaConfig;
				// Load initial schemas
				if (schemaConfig.input?.patterns?.length) {
					const { discoverSchemas } = await import('./schema.js');
					schemasRef.current = await discoverSchemas(schemaConfig);

					if (schemaConfig.dev?.logLevel !== 'silent') {
						console.log(
							`📋 Discovered ${schemasRef.current.length} schemas:`,
							schemasRef.current.map((s) => s.name)
						);
					}
				}
			}

			// Introspect Better Auth schema and build AuthRegistry if .omni/auth-schema.ts exists
			const authSchemaFile = join(config.root, AUTH_SCHEMA_FILE);
			if (existsSync(authSchemaFile)) {
				const dialect = resolveAuthDialect(omniConfig);

				await buildAuthRegistry({
					root: config.root,
					dialect,
					usePlural: resolveNamingConfig(omniConfig).auth.db.usePlural
				});
			}

			// Check if user has existing hooks
			await loadUserHooks();
		},

		async buildStart() {
			// Generate schema files
			if (omniConfig.schema && omniConfig.schema.dev?.generateOnStart !== false) {
				await generateSchemaFiles(schemasRef.current, omniConfig.schema, undefined, omniConfig);
				// Auto-generate / update drizzle.config.ts based on schema output path
				await generateDrizzleConfig(config.root, omniConfig.schema, omniConfig);
			}
		},

		resolveId(id) {
			// Intercept hooks file imports
			if (id === 'src/hooks.server.js' || id === 'src/hooks.server.ts') {
				return 'virtual:omni-svelte/hooks.server.js';
			}
			if (id === 'src/hooks.client.js' || id === 'src/hooks.client.ts') {
				return 'virtual:omni-svelte/hooks.client.js';
			}

			// Handle relative imports from SvelteKit
			if (id.endsWith('/hooks.server.js') || id.endsWith('/hooks.server.ts')) {
				return 'virtual:omni-svelte/hooks.server.js';
			}
			if (id.endsWith('/hooks.client.js') || id.endsWith('/hooks.client.ts')) {
				return 'virtual:omni-svelte/hooks.client.js';
			}

			// Virtual module resolvers for user hooks only.
			// Keep the real file extension so TS hook files are parsed as TS (not JS).
			if (id === virtualUserHooksServerId()) return id;
			if (id === virtualUserHooksClientId()) return id;
		},

		load(id) {
			if (id.endsWith('hooks.server.ts') || id.endsWith('hooks.server.js')) {
				return generateServerHooks(omniConfig || options, userHooksServer, userHooksServerExt);
			}
			if (id.endsWith('hooks.client.ts') || id.endsWith('hooks.client.js')) {
				return generateClientHooks(omniConfig || options, userHooksClient, userHooksClientExt);
			}
			if (id === virtualUserHooksServerId()) {
				return userHooksServer || 'export const handle = null;';
			}
			if (id === virtualUserHooksClientId()) {
				return (
					userHooksClient || 'export const handleError = null; export const handleFetch = null;'
				);
			}
		},

		configureServer(server) {
			// Watch for config changes and user hooks changes
			server.watcher.add('svelte.config.js');
			server.watcher.add('src/hooks.server.ts');
			server.watcher.add('src/hooks.server.js');
			server.watcher.add('src/hooks.client.ts');
			server.watcher.add('src/hooks.client.js');

			// Set up schema file watching
			if (omniConfig.schema?.dev?.watch !== false) {
				schemaWatcher = setupSchemaWatcher(server, omniConfig.schema, schemasRef, omniConfig);
			}

			server.watcher.on('change', async (file) => {
				if (file.endsWith('svelte.config.js') || file.includes('hooks.')) {
					// Reload user hooks
					await loadUserHooks();

					// Invalidate virtual modules to trigger regeneration
					const serverModule = server.moduleGraph.getModuleById(
						'virtual:omni-svelte/hooks.server.js'
					);
					const clientModule = server.moduleGraph.getModuleById(
						'virtual:omni-svelte/hooks.client.js'
					);

					if (serverModule) server.reloadModule(serverModule);
					if (clientModule) server.reloadModule(clientModule);

					// Re-initialize schema config if svelte.config.js changed
					if (file.endsWith('svelte.config.js')) {
						const schemaConfig = await initializeSchemaConfig(omniConfig, config.root);
						if (schemaConfig) omniConfig.schema = schemaConfig;

						// Regenerate drizzle.config.ts if schema output paths changed
						if (omniConfig.schema) {
							await generateDrizzleConfig(config.root, omniConfig.schema, omniConfig);
						}

						if (omniConfig.schema?.dev?.watch !== false) {
							schemaWatcher = setupSchemaWatcher(server, omniConfig.schema, schemasRef, omniConfig);
						}
					}
				}
			});
		},

		closeBundle() {
			// Clean up watchers
			if (schemaWatcher) {
				schemaWatcher.close();
				schemaWatcher = null;
			}
		}
	};

	async function loadUserHooks() {
		const serverHooksPath = resolve(config.root, 'src/hooks.server.ts');
		const serverHooksJsPath = resolve(config.root, 'src/hooks.server.js');
		const clientHooksPath = resolve(config.root, 'src/hooks.client.ts');
		const clientHooksJsPath = resolve(config.root, 'src/hooks.client.js');

		userHooksServer = null;
		userHooksClient = null;
		userHooksServerExt = '.ts';
		userHooksClientExt = '.ts';

		if (existsSync(serverHooksPath)) {
			userHooksServer = readFileSync(serverHooksPath, 'utf-8');
			userHooksServerExt = '.ts';
		} else if (existsSync(serverHooksJsPath)) {
			userHooksServer = readFileSync(serverHooksJsPath, 'utf-8');
			userHooksServerExt = '.js';
		}

		if (existsSync(clientHooksPath)) {
			userHooksClient = readFileSync(clientHooksPath, 'utf-8');
			userHooksClientExt = '.ts';
		} else if (existsSync(clientHooksJsPath)) {
			userHooksClient = readFileSync(clientHooksJsPath, 'utf-8');
			userHooksClientExt = '.js';
		}
	}
}

const plugin_auth_resolver = (omniConfig: OmniConfig): Plugin => ({
	name: 'vite-plugin-omni-auth-resolver',
	config() {
		return {
			resolve: {
				alias: {
					'$auth/server': `${runtime_directory}/auth/auth.server.js`,
					'$auth/client': `${runtime_directory}/auth/client.svelte.js`,
					$auth: `${runtime_directory}/auth`
				}
			}
		};
	}
});

/**
 * Virtual module plugin for omni-svelte path aliases.
 * Resolves $models, $schema, $validation, $db from user-configured paths.
 *
 * Access boundaries:
 * - $models  → server-only (contains DB queries)
 * - $schema  → server-only (Drizzle table definitions)
 * - $db      → server-only (raw database connection)
 * - $omni/cache → server-only (configured cache manager)
 * - $validation → universal (pure Zod or Valibot schemas, safe for client/server)
 */
const SERVER_ONLY_MODULES = ['$db', '$schema', '$models', '$omni/cache'];

const VIRTUAL_PREFIX = '\0virtual:omni:';

const plugin_omni_virtual_aliases = (omniConfig: OmniConfig): Plugin => ({
	name: 'vite-plugin-omni-virtual-aliases',

	async config(userConfig) {
		// Register sub-path aliases so direct imports like `$models/posts.model` also work,
		// resolving straight to the configured output directory on disk for IDE navigation.

		const root = userConfig.root || process.cwd();
		const out = omniConfig?.schema?.output;

		const modelsPath = out?.model?.path
			? resolve(root, out.model.path)
			: resolve(root, 'src/lib/db/models');
		const drizzlePath = out?.drizzle?.path
			? resolve(root, out.drizzle.path)
			: resolve(root, 'src/lib/db/server/schema.ts');
		const zodPath = out?.zod?.path
			? resolve(root, out.zod.path)
			: resolve(root, 'src/lib/db/validation');

		return {
			resolve: {
				alias: [
					// Sub-path: $models/posts.model → src/lib/db/models/posts.model.ts (real file, IDE-friendly)
					{ find: /^\$models\/(.+)$/, replacement: `${modelsPath}/$1` },
					// Sub-path: $validation/posts → src/lib/db/validation/posts.ts (real file)
					{ find: /^\$validation\/(.+)$/, replacement: `${zodPath}/$1` }
				]
			}
		};
	},

	async configResolved(resolvedConfig) {
		if (!omniConfig?.schema) return;

		const root = resolvedConfig.root;
		const out = omniConfig.schema.output;

		// Derive paths relative to #lib (which maps to src/lib via SvelteKit tsconfig).
		// We MUST use non-relative specifiers inside `declare module` blocks - TypeScript
		// forbids relative imports in ambient module declarations
		const libDir = resolve(root, 'src/lib');

		const modelsAbsPath = out?.model?.path
			? resolve(root, out.model.path)
			: resolve(root, 'src/lib/db/models');
		const modelsFormat = out?.model?.format ?? 'per-schema';
		const drizzleAbsPath = out?.drizzle?.path
			? resolve(root, out.drizzle.path)
			: resolve(root, 'src/lib/db/server/schema.ts');
		const zodAbsPath = out?.zod?.path
			? resolve(root, out.zod.path)
			: resolve(root, 'src/lib/db/validation');
		const zodFormat = out?.zod?.format ?? 'per-schema';

		// Convert absolute paths → #lib/... specifiers (non-relative, valid in ambient modules)
		const toLibAlias = (absPath: string) =>
			'#lib/' +
			absPath
				.replace(libDir, '')
				.replace(/^[\\/]/, '')
				.replace(/\\/g, '/')
				.replace(/\.ts$/, '');

		const modelsAlias = toLibAlias(modelsAbsPath);
		const drizzleAlias = toLibAlias(drizzleAbsPath);
		const zodAlias = toLibAlias(zodAbsPath);

		const modelsIndex = modelsFormat === 'single-file' ? modelsAlias : `${modelsAlias}/index`;
		const zodIndex = zodFormat === 'single-file' ? zodAlias : `${zodAlias}/index`;

		const resolvedDb = resolveDatabaseConfig({
			explicitDialect:
				omniConfig?.database?.dialect ??
				omniConfig?.schema?.generation?.drizzle?.dialect ??
				omniConfig?.database?.connection?.dialect
		});
		const dbType = getDatabaseAmbientType(resolvedDb.dialect);

		const content = [
			`// Auto-generated by omni-svelte. Do not edit manually.`,
			`// Re-generated only when omniConfig.schema.output paths change.`,
			`// NOTE: ambient declare modules must use non-relative specifiers (TS rule).`,
			`//       All paths below use the #lib alias resolved by SvelteKit's tsconfig.`,
			``,
			`// SERVER-ONLY: Models (contain database queries)`,
			`declare module '$models' { export * from '${modelsIndex}'; }`,
			`declare module '$models/*' { export * from '${modelsIndex}'; }`,
			``,
			`// SERVER-ONLY: Drizzle schema table definitions`,
			`declare module '$schema' { export * from '${drizzleAlias}'; }`,
			``,
			`// SERVER-ONLY: Raw database connection`,
			`declare module '$db' {`,
			`  import type { ${dbType.typeName} } from '${dbType.importFrom}';`,
			`  export const db: ${dbType.typeName};`,
			`}`,
			``,
			`// SERVER-ONLY: Configured Cache Manager`,
			`declare module '$omni/cache' {`,
			`  import { cache } from '${pkg}/cache';`,
			`  export { cache };`,
			`}`,
			``,
			`// UNIVERSAL: Validation schemas (safe for client and server)`,
			`declare module '$validation' { export * from '${zodIndex}'; }`,
			`declare module '$validation/*' { export * from '${zodIndex}'; }`,
			``,
			`// AUTH: Virtual modules provided by omni-svelte`,
			`declare module '$auth/server' { export const auth: any; }`,
			`declare module '$auth/client' { export const authClient: any; }`,
			`declare module '$auth' { export const auth: any; export const authClient: any; }`
		].join('\n');

		const dtsPath = resolve(root, 'src/omni-env.d.ts');
		const existing = existsSync(dtsPath) ? readFileSync(dtsPath, 'utf-8') : '';
		if (existing.trim() !== content.trim()) {
			const { writeFileSync } = await import('fs');
			writeFileSync(dtsPath, content, 'utf-8');
		}
	},

	resolveId(id) {
		// Barrel imports: $models, $schema, $validation, $db, $omni/cache
		if (
			id === '$models' ||
			id === '$schema' ||
			id === '$validation' ||
			id === '$db' ||
			id === '$omni/cache'
		) {
			return VIRTUAL_PREFIX + id.slice(1); // e.g. \0virtual:omni:models
		}
		// Sub-path imports: $models/posts → resolve directly to the file on disk
		// This allows: import { Posts } from '$models/posts.model'
		// We do NOT intercept these here - they fall through to Vite's normal alias handling below.
	},

	async load(id) {
		if (!id.startsWith(VIRTUAL_PREFIX)) return;

		const key = id.slice(VIRTUAL_PREFIX.length); // e.g. 'models', 'schema', 'validation', 'db'

		const root = process.cwd();
		const out = omniConfig?.schema?.output;

		if (key === 'db') {
			const dbConfig = omniConfig?.database || {};
			return `import { configureDatabase, getDatabase } from '${pkg}/database';\nawait configureDatabase(${JSON.stringify(dbConfig)});\nconst db = getDatabase();\nexport { db };\nexport default db;`;
		}

		if (key === 'omni/cache') {
			const cacheConfig = omniConfig?.cache || {
				default: 'main',
				stores: { main: { driver: 'memory' } }
			};
			return `import { cache } from '${pkg}/cache';\ncache.configure(${JSON.stringify(cacheConfig)});\nexport { cache };`;
		}

		if (key === 'schema') {
			const drizzlePath = out?.drizzle?.path
				? resolve(root, out.drizzle.path)
				: resolve(root, 'src/lib/db/server/schema.ts');
			return `export * from '${drizzlePath.replace(/\\/g, '/')}';`;
		}

		if (key === 'models') {
			const modelsPath = out?.model?.path
				? resolve(root, out.model.path)
				: resolve(root, 'src/lib/db/models');
			const format = out?.model?.format ?? 'per-schema';
			if (format === 'single-file') {
				return `export * from '${modelsPath.replace(/\\/g, '/')}';`;
			}
			// Per-schema: list all model files and barrel them
			if (existsSync(modelsPath)) {
				const { readdirSync } = await import('fs');
				const files = readdirSync(modelsPath).filter(
					(f) => f.endsWith('.model.ts') || f.endsWith('.model.js')
				);
				const exports = files
					.map((f) => `export * from '${(modelsPath + '/' + f).replace(/\\/g, '/')}';`)
					.join('\n');
				return exports || `// No model files found in ${modelsPath}`;
			}
			return `// Models directory not yet generated: ${modelsPath}`;
		}

		if (key === 'validation') {
			const zodPath = out?.zod?.path
				? resolve(root, out.zod.path)
				: resolve(root, 'src/lib/db/validation');
			const format = out?.zod?.format ?? 'per-schema';
			if (format === 'single-file') {
				return `export * from '${zodPath.replace(/\\/g, '/')}';`;
			}
			if (existsSync(zodPath)) {
				const { readdirSync } = await import('fs');
				const files = readdirSync(zodPath).filter(
					(f) =>
						f.endsWith('.validation.ts') ||
						f.endsWith('.validation.js') ||
						f.endsWith('.ts') ||
						f.endsWith('.js')
				);
				const exports = files
					.map((f) => `export * from '${(zodPath + '/' + f).replace(/\\/g, '/')}';`)
					.join('\n');
				return exports || `// No validation files found in ${zodPath}`;
			}
			return `// Validation directory not yet generated: ${zodPath}`;
		}
	},

	// Warn if a server-only virtual module is imported from a client context
	transform(code, id) {
		if (id.includes('+page.ts') || id.includes('+layout.ts')) {
			for (const mod of SERVER_ONLY_MODULES) {
				if (code.includes(`from '${mod}'`) || code.includes(`from "${mod}"`)) {
					this.warn(
						`[omni-svelte] "${mod}" is server-only but imported in a universal context (${id}). Use "+page.server.ts" or "+layout.server.ts" instead.`
					);
				}
			}
		}
	}
});

function resolveAuthDialect(omniConfig: OmniConfig): 'pg' | 'mysql' | 'sqlite' {
	return resolveDatabaseConfig({
		explicitDialect:
			omniConfig.database?.dialect ??
			omniConfig.schema?.generation?.drizzle?.dialect ??
			omniConfig.database?.connection?.dialect
	}).dialect;
}

const plugin_auth_codegen = (omniConfig: OmniConfig): Plugin => ({
	name: 'vite-plugin-omni-auth-codegen',
	async configResolved(resolvedConfig) {
		// Generate Better Auth config internally

		if (omniConfig?.auth) {
			await generateAuthConfig(omniConfig.auth, {
				provider: resolveAuthDialect(omniConfig),
				naming: resolveNamingConfig(omniConfig)
			});
		}
	},
	configureServer(server) {
		//watch for config changes
		server.watcher.add('svelte.config.js');

		server.watcher.on('change', async (file) => {
			if (file.endsWith('svelte.config.js')) {
				if (omniConfig?.auth) {
					await generateAuthConfig(omniConfig.auth, {
						provider: resolveAuthDialect(omniConfig),
						naming: resolveNamingConfig(omniConfig)
					});
				}
			}
		});
	}
});

const plugin_auth_schema_sync = (omniConfig: OmniConfig): Plugin => ({
	name: 'vite-plugin-omni-auth-schema-sync',
	async configResolved(resolvedConfig) {}
});

function generateServerHooks(
	omniConfig: OmniConfig,
	userHooksServer: string | null,
	userHooksServerExt: '.ts' | '.js' = '.ts'
) {
	const hooks = [];
	const imports = [];

	// Add framework core import
	imports.push(`import { createFrameworkHandler } from '${pkg}';`);

	// Generate feature-specific hooks based on config
	if (omniConfig.auth) {
		imports.push(`import { authHandle } from '${pkg}/auth';`);
		hooks.push('authHandle');
	}

	if (omniConfig.database?.enabled) {
		imports.push(`import { databaseHook, initDb } from '${pkg}';`);
		hooks.push('databaseHook');
	}

	if (omniConfig.logging?.enabled) {
		imports.push(`import { loggingHook } from '${pkg}/logging';`);
		hooks.push('loggingHook');
	}

	if (omniConfig.rateLimit) {
		imports.push(`import { createRateLimitHandle } from '${pkg}/auth';`);
		hooks.push(`createRateLimitHandle(${JSON.stringify(omniConfig)})`);
	}

	if (omniConfig.cors?.enabled) {
		imports.push(`import { corsHook } from '${pkg}/cors';`);
		hooks.push('corsHook');
	}

	// If user has existing hooks, create a virtual module for them
	let userHooksImport = '';
	let userHooksHandler = 'null';
	let userHooksPassthrough = '';

	if (userHooksServer) {
		// Create a virtual module for user hooks (keep extension so TS parses as TS).
		const userHooksModuleId = `virtual:user-hooks/server${userHooksServerExt}`;
		userHooksImport = `import * as userHooks from '${userHooksModuleId}';`;
		userHooksHandler = 'userHooks.handle';
		userHooksPassthrough = `export * from '${userHooksModuleId}';`;
	}

	const handleFunction = `
export async function handle({ event, resolve }) {
const frameworkHandler = createFrameworkHandler({
hooks: [${hooks.join(', ')}],
config: ${JSON.stringify(omniConfig, null, 2)},
userHandle: ${userHooksHandler}
});

return frameworkHandler({ event, resolve });
}`;

	const initFunction = `
export async function init() {
${omniConfig.database?.enabled ? `await initDb(${JSON.stringify(omniConfig.database, null, 2)});` : ''}
${userHooksServer ? `if (typeof userHooks.init === 'function') await userHooks.init();` : ''}
}`;

	return `${imports.join('\n')}\n${userHooksImport}\n\n${handleFunction}\n\n${initFunction}\n\n${userHooksPassthrough}`;
}

function generateClientHooks(
	omniConfig: OmniConfig,
	userHooksClient: string | null,
	userHooksClientExt: '.ts' | '.js' = '.ts'
) {
	const hooks = [];
	const imports = [];

	imports.push(`import { createClientHandler } from '${pkg}/client';`);

	// Generate client-side hooks based on config

	if (omniConfig.analytics?.enabled) {
		imports.push(`import { analyticsHook } from '${pkg}/analytics';`);
		hooks.push('analyticsHook');
	}

	if (omniConfig.errorReporting?.enabled) {
		imports.push(`import { errorReportingHook } from '${pkg}/error-reporting';`);
		hooks.push('errorReportingHook');
	}

	// Handle user client hooks
	let userHooksImport = '';
	let userHooksHandler = 'null';
	let userHooksPassthrough = '';

	if (userHooksClient) {
		const userHooksModuleId = `virtual:user-hooks/client${userHooksClientExt}`;
		userHooksImport = `import * as userHooks from '${userHooksModuleId}';`;
		userHooksHandler = 'userHooks';
		userHooksPassthrough = `export * from '${userHooksModuleId}';`;
	}

	const hookFunctions = `
export async function handleError({ error, event }) {
const handler = createClientHandler({
hooks: [${hooks.join(', ')}],
config: ${JSON.stringify(omniConfig, null, 2)},
userHooks: ${userHooksHandler}
});

return handler.handleError({ error, event });
}

export async function handleFetch({ event, request, fetch }) {
const handler = createClientHandler({
hooks: [${hooks.join(', ')}],
config: ${JSON.stringify(omniConfig, null, 2)},
userHooks: ${userHooksHandler}
});

return handler.handleFetch({ event, request, fetch });
}`;

	return `${imports.join('\n')}\n${userHooksImport}\n\n${hookFunctions}\n\n${userHooksPassthrough}`;
}

function applyExperimentalConfig(options: OmniSvelteConfig) {
	const { kit = {}, ...svelteOptions } = options;
	type ExtendedKitConfig = KitConfig & {
		experimental?: { remoteFunctions?: boolean; [key: string]: unknown };
	};
	type ExtendedSvelteConfig = typeof svelteOptions & {
		compilerOptions?: {
			experimental?: { async?: boolean; [key: string]: unknown };
			[key: string]: unknown;
		};
	};

	const svelteKitConfig = kit as ExtendedKitConfig;
	if (svelteKitConfig.experimental?.remoteFunctions === false) {
		console.warn(
			'[omni-svelte] Warning: kit.experimental.remoteFunctions is explicitly set to false. Certain features like remote resources will not work.'
		);
	} else {
		svelteKitConfig.experimental = {
			...svelteKitConfig.experimental,
			remoteFunctions: true
		};
	}

	const svelteCompilerConfig = svelteOptions as ExtendedSvelteConfig;
	if (svelteCompilerConfig.compilerOptions?.experimental?.async === false) {
		console.warn(
			'[omni-svelte] Warning: compilerOptions.experimental.async is explicitly set to false. Certain features like remote resources may not work as intended.'
		);
	} else {
		svelteCompilerConfig.compilerOptions = {
			...(svelteCompilerConfig.compilerOptions || {}),
			experimental: {
				...(svelteCompilerConfig.compilerOptions?.experimental || {}),
				async: true
			}
		};
	}
	return { svelteKitConfig, svelteCompilerConfig };
}

/**
 * The full omni-svelte Vite plugin. Includes `sveltekit()` with experimental
 * remote functions enabled automatically, plus all omni-svelte features.
 *
 * This is the **recommended** entry point for most projects.
 *
 * ```ts
 * // vite.config.ts
 * import { omniSvelte } from 'omni-svelte/vite';
 *
 * export default defineConfig({
 *   plugins: [
 *     ...omniSvelte({
 *       database: { ... },
 *       schema: { ... },
 *       kit: { /* SvelteKit options *\/ }
 *     })
 *   ]
 * });
 * ```
 *
 * If you need to manage `sveltekit()` yourself, use the lower-level `omni()`
 * export instead.
 */
export function omniSvelte(options: OmniSvelteConfig = {} as OmniSvelteConfig) {
	const { database, schema, auth, naming, logging, cors, analytics, errorReporting, ...rest } =
		options;
	const omniConfig: OmniConfig = {
		database,
		schema,
		auth,
		naming,
		logging,
		cors,
		analytics,
		errorReporting
	};

	const { svelteKitConfig, svelteCompilerConfig } = applyExperimentalConfig(
		rest as OmniSvelteConfig
	);

	return [
		sveltekit({
			...svelteKitConfig,
			...svelteCompilerConfig
		}),
		...omni(omniConfig)
	];
}

// Export migrations functionality for manual use
export { runMigrations } from './migrations.js';

/**
 * Shared paths for files generated into the user's project.
 *
 * All paths are relative to the project root unless prefixed with `./` for use
 * as an import specifier or Drizzle Kit config path. Changing a generated
 * filename here updates every generator, Vite plugin, runtime helper, and CLI
 * check that reads or writes it.
 */
export const GENERATED_DIR = '.omni';

/** Extensionless auth schema module path (for generated imports). */
export const AUTH_SCHEMA_BASE = `${GENERATED_DIR}/auth-schema`;

/** Generated auth Drizzle schema file, relative to the project root. */
export const AUTH_SCHEMA_FILE = `${GENERATED_DIR}/auth-schema.ts`;

/** Import specifier for the generated auth Drizzle module (extensionless). */
export const AUTH_SCHEMA_IMPORT_SPECIFIER = `./${AUTH_SCHEMA_BASE}`;

/** Config specifier for the generated auth Drizzle file (used by drizzle.config.ts). */
export const AUTH_SCHEMA_CONFIG_SPECIFIER = `./${AUTH_SCHEMA_FILE}`;

/** Auth schema generation metadata file, relative to the project root. */
export const AUTH_SCHEMA_META_FILE = `${GENERATED_DIR}/auth-schema.meta.json`;

/** Ambient declarations for generated schemas, relative to the project root. */
export const SCHEMA_DTS_FILE = `${GENERATED_DIR}/schema.d.ts`;

/** Ambient declarations for the auth registry, relative to the project root. */
export const AUTH_REGISTRY_DTS_FILE = `${GENERATED_DIR}/auth-registry.d.ts`;

/** Default local SQLite database file. */
export const LOCAL_SQLITE_FILE = `./${GENERATED_DIR}/local.db`;

/** Default generated output paths. */
export const DEFAULT_DRIZZLE_SCHEMA_PATH = './src/lib/db/server/schema.ts';
export const DEFAULT_ZOD_PATH = './src/lib/validation.ts';
export const DEFAULT_MODEL_PATH = './src/lib/models/index.ts';
export const DEFAULT_TYPES_PATH = './src/lib/types/index.ts';
export const DEFAULT_GENERATED_DIR = './src/lib/generated';

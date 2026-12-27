import * as pg from 'drizzle-orm/pg-core';
import { and, eq, gt, gte, isNotNull, isNull, lt, lte, ne, or, sql, type SQL } from 'drizzle-orm';
import { existsSync } from 'node:fs';
import { relative, resolve, dirname } from 'node:path';
import type { Schema, FieldDefinition, GeneratedOutput } from '../types.js';
import type { IndexWhere, IndexWhereExpr, IndexWhereShorthand, IndexWhereValue } from '../where.js';
import { isIndexWhereExpr } from '../where.js';
import { PathResolver } from '../utils/path-resolver.js';
import {
	resolveReference,
	buildUserSchemaMap,
	isSystemRef,
	type ResolvedReference
} from '../auth-reference.js';
import { getAuthRegistry } from '../../runtime/auth/registry.js';
import { AuthDiagnostic } from '../../runtime/auth/diagnostics.js';
import { DEFAULT_NAMING, pluralize, toDbCasing, type ResolvedNamingConfig } from '../../naming.js';
import { AUTH_SCHEMA_BASE, AUTH_SCHEMA_FILE, AUTH_SCHEMA_IMPORT_SPECIFIER } from '../../paths.js';

const {
	pgTable,
	serial,
	text,
	varchar,
	decimal,
	integer,
	boolean,
	timestamp,
	json,
	jsonb,
	uuid,
	pgEnum,
	index,
	uniqueIndex
} = pg;

export function generateDrizzleSchema(
	schema: Schema,
	userSchemaByTable?: Map<string, { tableName: string; pk: ResolvedReference['pk'] }>
) {
	const columns: Record<string, any> = {};
	const enums: Record<string, any> = {};
	const schemaMap = userSchemaByTable || buildUserSchemaMap([schema]);

	// Generate enums first
	Object.entries(schema.fields).forEach(([fieldName, field]) => {
		if (field.type === 'enum' && field.values) {
			enums[`${fieldName}Enum`] = pgEnum(
				`${schema.name}_${fieldName}`,
				field.values as [string, ...string[]]
			);
		}
	});

	// Generate columns
	Object.entries(schema.fields).forEach(([fieldName, field]) => {
		if (field.computed) return; // Skip computed fields

		columns[fieldName] = generateColumn(fieldName, field, enums, schema.name, schemaMap);
	});

	const table = pgTable(schema.name, columns);

	// Generate indexes
	const indexes = generateIndexes(schema, table);

	return {
		table,
		enums,
		indexes,
		columns
	};
}

function generateColumn(
	fieldName: string,
	field: FieldDefinition,
	enums: Record<string, any>,
	tableName: string,
	userSchemaByTable?: Map<string, { tableName: string; pk: ResolvedReference['pk'] }>
) {
	let column: any;

	switch (field.type) {
		case 'serial':
			column = serial(fieldName);
			break;
		case 'string':
		case 'email':
		case 'password':
		case 'url':
		case 'slug':
			column = text(fieldName);
			if (field.length) column = varchar(fieldName, { length: field.length });
			break;
		case 'integer':
			column = integer(fieldName);
			break;
		case 'money':
			column = decimal(fieldName, { precision: 10, scale: 2 });
			break;
		case 'boolean':
			column = boolean(fieldName);
			break;
		case 'date':
			column = timestamp(fieldName);
			break;
		case 'timestamp':
		case 'datetime':
		case 'timestamptz':
			column = timestamp(fieldName, field.withTimezone ? { withTimezone: true } : undefined);
			break;
		case 'json':
		case 'array':
		case 'richtext':
			column = json(fieldName);
			break;
		case 'jsonb':
			column = jsonb(fieldName);
			break;
		case 'uuid':
			column = uuid(fieldName);
			break;
		case 'enum':
			const enumName = `${fieldName}Enum`;
			column = enums[enumName](fieldName);
			break;
		case 'files':
			column = json(fieldName); // Store as JSON array
			break;
		case 'reference':
			if (field.target) {
				try {
					const registry = getAuthRegistry();
					const reference = resolveReference(field.target, {
						registry,
						userSchemaByTable: userSchemaByTable || new Map(),
						where: `${tableName}.${fieldName}`
					});

					const pkType = reference.pk.type;
					let colFn: any = text;
					if (pkType === 'uuid') colFn = pg.uuid;
					else if (pkType === 'integer' || pkType === 'serial') colFn = integer;
					else if (pkType === 'bigint')
						colFn = (name: string) => pg.bigint(name, { mode: 'number' });

					column = colFn(fieldName);
					// Dynamic reference
					column = column.references(
						() =>
							(reference as any).schema?.drizzle?.table?.[reference.pk.property ?? 'id'] ??
							(reference as any).schema?.table?.[reference.pk.property ?? 'id']
					);
				} catch (e) {
					if (e instanceof AuthDiagnostic && e.code !== 'AUTH002') {
						throw e;
					}
					const isAuth =
						(field.target as any)?.kind === 'system' ||
						(typeof (field.target as any)?.resolve === 'function' &&
							(field.target as any).resolve()?.__omniSystem) ||
						(typeof field.target === 'function' &&
							(() => {
								try {
									return isSystemRef((field.target as any)());
								} catch {
									return false;
								}
							})());
					column = isAuth ? text(fieldName) : integer(fieldName);
				}
			} else {
				column = integer(fieldName);
			}
			break;
		default:
			column = varchar(fieldName, { length: 255 });
	}

	// Apply constraints
	if (field.primary) {
		column = column.primaryKey();
	}
	if (field.unique) {
		column = column.unique();
	}
	if (field.required && !field.primary) {
		column = column.notNull();
	}
	if (field.defaultRandom) {
		column = column.defaultRandom();
	} else if (field.default !== undefined) {
		column = column.default(field.default);
	}

	return column;
}

function indexColumn(table: any, field: string) {
	const column = table[field];
	if (!column) {
		throw new Error(`Index references unknown field '${field}'`);
	}
	return column;
}

function compileRuntimeIndexWhereExpr(expr: IndexWhereExpr, table: any): SQL {
	switch (expr.$op) {
		case 'isNull':
			return isNull(indexColumn(table, expr.field));
		case 'isNotNull':
			return isNotNull(indexColumn(table, expr.field));
		case 'eq':
			return eq(indexColumn(table, expr.field), expr.value as IndexWhereValue);
		case 'ne':
			return ne(indexColumn(table, expr.field), expr.value as IndexWhereValue);
		case 'gt':
			return gt(indexColumn(table, expr.field), expr.value as IndexWhereValue);
		case 'gte':
			return gte(indexColumn(table, expr.field), expr.value as IndexWhereValue);
		case 'lt':
			return lt(indexColumn(table, expr.field), expr.value as IndexWhereValue);
		case 'lte':
			return lte(indexColumn(table, expr.field), expr.value as IndexWhereValue);
		case 'and':
			return and(...expr.args.map((arg) => compileRuntimeIndexWhereExpr(arg, table)));
		case 'or':
			return or(...expr.args.map((arg) => compileRuntimeIndexWhereExpr(arg, table)));
		default:
			throw new Error(`Unknown index where operator: ${(expr as any).$op}`);
	}
}

function compileRuntimeIndexWhere(where: IndexWhere, table: any): SQL {
	if (typeof where === 'string') {
		// Escape hatch: raw SQL is emitted verbatim.
		return sql.raw(where);
	}
	if (isIndexWhereExpr(where)) {
		return compileRuntimeIndexWhereExpr(where, table);
	}

	const entries = Object.entries(where as IndexWhereShorthand);
	if (entries.length === 0) {
		throw new Error('Index where object must have at least one field');
	}
	const parts = entries.map(([field, value]) =>
		value === null
			? isNull(indexColumn(table, field))
			: eq(indexColumn(table, field), value as IndexWhereValue)
	);
	return parts.length === 1 ? parts[0] : and(...parts);
}

function buildRuntimeIndex(schema: Schema, index: any, table: any) {
	const fields: string[] =
		typeof index === 'string' ? [index] : Array.isArray(index) ? index : index.fields;
	const columns = fields.map((field) => indexColumn(table, field));
	const advanced = typeof index === 'object' && !Array.isArray(index) ? index : undefined;
	const name = advanced?.name || `${schema.name}_${fields.join('_')}_idx`;
	const builder = advanced?.unique ? pg.uniqueIndex(name) : pg.index(name);
	const where = advanced?.where ? compileRuntimeIndexWhere(advanced.where, table) : undefined;
	const indexBuilder = advanced?.type
		? builder.using(advanced.type as any, ...columns)
		: builder.on(...columns);

	return where ? indexBuilder.where(where).build(table) : indexBuilder.build(table);
}

function generateIndexes(schema: Schema, table: any) {
	return (schema.config.indexes ?? []).map((index) => buildRuntimeIndex(schema, index, table));
}

//We could potentially generate the file
export class DrizzleGenerator {
	constructor(
		private schema: Schema,
		private databaseType: string = 'pg',
		private userSchemaByTable: Map<
			string,
			{ tableName: string; pk: ResolvedReference['pk'] }
		> = new Map(),
		private naming: ResolvedNamingConfig = DEFAULT_NAMING
	) {}

	/** SQL table name after applying configured DB casing, plurality, and entity override. */
	private dbTableName(): string {
		const override = this.naming.entities?.[this.schema.name]?.table;
		if (override) return override;
		const base = this.naming.db.usePlural ? pluralize(this.schema.name) : this.schema.name;
		return toDbCasing(base, this.naming.db.casing);
	}

	/** SQL column name after applying configured DB casing and entity override. */
	private dbColumnName(name: string): string {
		const override = this.naming.entities?.[`${this.schema.name}.${name}`]?.column;
		if (override) return override;
		return toDbCasing(name, this.naming.db.casing);
	}

	/** Drizzle v1 casing table builder; dialect-specific plain `*Table` when the table name is explicitly overridden. */
	private tableBuilder(): string {
		if (this.naming.entities?.[this.schema.name]?.table) {
			if (this.databaseType === 'mysql') return 'mysqlTable';
			if (this.databaseType === 'sqlite') return 'sqliteTable';
			return 'pgTable';
		}
		return this.naming.db.casing === 'camelCase' ? 'camelCase.table' : 'snakeCase.table';
	}

	private resolveTargetName(targetFn?: () => any): string {
		if (!targetFn) return 'unknown';
		try {
			const r = targetFn();
			if (r && typeof r === 'object') {
				if ((r as any).__omniSystem && (r as any).key) {
					const reg = getAuthRegistry();
					const entry = reg?.schemas.get(String((r as any).key));
					return entry?.exportName ?? String((r as any).key);
				}
				if ((r as any).tableName) return String((r as any).tableName);
				if ((r as any).name) return String((r as any).name);
			}
			return 'unknown';
		} catch {
			return 'unknown';
		}
	}

	generate(outputPath?: string): string {
		const referencedAuthTables = new Set<string>();
		const registry = getAuthRegistry();
		Object.entries(this.schema.fields).forEach(([fieldName, field]) => {
			if (field.type === 'reference' && field.target) {
				try {
					const ref = resolveReference(field.target, {
						registry,
						userSchemaByTable: this.userSchemaByTable,
						where: `${this.schema.name}.${fieldName}`
					});
					if (ref.kind === 'system') {
						referencedAuthTables.add(ref.exportName);
					}
				} catch {}
			}
		});
		if (this.schema.relations) {
			Object.values(this.schema.relations).forEach((rel: any) => {
				try {
					const t = typeof rel.target === 'function' ? rel.target() : null;
					if (t && typeof t === 'object' && (t as any).__omniSystem && (t as any).key) {
						const entry = registry?.schemas.get(String((t as any).key));
						referencedAuthTables.add(entry?.exportName ?? String((t as any).key));
					}
				} catch {}
			});
		}

		let authImports = '';
		if (referencedAuthTables.size > 0) {
			let relPath = AUTH_SCHEMA_IMPORT_SPECIFIER;
			if (outputPath) {
				const outputDir = dirname(resolve(process.cwd(), outputPath));
				const authSchemaPath = resolve(process.cwd(), AUTH_SCHEMA_BASE);
				relPath = relative(outputDir, authSchemaPath).replace(/\\/g, '/');
				if (!relPath.startsWith('.')) relPath = `./${relPath}`;
			}
			const namedImports = Array.from(referencedAuthTables).sort().join(', ');
			authImports = `import { ${namedImports} } from '${relPath}';`;
		}

		const relationsBlock = this.generateRelations();

		let relativeImports = '';
		if (relationsBlock) {
			const targetTables = new Set<string>();
			for (const rel of Object.values(this.schema.relations || {})) {
				const t = this.resolveTargetName(rel.target);
				if (t && t !== 'unknown' && !referencedAuthTables.has(t)) {
					targetTables.add(t);
				}
			}
			targetTables.delete(this.schema.name); // don't import self

			if (targetTables.size > 0) {
				relativeImports = `// TODO: replace relative cross-schema imports with virtual module imports\n`;
				relativeImports += Array.from(targetTables)
					.map((t) => `import { ${t} } from './${t}';`)
					.join('\n');
			}
			relativeImports += `\nimport { defineRelationsPart } from 'omni-svelte/drizzle/${this.databaseType}';`;
		}

		return [
			authImports,
			this.generateImports(),
			relativeImports,
			this.generateTableDefinition(),
			relationsBlock,
			this.generateExports()
		]
			.filter(Boolean)
			.join('\n\n');
	}

	/**
	 * Returns the `defineRelationsPart(...)` export block for this schema.
	 * Imports are NOT included here — callers (generateFiles) prepend them.
	 */
	generateRelations(): string {
		const internal = this.generateRelationsInternal();
		return internal
			? `export const ${this.schema.name}Relations = defineRelationsPart({ ${this.schema.name} }, (r) => ({\n  ${this.schema.name}: {\n${internal}\n  }\n}));`
			: '';
	}

	generateRelationsInternal(): string {
		if (!this.schema.relations || Object.keys(this.schema.relations).length === 0) {
			return '';
		}

		const tableName = this.schema.name;
		const lines: string[] = [];

		for (const [key, rel] of Object.entries(this.schema.relations)) {
			const targetTable = this.resolveTargetName(rel.target);

			if (rel.kind === 'belongsTo') {
				// FK sits on this table; convention: `${key}Id` unless overridden via `via`
				const localKey = rel.options?.via ?? `${key}Id`;
				lines.push(`    ${key}: r.one.${targetTable}({`);
				lines.push(`      from: r.${tableName}.${localKey},`);
				// TODO: dynamically look up target primary key instead of hardcoding .id
				lines.push(`      to: r.${targetTable}.id,`);
				lines.push(`    }),`);
			} else if (rel.kind === 'hasMany') {
				// Drizzle infers FK direction from the corresponding belongsTo on the target
				lines.push(`    ${key}: r.many.${targetTable}(),`);
			} else if (rel.kind === 'hasOne') {
				// FK sits on the target table; convention: `${tableName}Id`
				const fkOnTarget = rel.options?.via ?? `${tableName}Id`;
				lines.push(`    ${key}: r.one.${targetTable}({`);
				lines.push(`      from: r.${targetTable}.${fkOnTarget},`);
				// TODO: dynamically look up target primary key instead of hardcoding .id
				lines.push(`      to: r.${tableName}.id,`);
				lines.push(`    }),`);
			} else if (rel.kind === 'manyToMany') {
				const pivotTable = this.resolveTargetName(rel.options?.through);
				const fromFk = rel.options?.sourceKey ?? rel.options?.fromKey ?? `${tableName}Id`;
				const toFk = rel.options?.targetKey ?? rel.options?.toKey ?? `${targetTable}Id`;
				lines.push(`    ${key}: r.many.${targetTable}({`);
				lines.push(`      from: r.${tableName}.id.through(r.${pivotTable}.${fromFk}),`);
				lines.push(`      to: r.${targetTable}.id.through(r.${pivotTable}.${toFk}),`);
				lines.push(`    }),`);
			} else if (rel.kind === 'morphTo' || rel.kind === 'morphMany') {
				// Polymorphic relations are not yet supported in Drizzle 1.0 generation.
				// Define them manually using `defineRelations` in your schema file.
				lines.push(
					`    // TODO: ${key} (${rel.kind}) — polymorphic relations must be defined manually`
				);
			}
		}

		return lines.join('\n');
	}

	// New method for multiple schemas with output config
	async generateFiles(schemas: Schema[], outputConfig: any): Promise<GeneratedOutput[]> {
		const outputs: GeneratedOutput[] = [];
		const naming: ResolvedNamingConfig = outputConfig.naming ?? this.naming;

		const pathResolver = new PathResolver({
			drizzle: outputConfig,
			zod: outputConfig.zod || {
				path: './src/lib/validation',
				format: 'single-file'
			},
			model: outputConfig.model || {
				path: './src/lib/models',
				format: 'per-schema'
			}
		});

		if (outputConfig.format === 'single-file') {
			// Generate single file with all schemas
			const allImports = new Set<string>();
			const allSchemas: string[] = [];
			const allTypes: string[] = [];
			const allRelations: string[] = [];
			let hasRelations = false;

			// Prepare userSchemaByTable for PK and reference resolution
			const userSchemaByTable = buildUserSchemaMap(schemas);

			// Collect all necessary pg-core imports and detect relations
			schemas.forEach((schema) => {
				const generator = new DrizzleGenerator(
					schema,
					outputConfig.databaseType,
					userSchemaByTable,
					naming
				);
				const imports = generator.generateImports();
				const importMatch = imports.match(/import\s*\{\s*([^}]+)\s*\}/);
				if (importMatch) {
					importMatch[1]
						.split(',')
						.map((t) => t.trim())
						.forEach((type) => allImports.add(type));
				}
				if (schema.relations && Object.keys(schema.relations).length > 0) {
					hasRelations = true;
				}
			});

			// Generate content for each schema
			schemas.forEach((schema) => {
				const generator = new DrizzleGenerator(
					schema,
					outputConfig.databaseType,
					userSchemaByTable,
					naming
				);
				allSchemas.push(generator.generateTableDefinition());
				allTypes.push(generator.generateExports());
				const rel = generator.generateRelationsInternal();
				if (rel) allRelations.push(`  ${schema.name}: {\n${rel}\n  }`);
			});

			// Check if any schema references auth tables (via fields or relations)
			const referencedAuthTables = new Set<string>();
			const registry = getAuthRegistry();
			schemas.forEach((schema) => {
				Object.entries(schema.fields).forEach(([fieldName, field]) => {
					if (field.type === 'reference' && field.target) {
						try {
							const ref = resolveReference(field.target, {
								registry,
								userSchemaByTable,
								where: `${schema.name}.${fieldName}`
							});
							if (ref.kind === 'system') {
								referencedAuthTables.add(ref.exportName);
							}
						} catch {}
					}
				});
				if (schema.relations) {
					Object.values(schema.relations).forEach((rel: any) => {
						try {
							const t = typeof rel.target === 'function' ? rel.target() : null;
							if (t && typeof t === 'object' && (t as any).__omniSystem && (t as any).key) {
								const entry = registry?.schemas.get(String((t as any).key));
								referencedAuthTables.add(entry?.exportName ?? String((t as any).key));
							}
						} catch {}
					});
				}
			});

			const dbType = outputConfig.databaseType || 'pg';
			const drizzleOrmImport = hasRelations
				? `\nimport { defineRelations } from 'omni-svelte/drizzle/${this.databaseType}';`
				: '';

			const allRelationTables = [
				...schemas.map((s) => s.name),
				...Array.from(referencedAuthTables)
			].join(', ');
			const relationsBlock = hasRelations
				? `\nexport const schemaRelations = defineRelations({ ${allRelationTables} }, (r) => ({\n${allRelations.join(',\n')}\n}));\n`
				: '';

			let authImports = '';
			if (outputConfig.path && existsSync(resolve(process.cwd(), AUTH_SCHEMA_FILE))) {
				// Auth tables live in the generated auth schema. Re-export them from the
				// single-file schema so models, `$schema`, and app types can import auth
				// tables from one place; `drizzle.config.ts` omits the auth schema file
				// from its schema array when this re-export is present (no duplicates).
				const outputPath = outputConfig.path;
				const outputDir = dirname(resolve(process.cwd(), outputPath));
				const authSchemaPath = resolve(process.cwd(), AUTH_SCHEMA_BASE);
				let relPath = relative(outputDir, authSchemaPath).replace(/\\/g, '/');
				if (!relPath.startsWith('.')) relPath = `./${relPath}`;

				authImports = `export * from '${relPath}';\n`;
				if (referencedAuthTables.size > 0) {
					const namedImports = Array.from(referencedAuthTables).sort().join(', ');
					authImports += `import { ${namedImports} } from '${relPath}';\n`;
				}
				authImports += '\n';
			}

			const content = `// Auto-generated by omni-svelte

${authImports}import { ${Array.from(allImports).join(', ')} } from 'omni-svelte/drizzle/${dbType}';${drizzleOrmImport}

${allSchemas.join('\n\n')}
${relationsBlock}
${allTypes.join('\n\n')}`;

			outputs.push({
				type: 'drizzle',
				path: outputConfig.path,
				content
			});
		} else {
			const userSchemaByTable = buildUserSchemaMap(schemas);
			// Generate per-schema files
			for (const schema of schemas) {
				const generator = new DrizzleGenerator(
					schema,
					outputConfig.databaseType,
					userSchemaByTable,
					naming
				);
				const filePath = pathResolver.getOutputPath('drizzle', schema.name);
				const content = generator.generate(filePath);

				outputs.push({
					type: 'drizzle',
					path: filePath,
					content
				});
			}
		}

		return outputs;
	}

	private generateImports(): string {
		const types = new Set<string>();

		Object.entries(this.schema.fields).forEach(([fieldName, field]) => {
			switch (field.type) {
				case 'string':
				case 'email':
				case 'password':
				case 'url':
				case 'slug':
					types.add('text');
					if (field.length) types.add('varchar');
					break;
				case 'integer':
					types.add('integer');
					break;
				case 'serial':
					types.add('serial');
					break;
				case 'boolean':
					types.add('boolean');
					break;
				case 'date':
				case 'timestamp':
				case 'datetime':
				case 'timestamptz':
					types.add('timestamp');
					break;
				case 'json':
				case 'richtext':
				case 'array':
					types.add('json');
					break;
				case 'jsonb':
					types.add('jsonb');
					break;
				case 'uuid':
					types.add('uuid');
					break;
				case 'money':
					types.add('decimal');
					break;
				case 'reference':
					if (field.target) {
						try {
							const registry = getAuthRegistry();
							const ref = resolveReference(field.target, {
								registry,
								userSchemaByTable: this.userSchemaByTable,
								where: `${this.schema.name}.${fieldName}`
							});
							const pkType = ref.pk.type;

							if (pkType === 'text') {
								if (this.databaseType === 'mysql') types.add('varchar');
								else types.add('text');
							} else if (pkType === 'uuid') {
								if (this.databaseType === 'pg') types.add('uuid');
								else if (this.databaseType === 'mysql') types.add('varchar');
								else types.add('text');
							} else if (pkType === 'integer' || pkType === 'serial') {
								if (this.databaseType === 'mysql') types.add('int');
								else types.add('integer');
							} else if (pkType === 'bigint') {
								if (this.databaseType === 'sqlite') types.add('integer');
								else types.add('bigint');
							} else {
								types.add('text');
							}
						} catch {
							types.add('integer');
						}
					} else {
						types.add('integer');
					}
					break;
				default:
					if (field.type.startsWith('enum:')) {
						types.add('pgEnum');
					}
			}
		});

		if (this.schema.config?.timestamps !== false) {
			types.add('timestamp');
		}

		types.add(this.tableBuilder().split('.')[0]);
		if (this.schema.config?.indexes?.length) {
			types.add('index');
			types.add('uniqueIndex');
			for (const index of this.schema.config.indexes) {
				if (typeof index !== 'object' || Array.isArray(index) || !(index as any).where) continue;
				for (const helper of collectIndexWhereHelpers((index as any).where)) {
					types.add(helper);
				}
			}
		}

		return `import { ${Array.from(types).join(', ')} } from 'omni-svelte/drizzle/${this.databaseType}';`;
	}

	private generateTableDefinition(): string {
		const tableName = this.schema.name;
		const dbTableName = this.dbTableName();
		const columns = Object.entries(this.schema.fields)
			.filter(([_, field]) => !field.get && !field.computed) // Exclude computed fields
			.map(([name, field]) => this.generateColumnDefinition(name, field))
			.join(',\n  ');

		let timestampColumns = '';
		if (this.schema.config?.timestamps !== false) {
			const physicalFields = Object.entries(this.schema.fields).filter(
				([_, f]) => !f.get && !f.computed
			);
			const hasCreatedAt = physicalFields.some(
				([name]) => name === 'createdAt' || name === 'created_at'
			);
			const hasUpdatedAt = physicalFields.some(
				([name]) => name === 'updatedAt' || name === 'updated_at'
			);
			if (!hasCreatedAt) {
				timestampColumns += `,
  createdAt: timestamp('${this.dbColumnName('createdAt')}').defaultNow().notNull()`;
			}
			if (!hasUpdatedAt) {
				timestampColumns += `,
  updatedAt: timestamp('${this.dbColumnName('updatedAt')}').defaultNow().notNull()`;
			}
		}

		if (this.schema.config?.softDeletes) {
			timestampColumns += `,
  deletedAt: timestamp('${this.dbColumnName('deletedAt')}')`;
		}

		let inlineIndexes = '';
		if (this.schema.config?.indexes?.length) {
			const indexDefs = this.schema.config.indexes.map((index) => {
				let indexFields: string[];
				let isUnique = false;
				let customName: string | undefined;
				let where: IndexWhere | undefined;

				if (typeof index === 'string') {
					indexFields = [index];
				} else if (Array.isArray(index)) {
					indexFields = index;
				} else {
					indexFields = index.fields;
					isUnique = index.unique === true;
					customName = index.name;
					where = index.where;
				}

				const indexName =
					customName ||
					`${dbTableName}_${indexFields.map((f) => this.dbColumnName(f)).join('_')}_idx`;
				const fields = indexFields.map((field) => `t.${field}`).join(', ');
				const whereClause = where ? `.where(${compileIndexWhere(where)})` : '';

				if (isUnique) {
					return `    uniqueIndex('${indexName}').on(${fields})${whereClause}`;
				} else {
					return `    index('${indexName}').on(${fields})${whereClause}`;
				}
			});

			inlineIndexes = `, (t) => [\n${indexDefs.join(',\n')}\n  ]`;
		}

		return `export const ${tableName} = ${this.tableBuilder()}('${dbTableName}', {
  ${columns}${timestampColumns}
}${inlineIndexes});`;
	}

	private generateColumnDefinition(name: string, field: FieldDefinition): string {
		const dbName = this.dbColumnName(name);
		let columnDef = '';

		switch (field.type) {
			case 'string':
			case 'email':
			case 'password':
			case 'url':
			case 'slug':
				columnDef = `text('${dbName}')`;
				if (field.length) columnDef = `varchar('${dbName}', { length: ${field.length} })`;
				break;
			case 'integer':
				columnDef = `integer('${dbName}')`;
				break;
			case 'serial':
				columnDef = `serial('${dbName}')`;
				break;
			case 'boolean':
				columnDef = `boolean('${dbName}')`;
				break;
			case 'timestamptz':
				columnDef = `timestamp('${dbName}', { withTimezone: true })`;
				break;
			case 'date':
			case 'timestamp':
			case 'datetime':
				columnDef = field.withTimezone
					? `timestamp('${dbName}', { withTimezone: true })`
					: `timestamp('${dbName}')`;
				break;
			case 'jsonb':
				columnDef = `jsonb('${dbName}')`;
				break;
			case 'uuid':
				columnDef = `uuid('${dbName}')`;
				break;
			case 'json':
			case 'richtext':
				columnDef = `text('${dbName}')`; // Store richtext as text
				break;
			case 'money':
				columnDef = `decimal('${dbName}', { precision: 10, scale: 2 })`;
				break;
			case 'reference':
				if (field.target) {
					try {
						const registry = getAuthRegistry();
						const ref = resolveReference(field.target, {
							registry,
							userSchemaByTable: this.userSchemaByTable,
							where: `${this.schema.name}.${name}`
						});

						if (field.unsigned && ref.pk.type !== 'integer' && ref.pk.type !== 'serial') {
							throw new AuthDiagnostic(
								'AUTH007',
								`Cannot apply .unsigned() to reference ${this.schema.name}.${name} with non-integer PK type ${ref.pk.type}.`
							);
						}

						columnDef = this.generateRefColumnDef(ref.pk.type, dbName);
						columnDef += `.references(() => ${ref.exportName}.${ref.pk.property})`;
					} catch (e) {
						if (e instanceof AuthDiagnostic) throw e;
						columnDef = `integer('${dbName}').references(() => /* targetSchema */ id)`;
					}
				} else {
					columnDef = `integer('${dbName}')`;
				}
				break;
			default:
				if (field.type.startsWith('enum:')) {
					const enumValues = field.type.split(':')[1].split(',');
					columnDef = `${name}Enum('${dbName}')`;
				} else {
					columnDef = `text('${dbName}')`;
				}
		}

		// Add constraints
		if (field.primary) columnDef += '.primaryKey()';
		if (field.required && !field.primary) columnDef += '.notNull()';
		if (field.unique) columnDef += '.unique()';
		if (field.defaultRandom) {
			columnDef += '.defaultRandom()';
		} else if (field.default !== undefined) {
			const d = field.default;
			if (d === null) {
				columnDef += `.default(null)`;
			} else if (typeof d === 'object') {
				// Object/array default — store serialised JSON as a string
				columnDef += `.default('${JSON.stringify(d)}')`;
			} else if (typeof d === 'string') {
				// If the string already looks like serialised JSON, don't double-wrap it
				const trimmed = d.trim();
				const isJsonLiteral =
					(trimmed.startsWith('{') && trimmed.endsWith('}')) ||
					(trimmed.startsWith('[') && trimmed.endsWith(']'));
				if (isJsonLiteral) {
					columnDef += `.default(${JSON.stringify(trimmed)})`;
				} else {
					columnDef += `.default(${JSON.stringify(d)})`;
				}
			} else {
				// boolean / number — emit the raw value
				columnDef += `.default(${d})`;
			}
		}

		return `${name}: ${columnDef}`;
	}

	private generateRefColumnDef(type: string, name: string): string {
		let columnDef = '';

		switch (type) {
			case 'text':
				columnDef = `text('${name}')`;

				if (this.databaseType === 'mysql') columnDef = `varchar('${name}', { length: 255 })`; // handle mysql case

				break;

			case 'uuid':
				if (this.databaseType === 'pg') columnDef = `uuid('${name}')`;
				else if (this.databaseType === 'mysql') columnDef = `varchar('${name}', { length: 36 })`;
				else if (this.databaseType === 'sqlite') columnDef = `text('${name}')`;

				break;

			case 'integer':
			case 'serial':
				columnDef = `integer('${name}')`;
				if (this.databaseType === 'mysql') columnDef = `int('${name}')`;

				break;

			case 'bigint':
				columnDef = `bigint('${name}', { mode: 'number' })`;

				if (this.databaseType === 'sqlite') columnDef = `integer('${name}')`;

				break;

			default:
				columnDef = `text('${name}')`;
				break;
		}

		return columnDef;
	}

	private generateExports(): string {
		return `export type ${this.capitalize(this.schema.name)} = typeof ${this.schema.name}.$inferSelect;\nexport type New${this.capitalize(this.schema.name)} = typeof ${this.schema.name}.$inferInsert;`;
	}

	private capitalize(str: string): string {
		return str.charAt(0).toUpperCase() + str.slice(1);
	}
}

function escapeSqlString(value: string): string {
	return value.replace(/\\/g, '\\\\').replace(/`/g, '\\`').replace(/\$\{/g, '\\${');
}

function escapeJsString(value: string): string {
	return "'" + value.replace(/\\/g, '\\\\').replace(/'/g, "\\'") + "'";
}

function literal(value: IndexWhereValue): string {
	if (value === null) return 'null';
	if (typeof value === 'string') return escapeJsString(value);
	if (typeof value === 'boolean' || typeof value === 'number') return String(value);
	return escapeJsString(String(value));
}

function compileIndexWhereExpr(expr: IndexWhereExpr): string {
	switch (expr.$op) {
		case 'isNull':
			return `isNull(t.${expr.field})`;
		case 'isNotNull':
			return `isNotNull(t.${expr.field})`;
		case 'eq':
			return `eq(t.${expr.field}, ${literal(expr.value)})`;
		case 'ne':
			return `ne(t.${expr.field}, ${literal(expr.value)})`;
		case 'gt':
			return `gt(t.${expr.field}, ${literal(expr.value)})`;
		case 'gte':
			return `gte(t.${expr.field}, ${literal(expr.value)})`;
		case 'lt':
			return `lt(t.${expr.field}, ${literal(expr.value)})`;
		case 'lte':
			return `lte(t.${expr.field}, ${literal(expr.value)})`;
		case 'and':
			return `and(${expr.args.map(compileIndexWhereExpr).join(', ')})`;
		case 'or':
			return `or(${expr.args.map(compileIndexWhereExpr).join(', ')})`;
		default:
			throw new Error(`Unknown index where operator: ${(expr as any).$op}`);
	}
}

function compileIndexWhere(where: IndexWhere): string {
	if (typeof where === 'string') {
		return 'sql`' + escapeSqlString(where) + '`';
	}
	if (isIndexWhereExpr(where)) {
		return compileIndexWhereExpr(where);
	}
	const entries = Object.entries(where as IndexWhereShorthand);
	if (entries.length === 0) {
		throw new Error('Index where object must have at least one field');
	}
	const parts = entries.map(([field, value]) =>
		value === null ? `isNull(t.${field})` : `eq(t.${field}, ${literal(value)})`
	);
	return parts.length === 1 ? parts[0] : `and(${parts.join(', ')})`;
}

function collectIndexWhereHelpers(where: IndexWhere): string[] {
	if (typeof where === 'string') return ['sql'];
	if (isIndexWhereExpr(where)) return collectExprHelpers(where);
	const entries = Object.entries(where as IndexWhereShorthand);
	const helpers = new Set<string>();
	for (const [, value] of entries) helpers.add(value === null ? 'isNull' : 'eq');
	if (entries.length > 1) helpers.add('and');
	return [...helpers];
}

function collectExprHelpers(expr: IndexWhereExpr): string[] {
	const helpers = new Set<string>([expr.$op]);
	if (expr.$op === 'and' || expr.$op === 'or') {
		for (const child of expr.args) for (const h of collectExprHelpers(child)) helpers.add(h);
	}
	return [...helpers];
}

import { z } from 'zod';
import * as v from 'valibot';
import type { Schema, FieldDefinition, GeneratedOutput } from '../types.js';
import type { ValidationLibrary } from '../../validation/index.js';
import { PathResolver } from '../utils/path-resolver.js';
import {
	resolveReference,
	buildUserSchemaMap,
	isSystemRef,
	type ResolvedReference
} from '../auth-reference.js';
import { getAuthRegistry } from '../../runtime/auth/registry.js';
import { AuthDiagnostic } from '../../runtime/auth/diagnostics.js';

export function generateZodSchemas(
	schema: Schema,
	userSchemaByTable?: Map<string, { tableName: string; pk: ResolvedReference['pk'] }>
) {
	const schemaMap = userSchemaByTable || buildUserSchemaMap([schema]);
	const createSchema = generateCreateSchema(schema, schemaMap);
	const updateSchema = generateUpdateSchema(schema, createSchema);

	return {
		create: createSchema,
		update: updateSchema,
		base: createSchema
	};
}

/** Runtime Valibot schemas equivalent to `generateZodSchemas`. */
export function generateValibotSchemas(
	schema: Schema,
	userSchemaByTable?: Map<string, { tableName: string; pk: ResolvedReference['pk'] }>
) {
	const schemaMap = userSchemaByTable || buildUserSchemaMap([schema]);
	const createSchema = generateValibotCreateSchema(schema, schemaMap);
	const updateSchema = generateValibotUpdateSchema(schema, createSchema);

	return {
		create: createSchema,
		update: updateSchema,
		base: createSchema
	};
}

/** Generate runtime validation objects for the configured library. */
export function generateValidationSchemas(
	schema: Schema,
	library: ValidationLibrary = 'zod',
	userSchemaByTable?: Map<string, { tableName: string; pk: ResolvedReference['pk'] }>
) {
	return library === 'valibot'
		? generateValibotSchemas(schema, userSchemaByTable)
		: generateZodSchemas(schema, userSchemaByTable);
}

function generateCreateSchema(
	schema: Schema,
	userSchemaByTable?: Map<string, { tableName: string; pk: ResolvedReference['pk'] }>
) {
	const shape: Record<string, z.ZodTypeAny> = {};

	Object.entries(schema.fields).forEach(([fieldName, field]) => {
		if (field.computed) return; // Skip computed fields
		if (field.isAuthField) return; // Skip auth-managed fields - validation handled by auth system
		if (field.primary) return; // Skip primary key fields

		const zodField = generateZodField(field, userSchemaByTable);
		if (zodField) {
			shape[fieldName] = zodField;
		}
	});

	return z.object(shape);
}

function generateUpdateSchema(schema: Schema, createSchema: z.ZodObject<any>) {
	// Base update schema as partial of create schema
	let updateShape: z.ZodTypeAny = createSchema.partial();

	// Remove fields that shouldn't be updated
	const excludeFromUpdate = ['id', 'created_at'];
	if (schema.config.timestamps) {
		excludeFromUpdate.push('updated_at');
	}

	// Apply onUpdate validation rules
	if (schema.config.validation?.onUpdate) {
		const requiredFields = schema.config.validation.onUpdate;
		const shape: Record<string, z.ZodTypeAny> = {};

		Object.entries(schema.fields).forEach(([fieldName, field]) => {
			if (excludeFromUpdate.includes(fieldName) || field.computed) return;
			if (field.isAuthField) return; // Skip auth-managed fields - validation handled by auth system

			const zodField = generateZodField(field);
			if (zodField) {
				shape[fieldName] = requiredFields.includes(fieldName) ? zodField : zodField.optional();
			}
		});

		updateShape = z.object(shape);
	}

	return updateShape;
}

function generateZodField(
	field: FieldDefinition,
	userSchemaByTable?: Map<string, { tableName: string; pk: ResolvedReference['pk'] }>
): z.ZodTypeAny | null {
	let zodField: z.ZodTypeAny;

	switch (field.type) {
		case 'string':
		case 'slug':
			zodField = z.string();
			break;
		case 'email':
			zodField = z.email();
			break;
		case 'password':
			zodField = z.string();
			if (field.validation?.min) {
				zodField = (zodField as z.ZodString).min(field.validation.min as number);
			}
			if (field.validation?.requireUppercase) {
				zodField = (zodField as z.ZodString).regex(/[A-Z]/, 'Must contain uppercase letter');
			}
			if (field.validation?.requireNumbers) {
				zodField = (zodField as z.ZodString).regex(/\d/, 'Must contain number');
			}
			break;
		case 'url':
			zodField = z.string().url();
			break;
		case 'reference':
			if (field.target) {
				try {
					const registry = getAuthRegistry();
					const ref = resolveReference(field.target, {
						registry,
						userSchemaByTable: userSchemaByTable || new Map(),
						where: `field.reference`
					});
					if (ref.pk.type === 'text') {
						zodField = z.string();
					} else if (ref.pk.type === 'uuid') {
						zodField = z.string().uuid();
					} else {
						zodField = z.number().int();
						if (field.unsigned) zodField = (zodField as z.ZodNumber).min(0);
					}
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
					if (isAuth) {
						zodField = z.string();
					} else {
						zodField = z.number().int();
						if (field.unsigned) zodField = (zodField as z.ZodNumber).min(0);
					}
				}
			} else {
				zodField = z.number().int();
				if (field.unsigned) zodField = (zodField as z.ZodNumber).min(0);
			}
			break;
		case 'integer':
		case 'serial':
		case 'money':
			zodField = z.number().int();
			if (field.unsigned) {
				zodField = (zodField as z.ZodNumber).min(0);
			}
			break;
		case 'boolean':
			zodField = z.boolean();
			break;
		case 'date':
		case 'timestamp':
		case 'timestamptz':
		case 'datetime':
			zodField = z.date();
			if (field.validation?.min) {
				const minDate =
					field.validation.min === 'today' ? new Date() : new Date(field.validation.min as string);
				zodField = (zodField as z.ZodDate).min(minDate);
			}
			if (field.validation?.max) {
				const maxDate =
					field.validation.max === 'today' ? new Date() : new Date(field.validation.max as string);
				zodField = (zodField as z.ZodDate).max(maxDate);
			}
			break;
		case 'json':
		case 'jsonb':
			zodField = z.object({});
			if (field.validation) {
				zodField = generateNestedValidation(field.validation);
			}
			break;
		case 'uuid':
			zodField = z.string().uuid();
			break;
		case 'enum':
			if (field.values) {
				zodField = z.enum(field.values as [string, ...string[]]);
			} else {
				zodField = z.string();
			}
			break;
		case 'array':
			zodField = z.array(z.any());
			break;
		case 'files':
			zodField = z.array(z.string().url());
			break;
		case 'richtext':
			zodField = z.string();
			break;
		default:
			zodField = z.string();
	}

	// Apply general validation rules
	if (field.validation?.min && ['string', 'email', 'password'].includes(field.type)) {
		zodField = (zodField as z.ZodString).min(
			field.validation.min as number,
			field.validation.message
		);
	}
	if (field.validation?.max && ['string', 'email', 'password'].includes(field.type)) {
		zodField = (zodField as z.ZodString).max(
			field.validation.max as number,
			field.validation.message
		);
	}

	// Handle optional fields
	if (field.optional || field.default !== undefined) {
		zodField = zodField.optional();
	}

	return zodField;
}

function generateNestedValidation(validation: any): z.ZodTypeAny {
	const shape: Record<string, z.ZodTypeAny> = {};

	Object.entries(validation).forEach(([key, value]) => {
		if (typeof value === 'string') {
			if (value.endsWith('?')) {
				const type = value.slice(0, -1);
				shape[key] = getZodTypeFromString(type).optional();
			} else {
				shape[key] = getZodTypeFromString(value);
			}
		} else if (typeof value === 'object' && value !== null && 'enum' in value) {
			shape[key] = z.enum((value as any).enum);
		}
	});

	return z.object(shape);
}

function getZodTypeFromString(type: string): z.ZodTypeAny {
	switch (type) {
		case 'string':
			return z.string();
		case 'number':
			return z.number();
		case 'boolean':
			return z.boolean();
		case 'date':
			return z.date();
		default:
			return z.string();
	}
}

function generateValibotCreateSchema(
	schema: Schema,
	userSchemaByTable?: Map<string, { tableName: string; pk: ResolvedReference['pk'] }>
) {
	const entries: Record<string, v.GenericSchema<any, any>> = {};

	Object.entries(schema.fields).forEach(([fieldName, field]) => {
		if (field.computed || field.isAuthField || field.primary) return;
		const valibotField = generateValibotField(field, userSchemaByTable);
		if (valibotField) entries[fieldName] = valibotField;
	});

	return v.object(entries);
}

function generateValibotUpdateSchema(schema: Schema, createSchema: v.ObjectSchema<any, any>) {
	let updateSchema: v.GenericSchema<any, any> = v.partial(createSchema);

	const excludeFromUpdate = ['id', 'created_at'];
	if (schema.config.timestamps) excludeFromUpdate.push('updated_at');

	if (schema.config.validation?.onUpdate) {
		const requiredFields = schema.config.validation.onUpdate;
		const entries: Record<string, v.GenericSchema<any, any>> = {};

		Object.entries(schema.fields).forEach(([fieldName, field]) => {
			if (excludeFromUpdate.includes(fieldName) || field.computed || field.isAuthField) return;
			const valibotField = generateValibotField(field);
			if (valibotField) {
				entries[fieldName] = requiredFields.includes(fieldName)
					? valibotField
					: v.optional(valibotField);
			}
		});

		updateSchema = v.object(entries);
	}

	return updateSchema;
}

function generateValibotField(
	field: FieldDefinition,
	userSchemaByTable?: Map<string, { tableName: string; pk: ResolvedReference['pk'] }>
): v.GenericSchema<any, any> | null {
	const actions: any[] = [];
	let schema: v.GenericSchema<any, any> | null = null;

	switch (field.type) {
		case 'string':
		case 'slug':
		case 'richtext':
			schema = v.string();
			break;
		case 'email':
			schema = v.pipe(v.string(), v.email());
			break;
		case 'password':
			schema = v.string();
			if (field.validation?.requireUppercase) {
				actions.push(v.regex(/[A-Z]/, 'Must contain uppercase letter'));
			}
			if (field.validation?.requireNumbers) actions.push(v.regex(/\d/, 'Must contain number'));
			break;
		case 'url':
			schema = v.pipe(v.string(), v.url());
			break;
		case 'reference':
			if (field.target) {
				try {
					const registry = getAuthRegistry();
					const ref = resolveReference(field.target, {
						registry,
						userSchemaByTable: userSchemaByTable || new Map(),
						where: `field.reference`
					});
					if (ref.pk.type === 'text') {
						schema = v.string();
					} else if (ref.pk.type === 'uuid') {
						schema = v.pipe(v.string(), v.uuid());
					} else {
						schema = v.pipe(v.number(), v.integer());
						if (field.unsigned) actions.push(v.minValue(0));
					}
				} catch (e) {
					if (e instanceof AuthDiagnostic && e.code !== 'AUTH002') throw e;
					schema = v.pipe(v.number(), v.integer());
					if (field.unsigned) actions.push(v.minValue(0));
				}
			} else {
				schema = v.pipe(v.number(), v.integer());
				if (field.unsigned) actions.push(v.minValue(0));
			}
			break;
		case 'integer':
		case 'serial':
		case 'money':
			schema = field.type === 'money' ? v.number() : v.pipe(v.number(), v.integer());
			if (field.unsigned || field.type === 'money') actions.push(v.minValue(0));
			break;
		case 'boolean':
			schema = v.boolean();
			break;
		case 'date':
		case 'timestamp':
		case 'timestamptz':
		case 'datetime':
			schema = v.date();
			if (field.validation?.min) {
				const minDate =
					field.validation.min === 'today' ? new Date() : new Date(field.validation.min as string);
				actions.push(v.minValue(minDate));
			}
			if (field.validation?.max) {
				const maxDate =
					field.validation.max === 'today' ? new Date() : new Date(field.validation.max as string);
				actions.push(v.maxValue(maxDate));
			}
			break;
		case 'json':
		case 'jsonb':
			schema = v.record(v.string(), v.any());
			break;
		case 'uuid':
			schema = v.pipe(v.string(), v.uuid());
			break;
		case 'enum':
			schema = field.values ? v.picklist(field.values) : v.string();
			break;
		case 'array':
			schema = v.array(v.any());
			break;
		case 'files':
			schema = v.array(v.pipe(v.string(), v.url()));
			break;
		default:
			if (field.type.startsWith('enum:')) {
				schema = v.picklist(field.type.split(':')[1].split(','));
			} else {
				schema = v.string();
			}
	}

	if (schema && field.validation?.min && ['string', 'email', 'password'].includes(field.type)) {
		actions.push(v.minLength(field.validation.min as number, field.validation.message));
	}
	if (schema && field.validation?.max && ['string', 'email', 'password'].includes(field.type)) {
		actions.push(v.maxLength(field.validation.max as number, field.validation.message));
	}
	if (schema && actions.length > 0) {
		schema = v.pipe(schema as v.BaseSchema<any, any, any>, ...actions) as v.GenericSchema<any, any>;
	}
	if (schema && (field.optional || field.default !== undefined)) {
		schema = v.optional(schema);
	}

	return schema;
}

/**
 * Validator-aware code generator for Zod or Valibot validation modules.
 * `ZodGenerator` remains exported as a Zod-defaulting subclass for compatibility.
 */
export class ValidationGenerator {
	constructor(
		private schema: Schema,
		private userSchemaByTable: Map<
			string,
			{ tableName: string; pk: ResolvedReference['pk'] }
		> = new Map(),
		protected readonly library: ValidationLibrary = 'zod'
	) {}

	generate(): string {
		const imports = this.generateImports();
		const createSchema = this.generateCreateSchema();
		const updateSchema = this.generateUpdateSchema();

		return `${imports}\n\n${createSchema}\n\n${updateSchema}`;
	}

	async generateFiles(schemas: Schema[], outputConfig: any): Promise<GeneratedOutput[]> {
		const outputs: GeneratedOutput[] = [];
		const userSchemaByTable = buildUserSchemaMap(schemas);
		const library: ValidationLibrary =
			outputConfig?.validation?.library ?? outputConfig?.library ?? this.library;
		const validatorImport = library === 'valibot' ? 'v' : 'z';

		const pathResolver = new PathResolver({
			drizzle: outputConfig.drizzle || {
				path: './src/lib/db/server/schema.ts',
				format: 'single-file'
			},
			zod: outputConfig,
			model: outputConfig.model || {
				path: './src/lib/models',
				format: 'per-schema'
			}
		});

		if (outputConfig.format === 'single-file') {
			// Generate single file with all validation schemas
			const allSchemas = schemas
				.map((schema) => {
					const generator = new ValidationGenerator(schema, userSchemaByTable, library);
					const content = generator.generate();
					// Remove the import line since we'll add it once at the top
					return content.replace(
						/^import \{ [vz] \} from '(?:omni-svelte\/validation|\.\.\/\.\.\/validation)';\s*\n/m,
						''
					);
				})
				.join('\n\n');

			outputs.push({
				type: 'zod',
				path: outputConfig.path,
				content: `// Auto-generated ${library} validation schemas\nimport { ${validatorImport} } from '${'omni-svelte'}/validation';\n\n${allSchemas}`
			});
		} else {
			// Generate per-schema files
			for (const schema of schemas) {
				const generator = new ValidationGenerator(schema, userSchemaByTable, library);
				const content = generator.generate();
				const filePath = pathResolver.getOutputPath('zod', schema.name);

				outputs.push({
					type: 'zod',
					path: filePath,
					content
				});
			}
		}

		return outputs;
	}

	private generateImports(): string {
		const name = this.library === 'valibot' ? 'v' : 'z';
		return `import { ${name} } from '${'omni-svelte'}/validation';`;
	}

	private generateCreateSchema(): string {
		const tableName = this.schema.name;
		const fields = Object.entries(this.schema.fields)
			.filter(([, field]) => !field.get && !field.primary && !field.isAuthField)
			.map(([name, field]) => this.generateFieldValidation(name, field))
			.join(',\n  ');
		const factory = this.library === 'valibot' ? 'v.object' : 'z.object';
		const infer =
			this.library === 'valibot'
				? `v.InferOutput<typeof ${tableName}CreateSchema>`
				: `z.infer<typeof ${tableName}CreateSchema>`;

		return `export const ${tableName}CreateSchema = ${factory}({
  ${fields}
});

export type ${this.capitalize(tableName)}Create = ${infer};`;
	}

	private generateUpdateSchema(): string {
		const tableName = this.schema.name;
		const requiredFields = this.schema.config.validation?.onUpdate || [];

		const fields = Object.entries(this.schema.fields)
			.filter(([, field]) => !field.get && !field.primary && !field.isAuthField)
			.map(([name, field]) => {
				const isRequired = requiredFields.includes(name);
				return this.generateFieldValidation(name, field, !isRequired);
			})
			.join(',\n  ');
		const factory = this.library === 'valibot' ? 'v.object' : 'z.object';
		const infer =
			this.library === 'valibot'
				? `v.InferOutput<typeof ${tableName}UpdateSchema>`
				: `z.infer<typeof ${tableName}UpdateSchema>`;

		return `export const ${tableName}UpdateSchema = ${factory}({
  ${fields}
});

export type ${this.capitalize(tableName)}Update = ${infer};`;
	}

	private generateFieldValidation(
		name: string,
		field: FieldDefinition,
		optional: boolean = false
	): string {
		let validation = '';

		if (this.library === 'valibot') {
			validation = this.generateValibotFieldValidation(name, field);
			if (optional || field.optional || field.default !== undefined) {
				validation = `v.optional(${validation})`;
			}
			return `${name}: ${validation}`;
		}

		switch (field.type) {
			case 'string':
			case 'slug':
				validation = 'z.string()';
				if (field.length) validation += `.max(${field.length})`;
				break;
			case 'email':
				validation = 'z.string().email()';
				break;
			case 'password':
				validation = 'z.string()';
				if (field.validation?.min) validation += `.min(${field.validation.min})`;
				if (field.validation?.requireUppercase) {
					validation += '.regex(/[A-Z]/, "Password must contain at least one uppercase letter")';
				}
				if (field.validation?.requireNumbers) {
					validation += '.regex(/[0-9]/, "Password must contain at least one number")';
				}
				break;
			case 'url':
				validation = 'z.string().url()';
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
						if (ref.pk.type === 'text') {
							validation = 'z.string()';
						} else if (ref.pk.type === 'uuid') {
							validation = 'z.string().uuid()';
						} else {
							validation = 'z.number().int()';
							if (field.unsigned) validation += '.positive()';
						}
					} catch (e) {
						if (e instanceof AuthDiagnostic) throw e;
						validation = 'z.number().int()';
						if (field.unsigned) validation += '.positive()';
					}
				} else {
					validation = 'z.number().int()';
					if (field.unsigned) validation += '.positive()';
				}
				break;
			case 'integer':
			case 'serial':
				validation = 'z.number().int()';
				if (field.unsigned) validation += '.positive()';
				break;
			case 'boolean':
				validation = 'z.boolean()';
				break;
			case 'date':
			case 'timestamp':
			case 'timestamptz':
			case 'datetime':
				validation = 'z.date()';
				break;
			case 'json':
			case 'jsonb':
				validation = 'z.record(z.string(), z.any())';
				if (field.validation?.schema) {
					validation = field.validation.schema;
				}
				break;
			case 'uuid':
				validation = 'z.string().uuid()';
				break;
			case 'money':
				validation = 'z.number().positive()';
				break;
			case 'richtext':
				validation = 'z.string()';
				break;
			case 'array':
				validation = 'z.array(z.any())';
				break;
			default:
				if (field.type.startsWith('enum:')) {
					const enumValues = field.type.split(':')[1].split(',');
					validation = `z.enum([${enumValues.map((v) => `'${v}'`).join(', ')}])`;
				} else {
					validation = 'z.string()';
				}
		}

		// Add validation rules
		if (field.validation?.min && ['string', 'email', 'password'].includes(field.type)) {
			validation += `.min(${field.validation.min})`;
		}
		if (field.validation?.max && ['string', 'email', 'password'].includes(field.type)) {
			validation += `.max(${field.validation.max})`;
		}
		if (field.validation?.message) {
			validation += `.describe('${field.validation.message}')`;
		}

		// Handle optional fields
		if (optional || field.optional || field.default !== undefined) {
			validation += '.optional()';
		}

		return `${name}: ${validation}`;
	}

	private generateValibotFieldValidation(name: string, field: FieldDefinition): string {
		if (field.type === 'json' || field.type === 'jsonb') {
			if (field.validation?.schema) return field.validation.schema;
		}

		const actions: string[] = [];
		let base: string;

		switch (field.type) {
			case 'string':
			case 'slug':
			case 'richtext':
				base = 'v.string()';
				break;
			case 'email':
				base = 'v.string()';
				actions.push('v.email()');
				break;
			case 'password':
				base = 'v.string()';
				if (field.validation?.requireUppercase) {
					actions.push('v.regex(/[A-Z]/, "Password must contain at least one uppercase letter")');
				}
				if (field.validation?.requireNumbers) {
					actions.push('v.regex(/[0-9]/, "Password must contain at least one number")');
				}
				break;
			case 'url':
				base = 'v.string()';
				actions.push('v.url()');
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
						if (ref.pk.type === 'text') base = 'v.string()';
						else if (ref.pk.type === 'uuid') {
							base = 'v.string()';
							actions.push('v.uuid()');
						} else {
							base = 'v.number()';
							actions.push('v.integer()');
							if (field.unsigned) actions.push('v.minValue(0)');
						}
					} catch (e) {
						if (e instanceof AuthDiagnostic && e.code !== 'AUTH002') throw e;
						base = 'v.number()';
						actions.push('v.integer()');
						if (field.unsigned) actions.push('v.minValue(0)');
					}
				} else {
					base = 'v.number()';
					actions.push('v.integer()');
					if (field.unsigned) actions.push('v.minValue(0)');
				}
				break;
			case 'integer':
			case 'serial':
				base = 'v.number()';
				actions.push('v.integer()');
				if (field.unsigned) actions.push('v.minValue(0)');
				break;
			case 'boolean':
				base = 'v.boolean()';
				break;
			case 'date':
			case 'timestamp':
			case 'timestamptz':
			case 'datetime':
				base = 'v.date()';
				if (field.validation?.min) {
					const minDate =
						field.validation.min === 'today'
							? 'new Date()'
							: `new Date(${JSON.stringify(String(field.validation.min))})`;
					actions.push(`v.minValue(${minDate})`);
				}
				if (field.validation?.max) {
					const maxDate =
						field.validation.max === 'today'
							? 'new Date()'
							: `new Date(${JSON.stringify(String(field.validation.max))})`;
					actions.push(`v.maxValue(${maxDate})`);
				}
				break;
			case 'json':
			case 'jsonb':
				base = 'v.record(v.string(), v.any())';
				break;
			case 'uuid':
				base = 'v.string()';
				actions.push('v.uuid()');
				break;
			case 'money':
				base = 'v.number()';
				actions.push('v.minValue(0)');
				break;
			case 'enum':
				base = field.values
					? `v.picklist([${field.values.map((x) => JSON.stringify(x)).join(', ')}])`
					: 'v.string()';
				break;
			case 'array':
				base = 'v.array(v.any())';
				break;
			case 'files':
				base = 'v.array(v.pipe(v.string(), v.url()))';
				break;
			default:
				if (field.type.startsWith('enum:')) {
					const enumValues = field.type.split(':')[1].split(',');
					base = `v.picklist([${enumValues.map((x) => JSON.stringify(x)).join(', ')}])`;
				} else {
					base = 'v.string()';
				}
		}

		if (field.length && ['string', 'slug'].includes(field.type)) {
			const message = field.validation?.message;
			actions.push(
				message
					? `v.maxLength(${field.length}, ${JSON.stringify(message)})`
					: `v.maxLength(${field.length})`
			);
		}
		if (field.validation?.min && ['string', 'email', 'password'].includes(field.type)) {
			if (!actions.some((a) => a.startsWith('v.minLength('))) {
				const message = field.validation?.message;
				actions.push(
					message
						? `v.minLength(${field.validation.min}, ${JSON.stringify(message)})`
						: `v.minLength(${field.validation.min})`
				);
			}
		}
		if (field.validation?.max && ['string', 'email', 'password'].includes(field.type)) {
			const message = field.validation?.message;
			actions.push(
				message
					? `v.maxLength(${field.validation.max}, ${JSON.stringify(message)})`
					: `v.maxLength(${field.validation.max})`
			);
		}

		return actions.length > 0 ? `v.pipe(${base}, ${actions.join(', ')})` : base;
	}

	private capitalize(str: string): string {
		return str.charAt(0).toUpperCase() + str.slice(1);
	}
}

/** Kept for backwards compatibility; defaults to Zod code generation. */
export class ZodGenerator extends ValidationGenerator {
	constructor(
		schema: Schema,
		userSchemaByTable: Map<string, { tableName: string; pk: ResolvedReference['pk'] }> = new Map()
	) {
		super(schema, userSchemaByTable, 'zod');
	}

	override async generateFiles(schemas: Schema[], outputConfig: any): Promise<GeneratedOutput[]> {
		return super.generateFiles(schemas, { ...outputConfig, validation: { library: 'zod' } });
	}
}

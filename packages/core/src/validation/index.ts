import { z } from 'zod';
import * as v from 'valibot';

export { z, z as zod } from 'zod';
export type { ZodType, ZodSchema } from 'zod';
export { v };

export type ValidationLibrary = 'zod' | 'valibot';

/** Any schema supported by OmniSvelte validation (`zod` or `valibot`). */
export type AnyValidationSchema = z.ZodTypeAny | v.GenericSchema<any, any>;

/** Infer the output type of a Zod or Valibot schema. */
export type InferOutput<S extends AnyValidationSchema> =
	S extends z.ZodType<infer O, any, any> ? O : S extends v.GenericSchema<any, infer O> ? O : never;

export interface SafeParseResult<T = any> {
	success: boolean;
	data?: T;
	error?: Error;
	issues?: unknown;
}

export function isValibotSchema(schema: unknown): schema is v.GenericSchema<any, any> {
	return Boolean(
		schema &&
		typeof schema === 'object' &&
		'~run' in schema &&
		typeof (schema as any)['~run'] === 'function'
	);
}

export function isZodSchema(schema: unknown): schema is z.ZodTypeAny {
	return Boolean(
		schema &&
		typeof schema === 'object' &&
		'safeParse' in schema &&
		typeof (schema as any).safeParse === 'function'
	);
}

export function detectValidationLibrary(schema: unknown): ValidationLibrary {
	return isValibotSchema(schema) ? 'valibot' : 'zod';
}

/**
 * Parse input with either a Zod or Valibot schema and return a normalized result.
 * Unlike raw Valibot `v.safeParse`, failures always expose `error: Error`.
 */
export function safeParse<S extends AnyValidationSchema>(
	schema: S,
	input: unknown
): SafeParseResult<InferOutput<S>> {
	if (isValibotSchema(schema)) {
		const result = v.safeParse(schema as v.GenericSchema<any, any>, input);
		if (result.success) {
			return { success: true, data: result.output as InferOutput<S> };
		}
		return {
			success: false,
			error: new v.ValiError(result.issues),
			issues: result.issues
		};
	}

	const result = (schema as z.ZodTypeAny).safeParse(input);
	if (result.success) {
		return { success: true, data: result.data as InferOutput<S> };
	}
	return { success: false, error: result.error, issues: result.error.issues };
}

/** Parse input with either a Zod or Valibot schema, throwing a normalized Error on failure. */
export function parse<S extends AnyValidationSchema>(schema: S, input: unknown): InferOutput<S> {
	const result = safeParse(schema, input);
	if (!result.success) throw result.error;
	return result.data as InferOutput<S>;
}

/** Return the field entries of a Zod object (`.shape`) or Valibot object (`.entries`). */
export function getSchemaEntries(schema: any): Record<string, AnyValidationSchema> {
	if (isValibotSchema(schema)) {
		return ((schema as any).entries ?? {}) as Record<string, AnyValidationSchema>;
	}
	if (schema && typeof schema === 'object' && 'shape' in schema) {
		return schema.shape as Record<string, AnyValidationSchema>;
	}
	return {};
}

/** Extend a Zod or Valibot object schema with additional entries, preserving its library. */
export function extendObjectSchema<S extends AnyValidationSchema>(
	baseSchema: S,
	extraEntries: Record<string, AnyValidationSchema>
): AnyValidationSchema {
	const entries = { ...getSchemaEntries(baseSchema), ...extraEntries };
	return isValibotSchema(baseSchema) ? v.object(entries as v.ObjectEntries) : z.object(entries);
}

export interface FormSchemaOptions {
	pick?: string[];
	omit?: string[];
	partial?: boolean;
	overrides?: Record<string, AnyValidationSchema>;
}

/**
 * Derive a form validation schema from a model's base create/update schema.
 * Preserves the library of `baseSchema` (Zod or Valibot) and supports
 * `pick`, `omit`, `partial`, and field `overrides`.
 */
export function formSchema<T extends z.ZodRawShape>(
	baseSchema: z.ZodObject<T>,
	options?: FormSchemaOptions
): z.ZodObject<any>;
export function formSchema<T extends v.ObjectEntries>(
	baseSchema: v.ObjectSchema<T, any>,
	options?: FormSchemaOptions
): v.ObjectSchema<any, any>;
export function formSchema(
	baseSchema: AnyValidationSchema,
	options?: FormSchemaOptions
): AnyValidationSchema;
export function formSchema(baseSchema: any, options?: FormSchemaOptions): any {
	if (options?.pick && options?.omit) {
		throw new Error('Cannot specify both pick and omit options');
	}

	const valibot = isValibotSchema(baseSchema);
	const baseShape = getSchemaEntries(baseSchema);
	const shape: Record<string, AnyValidationSchema> = {};

	for (const [key, fieldRaw] of Object.entries(baseShape)) {
		let field = fieldRaw;

		if (options?.pick && !options.pick.includes(key)) continue;
		if (options?.omit && options.omit.includes(key)) continue;
		if (options?.overrides && options.overrides[key]) {
			field = options.overrides[key];
		}
		if (options?.partial) {
			field = valibot
				? v.optional(field as v.GenericSchema<any, any>)
				: (field as z.ZodTypeAny).optional();
		}

		shape[key] = field;
	}

	if (options?.overrides) {
		for (const [key, overrideField] of Object.entries(options.overrides)) {
			if (!baseShape[key]) {
				if (options?.pick && !options.pick.includes(key)) continue;
				if (options?.omit && options.omit.includes(key)) continue;

				shape[key] = options.partial
					? valibot
						? v.optional(overrideField as v.GenericSchema<any, any>)
						: (overrideField as z.ZodTypeAny).optional()
					: overrideField;
			}
		}
	}

	if (options?.pick) {
		for (const key of options.pick) {
			if (!baseShape[key] && (!options.overrides || !options.overrides[key])) {
				throw new Error(
					`Field '${key}' specified in pick does not exist on the base schema and no override was provided.`
				);
			}
		}
	}

	return valibot ? v.object(shape as v.ObjectEntries) : z.object(shape);
}

/** Input schemas used by `resource()` for list/get/remove remote functions. */
export function createResourceInputSchemas(library: ValidationLibrary = 'zod') {
	if (library === 'valibot') {
		return {
			listInput: v.object({
				page: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1))),
				perPage: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1))),
				search: v.optional(v.string()),
				filters: v.optional(
					v.record(v.string(), v.union([v.string(), v.number(), v.boolean(), v.null()]))
				)
			}),
			id: v.union([v.string(), v.number()])
		};
	}

	return {
		listInput: z.object({
			page: z.number().int().positive().optional(),
			perPage: z.number().int().positive().optional(),
			search: z.string().optional(),
			filters: z
				.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()]))
				.optional()
		}),
		id: z.union([z.string(), z.number()])
	};
}

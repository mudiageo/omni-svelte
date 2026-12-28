import { describe, it, expect } from 'vite-plus/test';
import {
	z,
	zod,
	v,
	parse,
	safeParse,
	formSchema,
	createResourceInputSchemas,
	detectValidationLibrary,
	extendObjectSchema,
	getSchemaEntries,
	isValibotSchema,
	isZodSchema,
	type ValidationLibrary
} from '../../validation/index.js';
import {
	ValidationGenerator,
	ZodGenerator,
	generateValidationSchemas
} from '../../schema/generators/zod.js';
import { generateAllSchemas } from '../../vite/schema.js';
import { defineSchema } from '../../schema/index.js';
import type { Schema } from '../../schema/types.js';

const mockSchema: Schema = {
	name: 'posts',
	fields: {
		title: { type: 'string', required: true, validation: { min: 3, max: 100 } },
		email: { type: 'email', required: true },
		status: { type: 'enum:draft,published' },
		views: { type: 'integer', unsigned: true },
		published: { type: 'boolean', optional: true }
	},
	config: { timestamps: false }
};

const zodBase = z.object({
	title: z.string(),
	content: z.string(),
	status: z.enum(['draft', 'published'])
});

const valibotBase = v.object({
	title: v.string(),
	content: v.string(),
	status: v.picklist(['draft', 'published'])
});

const outputConfig = {
	path: './src/lib/validation.ts',
	format: 'single-file' as const,
	drizzle: { path: './src/lib/db/server/schema.ts', format: 'single-file' as const },
	model: { path: './src/lib/db/models', format: 'per-schema' as const }
};

describe('validation library exports', () => {
	it('re-exports Zod, Valibot, and shared helpers', () => {
		expect(z).toBe(zod);
		expect(typeof v.object).toBe('function');
		expect(typeof parse).toBe('function');
		expect(typeof safeParse).toBe('function');
		expect(typeof formSchema).toBe('function');
	});

	it('detects the library of a schema', () => {
		expect(isZodSchema(zodBase)).toBe(true);
		expect(isValibotSchema(zodBase)).toBe(false);
		expect(detectValidationLibrary(zodBase)).toBe('zod');

		expect(isValibotSchema(valibotBase)).toBe(true);
		expect(isZodSchema(valibotBase)).toBe(false);
		expect(detectValidationLibrary(valibotBase)).toBe('valibot');

		expect(detectValidationLibrary(null)).toBe('zod');
	});
});

describe('parse / safeParse normalization', () => {
	const libraries: ValidationLibrary[] = ['zod', 'valibot'];

	for (const library of libraries) {
		it(`parses valid and reports normalized errors for ${library}`, () => {
			const schema =
				library === 'valibot'
					? v.object({ title: v.pipe(v.string(), v.minLength(3)) })
					: z.object({ title: z.string().min(3) });

			const ok = safeParse(schema, { title: 'Hello' });
			expect(ok.success).toBe(true);
			expect(ok.data).toEqual({ title: 'Hello' });
			expect(parse(schema, { title: 'Hello' })).toEqual({ title: 'Hello' });

			const bad = safeParse(schema, { title: 'Hi' });
			expect(bad.success).toBe(false);
			expect(bad.error).toBeInstanceOf(Error);
			expect(bad.error?.message).toBeTruthy();
			expect(() => parse(schema, { title: 'Hi' })).toThrow(Error);
		});
	}
});

describe('formSchema for both libraries', () => {
	it('keeps Zod shape and parsing behavior', () => {
		const fs = formSchema(zodBase, { pick: ['title'], partial: true });
		expect(isZodSchema(fs)).toBe(true);
		expect(Object.keys((fs as any).shape)).toEqual(['title']);
		expect((fs as any).safeParse({}).success).toBe(true);
	});

	it('derives Valibot object schemas with pick, omit, partial, and overrides', () => {
		const picked = formSchema(valibotBase, { pick: ['title', 'status'] });
		expect(isValibotSchema(picked)).toBe(true);
		expect(Object.keys((picked as any).entries)).toEqual(['title', 'status']);
		expect(safeParse(picked, { title: 'Hi', status: 'draft' }).success).toBe(true);

		const omitted = formSchema(valibotBase, { omit: ['content'] });
		expect(Object.keys((omitted as any).entries)).toEqual(['title', 'status']);

		const partial = formSchema(valibotBase, { pick: ['title'], partial: true });
		expect(safeParse(partial, {}).success).toBe(true);

		const overridden = formSchema(valibotBase, {
			overrides: { title: v.pipe(v.string(), v.minLength(5)) }
		});
		expect(safeParse(overridden, { title: 'Hi', content: 'x', status: 'draft' }).success).toBe(
			false
		);
		expect(safeParse(overridden, { title: 'Hello', content: 'x', status: 'draft' }).success).toBe(
			true
		);
	});

	it('rejects conflicting pick/omit and unknown pick fields for both libraries', () => {
		expect(() => formSchema(zodBase, { pick: ['title'], omit: ['content'] })).toThrow(
			/Cannot specify both/
		);
		expect(() => formSchema(valibotBase, { pick: ['title'], omit: ['content'] })).toThrow(
			/Cannot specify both/
		);
		expect(() => formSchema(valibotBase, { pick: ['missing'] })).toThrow(/does not exist/);
	});

	it('reads entries and extends objects without changing library', () => {
		expect(Object.keys(getSchemaEntries(zodBase))).toEqual(['title', 'content', 'status']);
		expect(Object.keys(getSchemaEntries(valibotBase))).toEqual(['title', 'content', 'status']);

		const extendedZod = extendObjectSchema(zodBase, { id: z.string() });
		expect(isZodSchema(extendedZod)).toBe(true);
		expect(Object.keys(getSchemaEntries(extendedZod))).toContain('id');

		const extendedValibot = extendObjectSchema(valibotBase, { id: v.string() });
		expect(isValibotSchema(extendedValibot)).toBe(true);
		expect(Object.keys(getSchemaEntries(extendedValibot))).toContain('id');
	});
});

describe('createResourceInputSchemas', () => {
	for (const library of ['zod', 'valibot'] as ValidationLibrary[]) {
		it(`validates list and id inputs for ${library}`, () => {
			const { listInput, id } = createResourceInputSchemas(library);
			expect(safeParse(listInput, { page: 1, search: 'hello' }).success).toBe(true);
			expect(safeParse(listInput, { page: 0 }).success).toBe(false);
			expect(safeParse(id, 42).success).toBe(true);
			expect(safeParse(id, 'abc').success).toBe(true);
			expect(safeParse(id, {}).success).toBe(false);
		});
	}
});

describe('ValidationGenerator', () => {
	it('emits Zod code by default and via ZodGenerator', () => {
		const content = new ZodGenerator(mockSchema).generate();
		expect(content).toContain("import { z } from 'omni-svelte/validation';");
		expect(content).toContain('postsCreateSchema = z.object(');
		expect(content).toContain('z.infer<typeof postsCreateSchema>');
	});

	it('keeps ZodGenerator Zod-only even if outputConfig requests valibot', async () => {
		const outputs = await new ZodGenerator(mockSchema).generateFiles([mockSchema], {
			...outputConfig,
			validation: { library: 'valibot' }
		});
		expect(outputs[0].content).toContain("import { z } from 'omni-svelte/validation';");
		expect(outputs[0].content).not.toContain('import { v }');
	});

	it('emits Valibot code when configured', () => {
		const content = new ValidationGenerator(mockSchema, new Map(), 'valibot').generate();
		expect(content).toContain("import { v } from 'omni-svelte/validation';");
		expect(content).toContain('postsCreateSchema = v.object(');
		expect(content).toContain('v.InferOutput<typeof postsCreateSchema>');
		expect(content).toContain('v.minLength(3)');
		expect(content).toContain('v.picklist(["draft", "published"])');
		expect(content).toContain('v.optional(');
	});

	it('selects the library from outputConfig.validation in generateFiles', async () => {
		const zodOutputs = await new ValidationGenerator(mockSchema).generateFiles(
			[mockSchema],
			outputConfig
		);
		expect(zodOutputs[0].content).toContain("import { z } from 'omni-svelte/validation';");
		expect(zodOutputs[0].content.match(/import \{ z \}/g)).toHaveLength(1);

		const valibotOutputs = await new ValidationGenerator(mockSchema).generateFiles([mockSchema], {
			...outputConfig,
			validation: { library: 'valibot' }
		});
		expect(valibotOutputs[0].content).toContain(
			"// Auto-generated valibot validation schemas\nimport { v } from 'omni-svelte/validation';"
		);
		expect(valibotOutputs[0].content).toContain('v.InferOutput<typeof postsCreateSchema>');
		expect(valibotOutputs[0].content.match(/import \{ v \}/g)).toHaveLength(1);
	});

	it('emits Valibot codegen with message, enum values, files, and date bounds', () => {
		const schema: Schema = {
			name: 'things',
			fields: {
				title: {
					type: 'string',
					required: true,
					validation: { min: 2, message: "Can't be empty" }
				},
				status: { type: 'enum', values: ['draft', 'published'] },
				attachments: { type: 'files' },
				startsAt: { type: 'date', validation: { min: 'today' } }
			},
			config: { timestamps: false }
		};

		const content = new ValidationGenerator(schema, new Map(), 'valibot').generate();
		expect(content).toContain('v.minLength(2, "Can\'t be empty")');
		expect(content).toContain('v.picklist(["draft", "published"])');
		expect(content).toContain('v.array(v.pipe(v.string(), v.url()))');
		expect(content).toContain('v.minValue(new Date())');
		expect(content).not.toContain('v.description(');
	});

	it('passes the configured library through generateAllSchemas', async () => {
		const zodOutputs = await generateAllSchemas(
			[mockSchema],
			{
				mode: 'files',
				input: { patterns: [] },
				output: { zod: outputConfig },
				validation: { library: 'zod' }
			},
			undefined,
			{ auth: { sync: false } }
		);
		expect(zodOutputs.some((o) => o.content.includes('import { z }'))).toBe(true);

		const valibotOutputs = await generateAllSchemas(
			[mockSchema],
			{
				mode: 'files',
				input: { patterns: [] },
				output: { zod: outputConfig },
				validation: { library: 'valibot' }
			},
			undefined,
			{ auth: { sync: false } }
		);
		expect(valibotOutputs.some((o) => o.content.includes('import { v }'))).toBe(true);
	});
});

describe('runtime validation schemas', () => {
	it('generates working Valibot objects via generateValidationSchemas', () => {
		const schemas = generateValidationSchemas(mockSchema, 'valibot');
		expect(isValibotSchema(schemas.create)).toBe(true);
		expect(isValibotSchema(schemas.update)).toBe(true);

		const valid = {
			title: 'Hello world',
			email: 'test@example.com',
			status: 'draft',
			views: 1
		};
		expect(safeParse(schemas.create, valid).success).toBe(true);
		expect(safeParse(schemas.create, { ...valid, title: 'Hi' }).success).toBe(false);
		expect(safeParse(schemas.create, { ...valid, email: 'not-an-email' }).success).toBe(false);
		expect(safeParse(schemas.update, {}).success).toBe(true);
	});

	it('supports defineSchema with validation.library = valibot', () => {
		const defined = defineSchema(
			'articles',
			{ title: { type: 'string', required: true } },
			{},
			{ validation: { library: 'valibot' } }
		);
		expect(isValibotSchema(defined.zod.create)).toBe(true);
		expect(isValibotSchema((defined.model as any).validation.create)).toBe(true);
		expect(safeParse((defined.model as any).validation.create, { title: 'Hello' }).success).toBe(
			true
		);
		expect(safeParse((defined.model as any).validation.create, {}).success).toBe(false);
	});
});

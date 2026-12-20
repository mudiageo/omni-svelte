import { describe, it, expect } from 'vite-plus/test';
import { DrizzleGenerator, generateDrizzleSchema } from '../../schema/generators/drizzle.js';
import { field, defineSchema } from '../../schema/index.js';

describe('Drizzle generator with new primitives (PR 1)', () => {
	it('generates uuid column with defaultRandom', () => {
		const schema = defineSchema('test_uuid', {
			id: field.uuid().primaryKey().defaultRandom(),
			name: field.string(100).required()
		});

		const result = generateDrizzleSchema(schema);
		const columns = result.columns;

		expect(columns.id).toBeDefined();
	});

	it('generates jsonb column', () => {
		const schema = defineSchema('test_jsonb', {
			id: field.serial().primaryKey(),
			data: field.jsonb()
		});

		const result = generateDrizzleSchema(schema);
		const columns = result.columns;

		expect(columns.data).toBeDefined();
	});

	it('generates timestamptz and timestamp with withTimezone', () => {
		const schema = defineSchema('test_timestamptz', {
			id: field.serial().primaryKey(),
			created: field.timestamptz(),
			updated: field.timestamp({ withTimezone: true }),
			normal: field.timestamp()
		});

		const result = generateDrizzleSchema(schema);
		const columns = result.columns;

		expect(columns.created).toBeDefined();
		expect(columns.updated).toBeDefined();
		expect(columns.normal).toBeDefined();
	});

	it('generates json column (unchanged)', () => {
		const schema = defineSchema('test_json', {
			id: field.serial().primaryKey(),
			metadata: field.json()
		});

		const result = generateDrizzleSchema(schema);
		const columns = result.columns;

		expect(columns.metadata).toBeDefined();
	});
	it('generates per-schema file output for new primitives', () => {
		const schema = defineSchema('test_file_primitives', {
			id: field.uuid().primaryKey().defaultRandom(),
			data: field.jsonb(),
			created: field.timestamptz(),
			updated: field.timestamp({ withTimezone: true })
		});

		const output = new DrizzleGenerator(schema).generate('/tmp/test-schema.ts');

		expect(output).toContain('uuid,');
		expect(output).toContain('jsonb,');
		expect(output).toContain("id: uuid('id').primaryKey().defaultRandom()");
		expect(output).toContain("data: jsonb('data')");
		expect(output).toContain("created: timestamp('created', { withTimezone: true })");
		expect(output).toContain("updated: timestamp('updated', { withTimezone: true })");
	});
});

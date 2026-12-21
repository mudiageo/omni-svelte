import { describe, it, expect, beforeEach, afterEach } from 'vite-plus/test';
import { SchemaParser } from '../../schema/parser.js';
import fs from 'fs';
import path from 'path';

const TEST_DIR = path.join(process.cwd(), 'test-schemas-primitives');

describe('Schema parser with new primitives (PR 1)', () => {
	beforeEach(() => {
		if (!fs.existsSync(TEST_DIR)) {
			fs.mkdirSync(TEST_DIR, { recursive: true });
		}
	});

	afterEach(() => {
		if (fs.existsSync(TEST_DIR)) {
			fs.rmSync(TEST_DIR, { recursive: true, force: true });
		}
	});

	it('parses uuid field with defaultRandom', async () => {
		const schemaContent = `
import { defineSchema, field } from 'omni-svelte/schema';

export const testSchema = defineSchema('test_uuid', {
  id: field.uuid().primaryKey().defaultRandom(),
  name: field.string(100).required(),
});
`;
		const filePath = path.join(TEST_DIR, 'test-uuid.schema.ts');
		fs.writeFileSync(filePath, schemaContent);

		const parser = new SchemaParser({});
		const schemas = await parser.parseSchemas(filePath);

		expect(schemas).toHaveLength(1);
		expect(schemas[0].fields.id.type).toBe('uuid');
		expect(schemas[0].fields.id.primary).toBe(true);
		expect(schemas[0].fields.id.defaultRandom).toBe(true);
	});

	it('parses jsonb field', async () => {
		const schemaContent = `
import { defineSchema, field } from 'omni-svelte/schema';

export const testSchema = defineSchema('test_jsonb', {
  id: field.serial().primaryKey(),
  data: field.jsonb(),
});
`;
		const filePath = path.join(TEST_DIR, 'test-jsonb.schema.ts');
		fs.writeFileSync(filePath, schemaContent);

		const parser = new SchemaParser({});
		const schemas = await parser.parseSchemas(filePath);

		expect(schemas).toHaveLength(1);
		expect(schemas[0].fields.data.type).toBe('jsonb');
	});

	it('parses timestamptz and timestamp with withTimezone', async () => {
		const schemaContent = `
import { defineSchema, field } from 'omni-svelte/schema';

export const testSchema = defineSchema('test_timestamptz', {
  id: field.serial().primaryKey(),
  created: field.timestamptz(),
  updated: field.timestamp({ withTimezone: true }),
  normal: field.timestamp(),
});
`;
		const filePath = path.join(TEST_DIR, 'test-timestamptz.schema.ts');
		fs.writeFileSync(filePath, schemaContent);

		const parser = new SchemaParser({});
		const schemas = await parser.parseSchemas(filePath);

		expect(schemas).toHaveLength(1);
		expect(schemas[0].fields.created.type).toBe('timestamptz');
		expect(schemas[0].fields.created.withTimezone).toBe(true);
		expect(schemas[0].fields.updated.type).toBe('timestamp');
		expect(schemas[0].fields.updated.withTimezone).toBe(true);
		expect(schemas[0].fields.normal.type).toBe('timestamp');
		expect(schemas[0].fields.normal.withTimezone).toBeUndefined();
	});
});

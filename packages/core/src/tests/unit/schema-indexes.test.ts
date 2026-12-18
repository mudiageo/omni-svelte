import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import { DrizzleGenerator } from '../../schema/generators/drizzle.js';
import { SchemaParser } from '../../schema/parser.js';
import { defineSchema, field } from '../../schema/index.js';
import type { IndexDefinitionConfig } from '../../schema/types.js';

const TEST_DIR = path.join(process.cwd(), 'test-schemas-indexes');

function makeSchema(indexes: IndexDefinitionConfig[] | string[]) {
	return defineSchema(
		'memberships',
		{
			id: field.serial().primaryKey(),
			orgId: field.string(),
			userId: field.string(),
			deletedAt: field.timestamp()
		},
		{ indexes, timestamps: false }
	);
}

describe('Partial / filtered indexes (PR 2)', () => {
	it('keeps string and array index forms unchanged', () => {
		const schema = defineSchema(
			'memberships',
			{ id: field.serial().primaryKey(), orgId: field.string(), userId: field.string() },
			{ indexes: ['orgId', ['orgId', 'userId']], timestamps: false }
		);
		const output = new DrizzleGenerator(schema).generate();

		expect(output).toContain(`index('memberships_orgId_idx').on(t.orgId)`);
		expect(output).toContain(`index('memberships_orgId_userId_idx').on(t.orgId, t.userId)`);
	});

	it('generates a multi-column unique index', () => {
		const indexes: IndexDefinitionConfig[] = [{ fields: ['orgId', 'userId'], unique: true }];
		const output = new DrizzleGenerator(makeSchema(indexes)).generate();

		expect(output).toContain(`uniqueIndex('memberships_orgId_userId_idx').on(t.orgId, t.userId)`);
	});

	it('generates a partial index with a raw SQL where predicate', () => {
		const indexes: IndexDefinitionConfig[] = [
			{ fields: ['orgId', 'userId'], unique: true, where: 'deleted_at IS NULL' }
		];
		const output = new DrizzleGenerator(makeSchema(indexes)).generate();

		expect(output).toContain(
			`uniqueIndex('memberships_orgId_userId_idx').on(t.orgId, t.userId).where(sql\`deleted_at IS NULL\`)`
		);
		expect(output).toContain('sql');
	});

	it('honors a custom index name', () => {
		const indexes: IndexDefinitionConfig[] = [
			{ name: 'memberships_active_idx', fields: ['orgId'], where: 'deleted_at IS NULL' }
		];
		const output = new DrizzleGenerator(makeSchema(indexes)).generate();

		expect(output).toContain(
			`index('memberships_active_idx').on(t.orgId).where(sql\`deleted_at IS NULL\`)`
		);
	});

	it('escapes backticks in a where predicate', () => {
		const indexes: IndexDefinitionConfig[] = [{ fields: ['orgId'], where: 'status IS NOT NULL' }];
		const output = new DrizzleGenerator(makeSchema(indexes)).generate();

		expect(output).toContain('.where(sql`status IS NOT NULL`)');
	});
});

describe('Index config parsing (PR 2)', () => {
	beforeEach(() => {
		if (!fs.existsSync(TEST_DIR)) fs.mkdirSync(TEST_DIR, { recursive: true });
	});
	afterEach(() => {
		if (fs.existsSync(TEST_DIR)) fs.rmSync(TEST_DIR, { recursive: true, force: true });
	});

	it('parses string, array and object index formats with where', async () => {
		const content = `
import { defineSchema, field } from 'omni-svelte/schema';

export const memberships = defineSchema('memberships', {
  id: field.serial().primaryKey(),
  orgId: field.string(),
  userId: field.string(),
  deletedAt: field.timestamp(),
}, {
  timestamps: false,
  indexes: [
    'orgId',
    ['orgId', 'userId'],
    { name: 'active_memberships', fields: ['orgId', 'userId'], unique: true, where: 'deleted_at IS NULL' },
  ],
});
`;
		const file = path.join(TEST_DIR, 'memberships.schema.ts');
		fs.writeFileSync(file, content);

		const parser = new SchemaParser({ parsing: { strategy: 'ast' } });
		const schemas = await parser.parseSchemas(file);

		expect(schemas).toHaveLength(1);
		const indexes = schemas[0].config.indexes!;
		expect(indexes[0]).toBe('orgId');
		expect(indexes[1]).toEqual(['orgId', 'userId']);
		expect(indexes[2]).toEqual({
			name: 'active_memberships',
			fields: ['orgId', 'userId'],
			unique: true,
			where: 'deleted_at IS NULL'
		});
	});
});

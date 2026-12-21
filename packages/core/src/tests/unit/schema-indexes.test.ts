import { describe, it, expect, beforeEach, afterEach } from 'vite-plus/test';
import fs from 'fs';
import path from 'path';
import { DrizzleGenerator, generateDrizzleSchema } from '../../schema/generators/drizzle.js';
import { SchemaParser } from '../../schema/parser.js';
import { defineSchema, field } from '../../schema/index.js';
import { and, eq, isNull } from '../../schema/where.js';
import type { IndexDefinitionConfig } from '../../schema/types.js';

const TEST_DIR = path.join(process.cwd(), 'test-schemas-indexes');

function makeSchema(indexes: IndexDefinitionConfig[] | string[]) {
	return defineSchema(
		'memberships',
		{
			id: field.serial().primaryKey(),
			orgId: field.string(),
			userId: field.string(),
			status: field.string(),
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
		expect(output).not.toContain('.where(');
	});

	it('emits unique + partial index from raw SQL string (escape hatch)', () => {
		const schema = makeSchema([
			{ fields: ['orgId', 'userId'], unique: true, where: 'deleted_at IS NULL' }
		]);
		const output = new DrizzleGenerator(schema).generate();

		expect(output).toContain(
			`uniqueIndex('memberships_orgId_userId_idx').on(t.orgId, t.userId).where(sql\`deleted_at IS NULL\`)`
		);
		expect(output).toContain('sql');
		expect(output).toContain("from 'omni-svelte/drizzle/pg';");
	});

	it('emits partial index from shorthand object', () => {
		const schema = makeSchema([
			{ fields: ['orgId', 'userId'], unique: true, where: { deletedAt: null, status: 'active' } }
		]);
		const output = new DrizzleGenerator(schema).generate();

		expect(output).toContain(
			`uniqueIndex('memberships_orgId_userId_idx').on(t.orgId, t.userId).where(and(isNull(t.deletedAt), eq(t.status, 'active')))`
		);
		expect(output).toContain('and');
		expect(output).toContain('isNull');
		expect(output).toContain('eq');
		expect(output).toContain("from 'omni-svelte/drizzle/pg';");
		expect(output).not.toMatch(/\bsql\b/);
	});

	it('emits partial index from helper descriptors', () => {
		const schema = makeSchema([
			{
				fields: ['orgId', 'userId'],
				unique: true,
				where: and(isNull('deletedAt'), eq('status', 'active'))
			}
		]);
		const output = new DrizzleGenerator(schema).generate();

		expect(output).toContain(`.where(and(isNull(t.deletedAt), eq(t.status, 'active')))`);
		expect(output).toContain('and, isNull, eq');
	});

	it('supports custom name and type alongside where', () => {
		const schema = makeSchema([
			{
				name: 'active_membership_lookup',
				fields: ['orgId', 'userId'],
				unique: true,
				type: 'btree',
				where: { deletedAt: null }
			}
		]);
		const output = new DrizzleGenerator(schema).generate();

		expect(output).toContain(
			`uniqueIndex('active_membership_lookup').on(t.orgId, t.userId).where(isNull(t.deletedAt))`
		);
	});

	it('does not add sql import when no index uses where', () => {
		const schema = makeSchema([{ fields: ['orgId'], unique: false }]);
		const output = new DrizzleGenerator(schema).generate();
		expect(output).not.toContain(', sql');
		expect(output).not.toContain('.where(');
	});

	it('builds runtime indexes with custom name, unique, method and where', () => {
		const schema = makeSchema([
			{
				name: 'active_membership_lookup',
				fields: ['orgId', 'userId'],
				unique: true,
				type: 'btree',
				where: { deletedAt: null, status: 'active' }
			}
		]);

		const { indexes } = generateDrizzleSchema(schema);

		expect(indexes).toHaveLength(1);
		expect((indexes[0] as any).config).toMatchObject({
			name: 'active_membership_lookup',
			unique: true,
			method: 'btree'
		});
		expect((indexes[0] as any).config.where).toBeDefined();
	});
});

describe('SchemaParser index parsing (PR 2)', () => {
	beforeEach(() => {
		if (!fs.existsSync(TEST_DIR)) fs.mkdirSync(TEST_DIR, { recursive: true });
	});
	afterEach(() => {
		if (fs.existsSync(TEST_DIR)) fs.rmSync(TEST_DIR, { recursive: true, force: true });
	});

	it('parses object index definitions with string/raw and helper where forms', async () => {
		const file = path.join(TEST_DIR, 'membership.schema.ts');
		fs.writeFileSync(
			file,
			`
import { defineSchema, field } from 'omni-svelte';
import { and, eq, isNull } from 'omni-svelte/schema';

export const membershipsSchema = defineSchema('memberships', {
  orgId: field.string(),
  userId: field.string(),
  status: field.string(),
  deletedAt: field.timestamp()
}, {
  timestamps: false,
  indexes: [
    'orgId',
    { fields: ['orgId', 'userId'], unique: true, where: "deleted_at IS NULL" },
    { fields: ['orgId', 'userId'], unique: true, where: { deletedAt: null, status: 'active' } },
    { name: 'active_membership_lookup', fields: ['orgId', 'userId'], unique: true, where: and(isNull('deletedAt'), eq('status', 'active')) }
  ]
});
`
		);

		const parser = new SchemaParser({ parsing: { strategy: 'ast' } } as any);
		const schemas = await parser.parseSchemas(file);
		expect(schemas).toHaveLength(1);

		const indexes = schemas[0].config.indexes as any[];
		expect(indexes[0]).toBe('orgId');
		expect(indexes[1]).toMatchObject({
			fields: ['orgId', 'userId'],
			unique: true,
			where: 'deleted_at IS NULL'
		});
		expect(indexes[2]).toMatchObject({
			fields: ['orgId', 'userId'],
			unique: true,
			where: { deletedAt: null, status: 'active' }
		});
		expect(indexes[3]).toMatchObject({
			name: 'active_membership_lookup',
			fields: ['orgId', 'userId'],
			unique: true
		});
		expect(indexes[3].where).toEqual({
			$op: 'and',
			args: [
				{ $op: 'isNull', field: 'deletedAt' },
				{ $op: 'eq', field: 'status', value: 'active' }
			]
		});

		const output = new DrizzleGenerator(schemas[0]).generate();
		expect(output).toContain('.where(sql`deleted_at IS NULL`)');
		expect(output).toContain(".where(and(isNull(t.deletedAt), eq(t.status, 'active')))");
	});

	const malformedWhereExpressions: Array<[string, string]> = [
		['isNull()', 'isNull() expects exactly 1 field argument'],
		["isNull('deletedAt', 'extra')", 'isNull() expects exactly 1 field argument'],
		["eq('status')", 'eq() expects exactly 2 arguments'],
		["eq(123, 'active')", 'eq() expects a non-empty field name'],
		["eq('status', { invalid: true })", 'eq() value must be a scalar or null'],
		['and()', 'and() expects at least one predicate']
	];

	for (const [whereExpression, message] of malformedWhereExpressions) {
		it(`rejects malformed where helper ${whereExpression}`, async () => {
			const file = path.join(TEST_DIR, 'invalid-where.schema.ts');
			fs.writeFileSync(
				file,
				`
import { defineSchema, field } from 'omni-svelte';

export const membershipsSchema = defineSchema('memberships', {
  orgId: field.string()
}, {
  timestamps: false,
  indexes: [{ fields: ['orgId'], where: ${whereExpression} }]
});
`
			);

			const parser = new SchemaParser({
				parsing: { strategy: 'ast' },
				dev: { logLevel: 'silent' }
			} as any);
			await expect(parser.parseSchemas(file)).rejects.toThrow(message);
		});
	}
});

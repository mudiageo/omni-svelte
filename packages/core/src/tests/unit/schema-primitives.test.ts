import { describe, it, expect } from 'vite-plus/test';
import { defineSchema, field } from '../../schema/index.js';

describe('Schema primitives (PR 1)', () => {
	it('supports uuid field with defaultRandom', () => {
		const schema = defineSchema('test_uuid', {
			id: field.uuid().primaryKey().defaultRandom(),
			name: field.string(100).required()
		});

		expect(schema.fields.id.type).toBe('uuid');
		expect(schema.fields.id.primary).toBe(true);
		expect(schema.fields.id.defaultRandom).toBe(true);
	});

	it('supports jsonb field', () => {
		const schema = defineSchema('test_jsonb', {
			id: field.serial().primaryKey(),
			data: field.jsonb()
		});

		expect(schema.fields.data.type).toBe('jsonb');
	});

	it('supports timestamptz field', () => {
		const schema = defineSchema('test_timestamptz', {
			id: field.serial().primaryKey(),
			created: field.timestamptz(),
			updated: field.timestamp({ withTimezone: true })
		});

		expect(schema.fields.created.type).toBe('timestamptz');
		expect(schema.fields.created.withTimezone).toBe(true);
		expect(schema.fields.updated.type).toBe('timestamp');
		expect(schema.fields.updated.withTimezone).toBe(true);
	});

	it('supports timestamp without timezone (default)', () => {
		const schema = defineSchema('test_timestamp', {
			id: field.serial().primaryKey(),
			created: field.timestamp()
		});

		expect(schema.fields.created.type).toBe('timestamp');
		expect(schema.fields.created.withTimezone).toBeUndefined();
	});

	it('supports json field (unchanged)', () => {
		const schema = defineSchema('test_json', {
			id: field.serial().primaryKey(),
			metadata: field.json()
		});

		expect(schema.fields.metadata.type).toBe('json');
	});
});

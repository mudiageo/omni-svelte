import { describe, it, expect } from 'vite-plus/test';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { parseSchemaPathsFromDrizzleConfig, detectCurrentDialect } from '../../cli/commands/db.js';

describe('db switch helpers', () => {
	it('parses schema paths from drizzle config', () => {
		const content = `export default defineConfig({\n\tschema: ['./src/lib/db/server/schema.ts', './.omni/auth-schema.ts'],\n\tout: './drizzle',\n\tdialect: 'sqlite',\n});`;
		expect(parseSchemaPathsFromDrizzleConfig(content)).toEqual(['./src/lib/db/server/schema.ts']);
	});

	it('parses single schema path from drizzle config', () => {
		const content = `export default defineConfig({ schema: './src/lib/db/server/schema.ts', dialect: 'postgresql' });`;
		expect(parseSchemaPathsFromDrizzleConfig(content)).toEqual(['./src/lib/db/server/schema.ts']);
	});

	it('detects dialect from drizzle config', () => {
		const dir = mkdtempSync(join(tmpdir(), 'omni-db-switch-'));
		const config = join(dir, 'drizzle.config.ts');
		writeFileSync(config, "export default { dialect: 'postgresql' };\n", 'utf8');
		expect(detectCurrentDialect(dir, config)).toBe('pg');
	});

	it('detects dialect from auth schema when config missing', () => {
		const dir = mkdtempSync(join(tmpdir(), 'omni-db-switch-'));
		mkdirSync(join(dir, '.omni'), { recursive: true });
		writeFileSync(
			join(dir, '.omni', 'auth-schema.ts'),
			"import { sqliteTable } from 'drizzle-orm/sqlite-core';\nexport const user = sqliteTable('user', {});\n",
			'utf8'
		);
		expect(detectCurrentDialect(dir, undefined)).toBe('sqlite');
	});
});

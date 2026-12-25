import { describe, it, expect, beforeEach } from 'vite-plus/test';
import {
	DEFAULT_NAMING,
	canonicalKey,
	deriveKey,
	pluralize,
	resolveNamingConfig,
	resetLegacyNamingWarning,
	singularize,
	toCamelCase,
	toDbCasing,
	toSnakeCase
} from '../../naming.js';
import { DrizzleGenerator } from '../../schema/generators/drizzle.js';
import type { Schema } from '../../schema/types.js';

describe('naming config resolution', () => {
	beforeEach(() => resetLegacyNamingWarning());

	it('defaults DB identifiers to snake_case singular and TS keys to camelCase', () => {
		expect(resolveNamingConfig()).toEqual(DEFAULT_NAMING);
		expect(DEFAULT_NAMING.db).toEqual({ casing: 'snake_case', usePlural: false });
		expect(DEFAULT_NAMING.ts).toEqual({ casing: 'camelCase' });
		expect(DEFAULT_NAMING.auth.db).toEqual({ casing: 'snake_case', usePlural: false });
	});

	it('applies flat shorthand to naming.db', () => {
		const resolved = resolveNamingConfig({
			naming: { casing: 'camelCase', usePlural: true }
		});
		expect(resolved.db).toEqual({ casing: 'camelCase', usePlural: true });
		expect(resolved.auth.db).toEqual({ casing: 'camelCase', usePlural: true });
	});

	it('prefers explicit naming.db over flat shorthand', () => {
		const resolved = resolveNamingConfig({
			naming: {
				casing: 'camelCase',
				usePlural: true,
				db: { casing: 'snake_case', usePlural: false }
			}
		});
		expect(resolved.db).toEqual({ casing: 'snake_case', usePlural: false });
	});

	it('supports auth-only DB overrides', () => {
		const resolved = resolveNamingConfig({
			naming: {
				db: { casing: 'snake_case', usePlural: false },
				auth: { db: { casing: 'camelCase', usePlural: true } }
			}
		});
		expect(resolved.db).toEqual({ casing: 'snake_case', usePlural: false });
		expect(resolved.auth.db).toEqual({ casing: 'camelCase', usePlural: true });
	});

	it('maps deprecated auth aliases with naming precedence', () => {
		const legacy = resolveNamingConfig({ auth: { camelCase: true, usePlural: true } as any });
		expect(legacy.auth.db).toEqual({ casing: 'camelCase', usePlural: true });
		expect(legacy.db.usePlural).toBe(true);
		expect(legacy.db.casing).toBe('snake_case');

		const explicit = resolveNamingConfig({
			auth: { camelCase: true, usePlural: true } as any,
			naming: { db: { casing: 'snake_case', usePlural: false } }
		});
		expect(explicit.db).toEqual({ casing: 'snake_case', usePlural: false });
		expect(explicit.auth.db).toEqual({ casing: 'snake_case', usePlural: false });

		const shorthand = resolveNamingConfig({
			auth: { camelCase: true } as any,
			naming: { casing: 'snake_case' }
		});
		expect(shorthand.db.casing).toBe('snake_case');
		expect(shorthand.auth.db.casing).toBe('snake_case');
	});

	it('preserves per-entity overrides', () => {
		const resolved = resolveNamingConfig({
			naming: {
				entities: {
					'user.emailVerified': { column: 'Email_Verified' },
					twoFactor: { table: 'Legacy_2FA' }
				}
			}
		});
		expect(resolved.entities).toEqual({
			'user.emailVerified': { column: 'Email_Verified' },
			twoFactor: { table: 'Legacy_2FA' }
		});
	});
});

describe('case helpers', () => {
	it('converts between camelCase and snake_case', () => {
		expect(toSnakeCase('emailVerified')).toBe('email_verified');
		expect(toSnakeCase('twoFactor')).toBe('two_factor');
		expect(toSnakeCase('APIKeyID')).toBe('api_key_id');
		expect(toCamelCase('email_verified')).toBe('emailVerified');
		expect(toCamelCase('two_factors')).toBe('twoFactors');
		expect(toDbCasing('emailVerified', 'snake_case')).toBe('email_verified');
		expect(toDbCasing('emailVerified', 'camelCase')).toBe('emailVerified');
	});

	it('derives canonical camelCase singular keys regardless of DB naming', () => {
		expect(deriveKey('two_factor', false)).toBe('twoFactor');
		expect(deriveKey('two_factors', true)).toBe('twoFactor');
		expect(deriveKey('twoFactor', false)).toBe('twoFactor');
		expect(deriveKey('twoFactors', true)).toBe('twoFactor');
		expect(canonicalKey('email_verified')).toBe('emailVerified');
		expect(singularize('categories')).toBe('category');
		expect(pluralize('category')).toBe('categories');
	});
});

describe('DrizzleGenerator naming', () => {
	const schema: Schema = {
		name: 'blogPost',
		fields: {
			id: { type: 'serial', primary: true },
			authorName: { type: 'string', required: true },
			userId: { type: 'integer', required: true }
		},
		config: { timestamps: true, indexes: ['userId'] }
	};

	it('emits snake_case DB identifiers with camelCase TS properties by default', () => {
		const output = new DrizzleGenerator(schema).generate();
		expect(output).toContain("export const blogPost = snakeCase.table('blog_post'");
		expect(output).toContain("authorName: text('author_name')");
		expect(output).toContain("userId: integer('user_id')");
		expect(output).toContain("createdAt: timestamp('created_at')");
		expect(output).toContain("index('blog_post_user_id_idx').on(t.userId)");
		expect(output).toContain('export type BlogPost = typeof blogPost.$inferSelect');
	});

	it('emits camelCase DB identifiers and plural table names when configured', () => {
		const output = new DrizzleGenerator(schema, 'pg', new Map(), {
			...DEFAULT_NAMING,
			db: { casing: 'camelCase', usePlural: true }
		}).generate();
		expect(output).toContain("export const blogPost = camelCase.table('blogPosts'");
		expect(output).toContain("authorName: text('authorName')");
		expect(output).toContain("userId: integer('userId')");
		expect(output).toContain("createdAt: timestamp('createdAt')");
	});

	it('honors per-entity table and column overrides', () => {
		const output = new DrizzleGenerator(schema, 'pg', new Map(), {
			...DEFAULT_NAMING,
			entities: {
				blogPost: { table: 'Legacy_Posts' },
				'blogPost.authorName': { column: 'Author_Name' }
			}
		}).generate();
		expect(output).toContain("export const blogPost = pgTable('Legacy_Posts'");
		expect(output).toContain("authorName: text('Author_Name')");
		expect(output).toContain("userId: integer('user_id')");
	});

	it('uses dialect-appropriate table builder when entities overrides table name', () => {
		const mysqlOutput = new DrizzleGenerator(schema, 'mysql', new Map(), {
			...DEFAULT_NAMING,
			entities: { blogPost: { table: 'Legacy_Posts' } }
		}).generate();
		expect(mysqlOutput).toContain("export const blogPost = mysqlTable('Legacy_Posts'");

		const sqliteOutput = new DrizzleGenerator(schema, 'sqlite', new Map(), {
			...DEFAULT_NAMING,
			entities: { blogPost: { table: 'Legacy_Posts' } }
		}).generate();
		expect(sqliteOutput).toContain("export const blogPost = sqliteTable('Legacy_Posts'");
	});
});

describe('vite plugin omniNaming exposure', () => {
	it('preserves omniNaming on a plugin object when spread', async () => {
		const { omni, omniSvelte } = await import('../../vite/index.js');
		const spreadOmni = [...omni({ naming: { casing: 'camelCase', usePlural: true } })];
		expect(spreadOmni.find((p: any) => p?.omniNaming)?.omniNaming).toMatchObject({
			db: { casing: 'camelCase', usePlural: true },
			auth: { db: { casing: 'camelCase', usePlural: true } }
		});

		const fromOmniSvelte = omniSvelte({ naming: { casing: 'snake_case', usePlural: false } });
		expect(fromOmniSvelte.find((p: any) => p?.omniNaming)?.omniNaming).toMatchObject({
			db: { casing: 'snake_case', usePlural: false },
			auth: { db: { casing: 'snake_case', usePlural: false } }
		});
	});
});

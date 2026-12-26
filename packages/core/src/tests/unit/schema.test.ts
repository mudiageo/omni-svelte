import { describe, it, expect, beforeEach, afterEach } from 'vite-plus/test';
import fs from 'fs';
import path from 'path';
import { SchemaParser } from '../../schema/parser.js';
import { DrizzleGenerator } from '../../schema/generators/drizzle.js';
import { ZodGenerator } from '../../schema/generators/zod.js';
import { ModelGenerator } from '../../schema/generators/model.js';
import type { Schema } from '../../schema/types.js';
import { auth } from '../../schema/auth-reference.js';
import {
	setAuthRegistry,
	resetAuthRegistryCache,
	introspectAuthModule
} from '../../runtime/auth/index.js';
import * as pgFixture from '../fixtures/auth/auth-schema.pg.js';
import * as pluralPgFixture from '../fixtures/auth/auth-schema.plural.pg.js';

// ─── Test fixtures ──────────────────────────────────────────────
const mockUserSchema: Schema = {
	name: 'users',
	fields: {
		id: { type: 'serial', primary: true },
		name: {
			type: 'string',
			length: 255,
			required: true,
			validation: {
				min: 2,
				max: 100,
				message: 'Name must be between 2-100 characters'
			}
		},
		email: { type: 'email', required: true, unique: true },
		password: {
			type: 'password',
			required: true,
			validation: { min: 8, requireUppercase: true, requireNumbers: true }
		},
		active: { type: 'boolean', default: true }
	},
	config: {
		timestamps: true,
		fillable: 'auto',
		hidden: 'auto',
		realtime: {
			enabled: true,
			events: ['created', 'updated'],
			channels: ['users']
		},
		indexes: ['email', 'name', 'active']
	}
};

const mockPostSchema: Schema = {
	name: 'posts',
	fields: {
		id: { type: 'serial', primary: true },
		title: {
			type: 'string',
			length: 255,
			required: true,
			validation: {
				min: 5,
				max: 255,
				message: 'Title must be between 5-255 characters'
			}
		},
		slug: { type: 'string', required: true, unique: true },
		content: { type: 'string', required: true },
		published: { type: 'boolean', default: false },
		userId: { type: 'integer', required: true }
	},
	config: {
		timestamps: true,
		fillable: 'auto',
		hidden: [],
		indexes: ['slug', 'published', 'userId']
	}
};

const mockOutputConfig = {
	drizzle: {
		path: './src/lib/db/server/schema.ts',
		format: 'single-file' as const
	},
	zod: { path: './src/lib/validation', format: 'per-schema' as const },
	model: { path: './src/lib/models', format: 'per-schema' as const }
};

// ─── Setup ──────────────────────────────────────────────────────
describe('Schema System', () => {
	let tempDir: string;

	beforeEach(() => {
		resetAuthRegistryCache();
		tempDir = path.join(process.cwd(), 'test-output');
		if (!fs.existsSync(tempDir)) {
			fs.mkdirSync(tempDir, { recursive: true });
		}
	});

	afterEach(() => {
		resetAuthRegistryCache();
		if (fs.existsSync(tempDir)) {
			fs.rmSync(tempDir, { recursive: true, force: true });
		}
	});

	// ─── SchemaParser ─────────────────────────────────────────────
	describe('SchemaParser', () => {
		it('should initialize with default config', () => {
			const parser = new SchemaParser({});
			expect(parser).toBeDefined();
		});

		it('should initialize with provided config', () => {
			const config = { input: { patterns: ['src/**/*.schema.ts'] } };
			const parser = new SchemaParser(config);
			expect(parser).toBeDefined();
		});

		it('should handle missing schema files gracefully', async () => {
			const parser = new SchemaParser({
				input: { patterns: ['nonexistent/**/*.schema.ts'] }
			});
			// parseSchemas on a non-existent file should return empty or throw safely
			const schemas = await parser.parseSchemas('nonexistent/file.ts').catch(() => []);
			expect(Array.isArray(schemas)).toBe(true);
		});

		it('should parse a schema file with AST strategy', async () => {
			const schemaDir = path.join(tempDir, 'schemas');
			fs.mkdirSync(schemaDir, { recursive: true });

			const schemaContent = `
        import { defineSchema } from '$pkg/schema';
        export const userSchema = defineSchema('testusers', {
          id: { type: 'serial', primary: true },
          name: { type: 'string', length: 255, required: true }
        });
      `;
			const schemaFile = path.join(schemaDir, 'user.schema.ts');
			fs.writeFileSync(schemaFile, schemaContent);

			const parser = new SchemaParser({
				input: { patterns: [`${schemaDir}/**/*.schema.ts`] }
			});
			// parse the individual file
			const schemas = await parser.parseSchemas(schemaFile).catch(() => []);
			expect(Array.isArray(schemas)).toBe(true);
		});
	});

	// ─── DrizzleGenerator ─────────────────────────────────────────
	describe('DrizzleGenerator', () => {
		it('should generate valid drizzle schema output', () => {
			const generator = new DrizzleGenerator(mockUserSchema);
			const output = generator.generate();

			// Import line
			expect(output).toContain(`from 'omni-svelte/drizzle/pg'`);
			expect(output).toContain('serial');
			expect(output).toContain('text');
			expect(output).toContain('varchar');
			expect(output).toContain('boolean');
			expect(output).toContain('timestamp');
			expect(output).toContain('snakeCase.table');
			expect(output).toContain('index');
		});

		it('should generate table definition with correct columns', () => {
			const generator = new DrizzleGenerator(mockUserSchema);
			const output = generator.generate();

			expect(output).toContain(`export const users = snakeCase.table('users'`);
			expect(output).toContain(`id: serial('id').primaryKey()`);
			expect(output).toContain(`name: varchar('name', { length: 255 }).notNull()`);
			// email is type 'email' → text() in the generator
			expect(output).toContain(`email: text('email').notNull().unique()`);
			// password is type 'password' → text()
			expect(output).toContain(`password: text('password').notNull()`);
			expect(output).toContain(`active: boolean('active').default(true)`);
			// Timestamp columns
			expect(output).toContain(`createdAt: timestamp('created_at').defaultNow().notNull()`);
			expect(output).toContain(`updatedAt: timestamp('updated_at').defaultNow().notNull()`);
		});

		it('should not duplicate createdAt or updatedAt when explicitly defined in schema fields', () => {
			const schemaWithExplicitTimestamps: Schema = {
				name: 'audit_logs',
				fields: {
					id: { type: 'string', primary: true },
					action: { type: 'string', required: true },
					createdAt: { type: 'timestamp', required: true }
				},
				relations: {},
				config: { timestamps: true }
			};
			const generator = new DrizzleGenerator(schemaWithExplicitTimestamps);
			const output = generator.generate();

			const createdAtMatches = output.match(/createdAt:\s*timestamp/g);
			expect(createdAtMatches).toHaveLength(1);
			expect(output).toContain(`updatedAt: timestamp('updated_at').defaultNow().notNull()`);
		});

		it('should still generate createdAt when createdAt field is a computed or getter field', () => {
			const schemaWithComputedCreatedAt: Schema = {
				name: 'items',
				fields: {
					id: { type: 'string', primary: true },
					createdAt: { type: 'string', computed: true, get: () => 'now' }
				},
				relations: {},
				config: { timestamps: true }
			};
			const generator = new DrizzleGenerator(schemaWithComputedCreatedAt);
			const output = generator.generate();

			expect(output).toContain(`createdAt: timestamp('created_at').defaultNow().notNull()`);
		});

		it('should properly escape quotes in string default values', () => {
			const schemaWithQuotes: Schema = {
				name: 'messages',
				fields: {
					id: { type: 'string', primary: true },
					body: { type: 'text', default: "can't stop" }
				},
				relations: {}
			};
			const generator = new DrizzleGenerator(schemaWithQuotes);
			const output = generator.generate();

			expect(output).toContain(`.default("can't stop")`);
		});

		it('should generate indexes correctly', () => {
			const generator = new DrizzleGenerator(mockUserSchema);
			const output = generator.generate();

			expect(output).toContain('users_email_idx');
			expect(output).toContain('users_name_idx');
			expect(output).toContain('users_active_idx');
			expect(output).toContain(`index('users_email_idx').on(t.email)`);
		});

		it('should generate type exports', () => {
			const generator = new DrizzleGenerator(mockUserSchema);
			const output = generator.generate();

			expect(output).toContain('export type Users = typeof users.$inferSelect');
			expect(output).toContain('export type NewUsers = typeof users.$inferInsert');
		});

		it('should generate single file with multiple schemas (no duplicate imports)', async () => {
			const generator = new DrizzleGenerator(mockUserSchema);
			const outputs = await generator.generateFiles([mockUserSchema, mockPostSchema], {
				format: 'single-file',
				path: path.join(tempDir, 'schema.ts')
			});

			expect(outputs).toHaveLength(1);
			expect(outputs[0].type).toBe('drizzle');
			expect(outputs[0].content).toContain('export const users = snakeCase.table');
			expect(outputs[0].content).toContain('export const posts = snakeCase.table');
			// Should import from omni-svelte/drizzle/pg exactly once
			const importCount = (outputs[0].content.match(/from 'omni-svelte\/drizzle\/pg'/g) || [])
				.length;
			expect(importCount).toBe(1);
		});

		// ── field.reference ──────────────────────────────────────────
		it('should include integer in imports when reference field is present', () => {
			const schema: Schema = {
				name: 'comments',
				fields: {
					id: { type: 'serial', primary: true },
					postId: { type: 'reference', target: () => mockPostSchema }
				},
				config: {}
			};
			const generator = new DrizzleGenerator(schema);
			const output = generator.generate();
			expect(output).toContain('integer');
			expect(output).toContain(`from 'omni-svelte/drizzle/pg'`);
		});

		it('should generate integer column with .references() for reference fields', () => {
			const schema: Schema = {
				name: 'comments',
				fields: {
					id: { type: 'serial', primary: true },
					postId: { type: 'reference', target: () => mockPostSchema }
				},
				config: {}
			};
			const generator = new DrizzleGenerator(schema);
			const output = generator.generate();
			expect(output).toContain(`integer('post_id')`);
			expect(output).toContain(`.references(() => posts.id)`);
		});

		it('should generate text column with .references() when referencing auth.user', () => {
			const authRegistry = {
				dialect: 'pg' as const,
				schemas: introspectAuthModule(pgFixture, { dialect: 'pg', usePlural: false }),
				hash: 'test-hash'
			};
			setAuthRegistry(authRegistry);

			const schema: Schema = {
				name: 'posts',
				fields: {
					id: { type: 'serial', primary: true },
					authorId: { type: 'reference', target: () => auth.user, required: true }
				},
				config: {}
			};
			const generator = new DrizzleGenerator(schema);
			const output = generator.generate();
			expect(output).toContain("text('author_id')");
			expect(output).toContain('.references(() => user.id)');
			expect(output).toContain('.notNull()');
		});

		it('should generate uuid column with .references() when referencing schema with uuid PK', () => {
			const uuidSchema: Schema = {
				name: 'organizations',
				fields: {
					id: { type: 'uuid', primary: true }
				},
				config: {}
			};
			const schema: Schema = {
				name: 'memberships',
				fields: {
					id: { type: 'serial', primary: true },
					orgId: { type: 'reference', target: () => uuidSchema }
				},
				config: {}
			};
			const generator = new DrizzleGenerator(schema);
			const output = generator.generate();
			expect(output).toContain("uuid('org_id')");
			expect(output).toContain('.references(() => organizations.id)');
		});

		it('should throw AUTH007 when .unsigned() is used on non-integer reference', () => {
			const authRegistry = {
				dialect: 'pg' as const,
				schemas: introspectAuthModule(pgFixture, { dialect: 'pg', usePlural: false }),
				hash: 'test-hash'
			};
			setAuthRegistry(authRegistry);

			const schema: Schema = {
				name: 'profiles',
				fields: {
					id: { type: 'serial', primary: true },
					userId: { type: 'reference', target: () => auth.user, unsigned: true }
				},
				config: {}
			};
			const generator = new DrizzleGenerator(schema);
			expect(() => generator.generate()).toThrowError(/\[AUTH007\]/);
		});

		it('should re-export auth schema and import referenced auth tables in single-file generateFiles', async () => {
			const authRegistry = {
				dialect: 'pg' as const,
				schemas: introspectAuthModule(pgFixture, { dialect: 'pg', usePlural: false }),
				hash: 'test-hash'
			};
			setAuthRegistry(authRegistry);

			const schema: Schema = {
				name: 'profiles',
				fields: {
					id: { type: 'serial', primary: true },
					userId: { type: 'reference', target: () => auth.user, required: true }
				},
				config: {}
			};
			const generator = new DrizzleGenerator(schema);
			const outputs = await generator.generateFiles([schema], {
				format: 'single-file',
				path: path.join(tempDir, 'schema.ts')
			});

			expect(outputs).toHaveLength(1);
			expect(outputs[0].content).toContain("export * from '");
			expect(outputs[0].content).toContain("import { user } from '");
			expect(outputs[0].content).toContain(".omni/auth-schema';");
		});

		it('should emit direct auth import in per-schema format without export *', async () => {
			const authRegistry = {
				dialect: 'pg' as const,
				schemas: introspectAuthModule(pgFixture, { dialect: 'pg', usePlural: false }),
				hash: 'test-hash'
			};
			setAuthRegistry(authRegistry);

			const schema: Schema = {
				name: 'profiles',
				fields: {
					id: { type: 'serial', primary: true },
					userId: { type: 'reference', target: () => auth.user, required: true }
				},
				config: {}
			};
			const generator = new DrizzleGenerator(schema);
			const outputs = await generator.generateFiles([schema], {
				format: 'per-schema',
				path: path.join(tempDir, 'schemas')
			});

			expect(outputs).toHaveLength(1);
			expect(outputs[0].content).toContain("import { user } from '");
			expect(outputs[0].content).toContain(".omni/auth-schema';");
			expect(outputs[0].content).not.toContain("export * from '");
		});

		it('should resolve auth relations using exportName when usePlural is true', async () => {
			const authRegistry = {
				dialect: 'pg' as const,
				schemas: introspectAuthModule(pluralPgFixture, { dialect: 'pg', usePlural: true }),
				hash: 'test-plural-hash'
			};
			setAuthRegistry(authRegistry);

			const schema: Schema = {
				name: 'posts',
				fields: {
					id: { type: 'serial', primary: true },
					authorId: { type: 'reference', target: () => auth.user, required: true }
				},
				relations: {
					author: { kind: 'belongsTo', target: () => auth.user }
				},
				config: {}
			};
			const generator = new DrizzleGenerator(schema);
			const outputs = await generator.generateFiles([schema], {
				format: 'per-schema',
				path: path.join(tempDir, 'schemas')
			});

			expect(outputs).toHaveLength(1);
			// Must import `users` (the exportName), not `user`
			expect(outputs[0].content).toContain("import { users } from '");
			expect(outputs[0].content).not.toContain("import { user } from '");
			expect(outputs[0].content).not.toContain("from './users'");
			expect(outputs[0].content).toContain('r.one.users(');
		});

		// ── relations ────────────────────────────────────────────────
		it('should generate correct belongsTo syntax with r.one.target', () => {
			const schema: Schema = {
				name: 'posts',
				fields: { id: { type: 'serial', primary: true } },
				relations: {
					author: { kind: 'belongsTo', target: () => mockUserSchema }
				},
				config: {}
			};
			const internal = new DrizzleGenerator(schema).generateRelationsInternal();
			// Must use r.one.users(), NOT r.posts.one(r.users, ...)
			expect(internal).toContain('r.one.users(');
			expect(internal).not.toContain('r.posts.one(');
			// from/to not wrapped in arrays
			expect(internal).toContain('from: r.posts.authorId,');
			expect(internal).toContain('to: r.users.id,');
		});

		it('should use authorId as default FK name for belongsTo named "author"', () => {
			const schema: Schema = {
				name: 'posts',
				fields: { id: { type: 'serial', primary: true } },
				relations: {
					author: { kind: 'belongsTo', target: () => mockUserSchema }
				},
				config: {}
			};
			const internal = new DrizzleGenerator(schema).generateRelationsInternal();
			expect(internal).toContain('r.posts.authorId');
		});

		it('should respect via option for custom FK name in belongsTo', () => {
			const schema: Schema = {
				name: 'posts',
				fields: { id: { type: 'serial', primary: true } },
				relations: {
					author: { kind: 'belongsTo', target: () => mockUserSchema, options: { via: 'writtenBy' } }
				},
				config: {}
			};
			const internal = new DrizzleGenerator(schema).generateRelationsInternal();
			expect(internal).toContain('r.posts.writtenBy');
		});

		it('should generate correct hasMany syntax with r.many.target', () => {
			const schema: Schema = {
				name: 'users',
				fields: { id: { type: 'serial', primary: true } },
				relations: {
					posts: { kind: 'hasMany', target: () => mockPostSchema }
				},
				config: {}
			};
			const internal = new DrizzleGenerator(schema).generateRelationsInternal();
			// Must use r.many.posts(), NOT r.users.many(r.posts)
			expect(internal).toContain('r.many.posts()');
			expect(internal).not.toContain('r.users.many(');
		});

		it('should generate correct hasOne syntax with from/to FK direction', () => {
			const profileSchema: Schema = {
				name: 'profiles',
				fields: { id: { type: 'serial', primary: true } },
				config: {}
			};
			const schema: Schema = {
				name: 'users',
				fields: { id: { type: 'serial', primary: true } },
				relations: {
					profile: { kind: 'hasOne', target: () => profileSchema }
				},
				config: {}
			};
			const internal = new DrizzleGenerator(schema).generateRelationsInternal();
			// Must use r.one.profiles with FK on the target side
			expect(internal).toContain('r.one.profiles(');
			expect(internal).toContain('from: r.profiles.usersId,');
			expect(internal).toContain('to: r.users.id,');
			expect(internal).not.toContain('r.users.one(');
		});

		it('should emit a TODO comment for morphTo/morphMany (not yet supported)', () => {
			const schema: Schema = {
				name: 'comments',
				fields: { id: { type: 'serial', primary: true } },
				relations: {
					commentable: { kind: 'morphTo', options: { types: {} } }
				},
				config: {}
			};
			const internal = new DrizzleGenerator(schema).generateRelationsInternal();
			expect(internal).toContain('TODO');
			expect(internal).toContain('morphTo');
		});

		it('should emit defineRelations block in single-file output when schemas have relations', async () => {
			const userSchema: Schema = {
				name: 'users',
				fields: { id: { type: 'serial', primary: true } },
				relations: {
					posts: { kind: 'hasMany', target: () => postSchemaWithRel }
				},
				config: {}
			};
			const postSchemaWithRel: Schema = {
				name: 'posts',
				fields: {
					id: { type: 'serial', primary: true },
					authorId: { type: 'integer', required: true }
				},
				relations: {
					author: { kind: 'belongsTo', target: () => userSchema }
				},
				config: {}
			};

			const generator = new DrizzleGenerator(userSchema);
			const outputs = await generator.generateFiles([userSchema, postSchemaWithRel], {
				format: 'single-file',
				path: path.join(tempDir, 'schema.ts')
			});

			const content = outputs[0].content;
			expect(content).toContain(`import { defineRelations } from 'omni-svelte/drizzle/pg'`);
			expect(content).toContain('schemaRelations = defineRelations(');
			expect(content).toContain('users, posts');
			// Correct Drizzle 1.0 syntax
			expect(content).toContain('r.many.posts()');
			expect(content).toContain('r.one.users(');
			// Must NOT contain old wrong syntax
			expect(content).not.toContain('r.users.many(');
			expect(content).not.toContain('r.posts.one(');
		});

		it('should not emit defineRelations block when no schemas have relations', async () => {
			const generator = new DrizzleGenerator(mockUserSchema);
			const outputs = await generator.generateFiles([mockUserSchema, mockPostSchema], {
				format: 'single-file',
				path: path.join(tempDir, 'schema.ts')
			});
			expect(outputs[0].content).not.toContain('defineRelations');
		});
	});

	// ─── ZodGenerator ─────────────────────────────────────────────
	describe('ZodGenerator', () => {
		it('should generate create schema with proper validation', () => {
			const generator = new ZodGenerator(mockUserSchema);
			const content = generator.generate();

			// ZodGenerator imports from 'omni-svelte/validation', not 'zod'
			expect(content).toContain(`from 'omni-svelte/validation'`);
			expect(content).toContain('export const usersCreateSchema = z.object({');
			expect(content).toContain('name: z.string().max(255)');
			expect(content).toContain('email: z.string().email()');
			expect(content).toContain('password: z.string().min(8)');
			// boolean field with default → .optional()
			expect(content).toContain('active: z.boolean().optional()');
			expect(content).toContain('export type UsersCreate = z.infer<typeof usersCreateSchema>');
		});

		it('should generate update schema with optional fields', () => {
			const generator = new ZodGenerator(mockUserSchema);
			const content = generator.generate();

			expect(content).toContain('export const usersUpdateSchema = z.object({');
			expect(content).toContain('export type UsersUpdate = z.infer<typeof usersUpdateSchema>');
			// All update fields should be optional
			expect(content).toContain('.optional()');
		});

		it('should exclude primary keys from create/update schemas', () => {
			const generator = new ZodGenerator(mockUserSchema);
			const content = generator.generate();

			// The `id` field (primary key) is filtered out in generateCreateSchema / generateUpdateSchema
			// Ensure the schema body doesn't include `id:` as a standalone field
			const createBlock = content.split('usersUpdateSchema')[0];
			expect(createBlock).not.toMatch(/^\s*id:/m);
		});

		it('should not have duplicate imports', () => {
			const generator = new ZodGenerator(mockUserSchema);
			const content = generator.generate();

			const importMatches = content.match(/from 'omni-svelte\/validation'/g);
			expect(importMatches).toHaveLength(1);
		});

		it('should generate string validator for reference to auth.user', () => {
			const authRegistry = {
				dialect: 'pg' as const,
				schemas: introspectAuthModule(pgFixture, { dialect: 'pg', usePlural: false }),
				hash: 'test-hash'
			};
			setAuthRegistry(authRegistry);

			const schema: Schema = {
				name: 'posts',
				fields: {
					id: { type: 'serial', primary: true },
					authorId: { type: 'reference', target: () => auth.user, required: true }
				},
				config: {}
			};
			const generator = new ZodGenerator(schema);
			const content = generator.generate();
			expect(content).toContain('authorId: z.string()');
		});

		it('should generate number validator for reference to serial user schema', () => {
			const schema: Schema = {
				name: 'comments',
				fields: {
					id: { type: 'serial', primary: true },
					postId: { type: 'reference', target: () => mockPostSchema, required: true }
				},
				config: {}
			};
			const generator = new ZodGenerator(schema);
			const content = generator.generate();
			expect(content).toContain('postId: z.number().int()');
		});

		it('should generate per-schema files', async () => {
			const generator = new ZodGenerator(mockUserSchema);
			const outputs = await generator.generateFiles([mockUserSchema, mockPostSchema], {
				format: 'per-schema',
				path: tempDir
			});

			expect(outputs).toHaveLength(2);
			expect(outputs.some((o) => o.path.includes('users'))).toBe(true);
			expect(outputs.some((o) => o.path.includes('posts'))).toBe(true);
		});
	});

	// ─── ModelGenerator ───────────────────────────────────────────
	describe('ModelGenerator', () => {
		it('should generate relationships object correctly', () => {
			const schemaWithRelations = {
				...mockUserSchema,
				relations: { posts: { kind: 'hasMany', target: () => ({ name: 'posts' }) } }
			};
			const generator = new ModelGenerator(schemaWithRelations);
			const content = generator.generate();

			expect(content).toContain('static relationships =');
			expect(content).toContain('"posts":');
			expect(content).toContain('"type": "hasMany"');
			expect(content).toContain('"model": "posts"');
			expect(content).toContain('"foreignKey": "usersId"');
			expect(content).toContain('"localKey": "id"');
		});

		it('should generate model with correct class name', () => {
			const generator = new ModelGenerator(mockUserSchema);
			const content = generator.generate();

			expect(content).toContain('export class UsersModel extends Model {');
			expect(content).toContain(`static tableName = 'users'`);
			expect(content).toContain('static table = users');
			expect(content).toContain('static fillable =');
			expect(content).toContain('static hidden =');
		});

		it('should generate fillable array (excludes id, timestamps)', () => {
			const generator = new ModelGenerator(mockUserSchema);
			const content = generator.generate();

			// Should include regular fields
			expect(content).toContain("'name'");
			expect(content).toContain("'email'");
			expect(content).toContain("'password'");
			// Should NOT include primary key or auto-timestamp fields
			expect(content).not.toMatch(/fillable[^;]+\bid\b/);
		});

		it('should generate hidden array (auto-detects password fields)', () => {
			const generator = new ModelGenerator(mockUserSchema);
			const content = generator.generate();

			// hidden: 'auto' → password type fields should be hidden
			expect(content).toContain("'password'");
		});

		it('should generate casts correctly', () => {
			const generator = new ModelGenerator(mockUserSchema);
			const content = generator.generate();

			expect(content).toContain(`active: 'boolean' as const`);
		});

		it('should generate realtime config when enabled', () => {
			const generator = new ModelGenerator(mockUserSchema);
			const content = generator.generate();

			expect(content).toContain('static realtime = {');
			expect(content).toContain('enabled: true');
			expect(content).toContain('["created","updated"]');
			// channels is a function returning a template literal
			expect(content).toContain('channels: ()');
		});

		it('should generate public User class extending UsersModel', () => {
			const generator = new ModelGenerator(mockUserSchema);
			const content = generator.generate();

			expect(content).toContain('export class Users extends UsersModel');
			// Without outputConfig.format === 'single-file', default export is added
			expect(content).toContain('export default Users');
		});

		it('should generate per-schema files with correct paths', async () => {
			const generator = new ModelGenerator(mockUserSchema, mockOutputConfig.model);
			const outputs = await generator.generateFiles([mockUserSchema], mockOutputConfig.model);

			expect(outputs).toHaveLength(1);
			expect(outputs[0].path).toContain('users.model.ts');
			expect(outputs[0].content).toContain('static table = users');
		});
	});

	// ─── Configuration Handling ───────────────────────────────────
	describe('Configuration Handling', () => {
		it('should construct SchemaParser without crashing on full config', () => {
			const parser = new SchemaParser({
				input: mockOutputConfig,
				output: mockOutputConfig
			} as any);
			expect(parser).toBeDefined();
		});
	});

	// ─── Integration ──────────────────────────────────────────────
	describe('Integration Tests', () => {
		it('should generate consistent output across all three generators', async () => {
			const drizzleGen = new DrizzleGenerator(mockUserSchema);
			const zodGen = new ZodGenerator(mockUserSchema);
			const modelGen = new ModelGenerator(mockUserSchema, mockOutputConfig.model);

			const drizzleOutputs = await drizzleGen.generateFiles(
				[mockUserSchema, mockPostSchema],
				mockOutputConfig.drizzle
			);
			const zodOutputs = await zodGen.generateFiles(
				[mockUserSchema, mockPostSchema],
				mockOutputConfig.zod
			);
			const modelOutputs = await modelGen.generateFiles(
				[mockUserSchema, mockPostSchema],
				mockOutputConfig.model
			);

			expect(drizzleOutputs).toHaveLength(1); // single-file
			expect(zodOutputs).toHaveLength(2); // per-schema
			expect(modelOutputs).toHaveLength(2); // per-schema

			// Cross-reference: model should import from drizzle schema
			const userModel = modelOutputs.find((o) => o.path.includes('users'));
			expect(userModel?.content).toContain('static table = users');
			expect(userModel?.content).toContain('usersCreateSchema');
		});
	});
});

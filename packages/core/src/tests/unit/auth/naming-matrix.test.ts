import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect, afterEach } from 'vite-plus/test';
import { twoFactor } from 'better-auth/plugins';
import {
	generateDrizzleSchemaCode,
	hashAuthConfig,
	saveMetadata
} from '../../../runtime/auth/schema-generator.js';
import {
	loadAuthSchemaModule,
	introspectAuthModule,
	renderSchemaDts
} from '../../../runtime/auth/registry.js';
import { AuthSchemaSync } from '../../../runtime/auth/auth-sync.js';

const dialects = ['pg', 'mysql', 'sqlite'] as const;
const casings = [true, false] as const;
const pluralities = [false, true] as const;

describe('auth naming matrix', () => {
	const roots: string[] = [];

	afterEach(async () => {
		await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
	});

	it.each(
		dialects.flatMap((dialect) =>
			casings.flatMap((camelCase) =>
				pluralities.map((usePlural) => ({ dialect, camelCase, usePlural }))
			)
		)
	)(
		'keeps canonical registry keys, .d.ts, and auth-sync names for $dialect camelCase=$camelCase usePlural=$usePlural',
		async ({ dialect, camelCase, usePlural }) => {
			const root = await mkdtemp(join(tmpdir(), 'omni-naming-matrix-'));
			roots.push(root);
			await mkdir(join(root, '.omni'), { recursive: true });

			const adapterConfig = { provider: dialect, camelCase, usePlural };
			const authOptions = { user: {}, plugins: [twoFactor()] };
			const code = await generateDrizzleSchemaCode(
				authOptions,
				'.omni/auth-schema.ts',
				adapterConfig
			);
			const schemaPath = join(root, '.omni/auth-schema.ts');
			await writeFile(schemaPath, code, 'utf-8');
			saveMetadata(root, hashAuthConfig(authOptions, adapterConfig), adapterConfig);

			if (camelCase) {
				expect(code).not.toContain('"email_verified"');
			} else {
				expect(code).toContain('"email_verified"');
			}

			const mod = await loadAuthSchemaModule(schemaPath);
			const registry = introspectAuthModule(mod, { dialect, usePlural });
			expect([...registry.keys()].sort()).toEqual([
				'account',
				'session',
				'twoFactor',
				'user',
				'verification'
			]);

			// Registry keys stay canonical camelCase singular even when DB identifiers
			// are snake_case and/or plural.
			const user = registry.get('user')!;
			expect(user.key).toBe('user');
			expect(user.tableName).toBe(usePlural ? 'users' : 'user');

			const twoFactorTable = registry.get('twoFactor')!;
			expect(twoFactorTable.key).toBe('twoFactor');
			const expectedTwoFactorDbTable = usePlural
				? camelCase
					? 'twoFactors'
					: 'two_factors'
				: camelCase
					? 'twoFactor'
					: 'two_factor';
			expect(twoFactorTable.tableName).toBe(expectedTwoFactorDbTable);

			const dts = renderSchemaDts({ dialect, schemas: registry, hash: 'test' });
			expect(dts).toContain('"user": true;');
			expect(dts).toContain('"account": true;');
			expect(dts).toContain('"twoFactor": true;');
			expect(dts).not.toContain('"users": true;');
			expect(dts).not.toContain('"two_factor": true;');
			expect(dts).not.toContain('"two_factors": true;');

			const sync = new AuthSchemaSync(root);
			const parsed = await (sync as any).parseSchema();
			expect([...parsed.keys()].sort()).toEqual([
				'account',
				'session',
				'twoFactor',
				'user',
				'verification'
			]);
			expect(parsed.get('user').columns.has('emailVerified')).toBe(true);
		}
	);

	it('preserves auth table names naturally ending in s when usePlural is false', async () => {
		const root = await mkdtemp(join(tmpdir(), 'omni-naming-jwks-'));
		roots.push(root);
		await mkdir(join(root, '.omni'), { recursive: true });

		await writeFile(
			join(root, '.omni/auth-schema.ts'),
			`import { pgTable, text } from "omni-svelte/drizzle/pg";
export const jwks = pgTable("jwks", { id: text("id").primaryKey() });
export const twoFactor = pgTable("two_factor", { id: text("id").primaryKey() });
`,
			'utf-8'
		);
		saveMetadata(root, 'test-hash', { provider: 'pg', camelCase: false, usePlural: false });

		const sync = new AuthSchemaSync(root);
		const parsed = await (sync as any).parseSchema();
		expect([...parsed.keys()].sort()).toEqual(['jwks', 'twoFactor']);
	});
});

import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect, afterEach } from 'vite-plus/test';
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
			const code = await generateDrizzleSchemaCode(
				{ user: {}, plugins: [] },
				'.omni/auth-schema.ts',
				adapterConfig
			);
			const schemaPath = join(root, '.omni/auth-schema.ts');
			await writeFile(schemaPath, code, 'utf-8');
			saveMetadata(root, hashAuthConfig({}, adapterConfig), adapterConfig);

			const mod = await loadAuthSchemaModule(schemaPath);
			const registry = introspectAuthModule(mod, { dialect, usePlural });
			expect([...registry.keys()].sort()).toEqual(['account', 'session', 'user', 'verification']);

			// Registry keys stay canonical camelCase singular even when DB identifiers
			// are snake_case and/or plural.
			const user = registry.get('user')!;
			expect(user.key).toBe('user');
			const expectedDbTable = usePlural
				? camelCase
					? 'users'
					: 'users'
				: camelCase
					? 'user'
					: 'user';
			expect(user.tableName).toBe(expectedDbTable);

			const dts = renderSchemaDts({ dialect, schemas: registry, hash: 'test' });
			expect(dts).toContain('"user": true;');
			expect(dts).toContain('"account": true;');
			expect(dts).not.toContain('"users": true;');

			const sync = new AuthSchemaSync(root);
			const parsed = await (sync as any).parseSchema();
			expect([...parsed.keys()].sort()).toEqual(['account', 'session', 'user', 'verification']);
			expect(parsed.get('user').columns.has('emailVerified')).toBe(true);
		}
	);
});

import { mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect, beforeEach, afterEach } from 'vite-plus/test';
import {
	SCHEMA_GENERATOR_VERSION,
	generateDrizzleSchemaCode,
	getAuthSchema,
	hashAuthConfig,
	normalizeBigintFields,
	saveMetadata,
	shouldRegenerateSchema
} from '../../../runtime/auth/schema-generator.js';
import { is, Table } from 'drizzle-orm';
import { generateAuthConfig } from '../../../runtime/auth/generator.js';
import { runtime_directory } from '../../../utils/index.js';

describe('relations-v2 auth schema generation', () => {
	it.each(['pg', 'mysql', 'sqlite'] as const)(
		'emits defineRelationsPart and rewrites drizzle imports for %s',
		async (provider) => {
			const code = await generateDrizzleSchemaCode(
				{ user: {}, plugins: [] },
				`.omni/auth-schema.${provider}.ts`,
				{ provider }
			);

			expect(code).toContain('defineRelationsPart');
			expect(code).toContain('export const authRelations = defineRelationsPart(');
			expect(code).toContain(`from "omni-svelte/drizzle/${provider}"`);
			expect(code).not.toMatch(/from\s+["']drizzle-orm(?:\/[a-z]+-core)?["']/);
			expect(code).not.toMatch(/import\s*\{[^}]*\brelations\b[^}]*\}\s*from/);
		}
	);

	it('defaults to snake_case DB columns with camelCase TS properties when camelCase is omitted', async () => {
		const code = await generateDrizzleSchemaCode(
			{ user: {}, plugins: [] },
			'.omni/auth-schema.ts',
			{ provider: 'pg' }
		);

		expect(code).toContain('emailVerified');
		expect(code).toContain('createdAt');
		expect(code).toContain('"email_verified"');
		expect(code).toContain('"created_at"');
		expect(code).toContain('"user_id"');
	});

	it('emits camelCase DB columns when camelCase is true', async () => {
		const code = await generateDrizzleSchemaCode(
			{ user: {}, plugins: [] },
			'.omni/auth-schema.ts',
			{ provider: 'pg', camelCase: true }
		);

		expect(code).toContain('emailVerified');
		expect(code).not.toContain('"email_verified"');
		expect(code).not.toContain('"created_at"');
	});

	it('emits plural table names when usePlural is true', async () => {
		const code = await generateDrizzleSchemaCode(
			{ user: {}, plugins: [] },
			'.omni/auth-schema.ts',
			{ provider: 'pg', usePlural: true }
		);

		expect(code).toContain('export const users = pgTable(');
		expect(code).toContain('export const sessions = pgTable(');
	});

	it('normalizes legacy fieldConfig.mode === "bigint" to bigint: true without mutating input', async () => {
		const input = {
			user: {
				additionalFields: {
					quota: { type: 'number', fieldConfig: { mode: 'bigint' } },
					alreadyBig: { type: 'number', bigint: true },
					retries: { type: 'number' }
				}
			},
			plugins: [
				{
					id: 'custom',
					schema: {
						customTable: {
							fields: {
								counter: { type: 'number', fieldConfig: { mode: 'bigint' } }
							}
						}
					}
				}
			]
		};

		const normalized = normalizeBigintFields(input);
		expect(normalized.user.additionalFields.quota.bigint).toBe(true);
		expect(normalized.user.additionalFields.alreadyBig.bigint).toBe(true);
		expect(normalized.user.additionalFields.retries.bigint).toBeUndefined();
		expect(normalized.plugins[0].schema.customTable.fields.counter.bigint).toBe(true);
		expect((input.user.additionalFields.quota as any).bigint).toBeUndefined();

		const pgCode = await generateDrizzleSchemaCode(
			{
				user: {
					additionalFields: {
						quota: { type: 'number', fieldConfig: { mode: 'bigint' } }
					}
				}
			},
			'.omni/auth-schema.ts',
			{ provider: 'pg' }
		);
		expect(pgCode).toContain('bigint("quota", { mode: "number" })');
	});
});

describe('auth schema cache invalidation', () => {
	let tmpDir: string;

	beforeEach(async () => {
		tmpDir = await mkdtemp(join(tmpdir(), 'omni-auth-meta-'));
		await mkdir(join(tmpDir, '.omni'), { recursive: true });
	});

	afterEach(async () => {
		await rm(tmpDir, { recursive: true, force: true });
	});

	it('changes hash when camelCase, usePlural, or provider change', () => {
		const base = hashAuthConfig({}, { provider: 'pg', camelCase: true, usePlural: false });
		expect(hashAuthConfig({}, { provider: 'pg', camelCase: false, usePlural: false })).not.toBe(
			base
		);
		expect(hashAuthConfig({}, { provider: 'pg', camelCase: true, usePlural: true })).not.toBe(base);
		expect(hashAuthConfig({}, { provider: 'mysql', camelCase: true, usePlural: false })).not.toBe(
			base
		);
	});

	it('regenerates when metadata version is stale even if configHash matches', async () => {
		const hash = hashAuthConfig({}, { provider: 'pg', camelCase: true, usePlural: false });
		await writeFile(
			join(tmpDir, '.omni/auth-schema.meta.json'),
			JSON.stringify({ configHash: hash, generatedAt: Date.now(), version: '1.0' }),
			'utf-8'
		);

		expect(shouldRegenerateSchema(tmpDir, hash)).toBe(true);

		saveMetadata(tmpDir, hash);
		const saved = JSON.parse(await readFile(join(tmpDir, '.omni/auth-schema.meta.json'), 'utf-8'));
		expect(saved.version).toBe(SCHEMA_GENERATOR_VERSION);
		expect(shouldRegenerateSchema(tmpDir, hash)).toBe(false);
	});

	it('returns Drizzle tables in production mode for Better Auth 1.7 schema validation', async () => {
		const config = { emailAndPassword: { enabled: true }, plugins: [] };
		const adapterConfig = { provider: 'pg' as const, camelCase: true, usePlural: false };
		const code = await generateDrizzleSchemaCode(config, '.omni/auth-schema.ts', adapterConfig);
		await writeFile(join(tmpDir, '.omni/auth-schema.ts'), code, 'utf-8');
		saveMetadata(tmpDir, hashAuthConfig(config, adapterConfig));

		const schema = await getAuthSchema(tmpDir, config, false, adapterConfig);

		expect(is(schema.user, Table)).toBe(true);
		expect(schema.user.emailVerified).toBeDefined();
		expect(is(schema.session, Table)).toBe(true);
	});
});

describe('generated auth config for Better Auth 1.7', () => {
	it('emits adapterConfig with camelCase/usePlural/provider and imports apiKey from @better-auth/api-key', async () => {
		const configFile = join(runtime_directory, 'auth/__generated__/config.js');
		const clientConfigFile = join(runtime_directory, 'auth/__generated__/client-config.js');
		const prevConfig = await readFile(configFile, 'utf-8').catch(() => null);
		const prevClientConfig = await readFile(clientConfigFile, 'utf-8').catch(() => null);

		try {
			await generateAuthConfig(
				{
					camelCase: false,
					usePlural: true,
					plugins: { apiKey: true }
				},
				{ provider: 'sqlite' }
			);

			const content = await readFile(configFile, 'utf-8');
			expect(content).toContain("import { apiKey } from '@better-auth/api-key';");
			expect(content).not.toMatch(
				/import\s*\{[^}]*\bapiKey\b[^}]*\}\s*from\s*'better-auth\/plugins'/
			);
			expect(content).toContain('export const adapterConfig = {');
			expect(content).toContain('"provider": "sqlite"');
			expect(content).toContain('"camelCase": false');
			expect(content).toContain('"usePlural": true');
		} finally {
			if (prevConfig !== null) await writeFile(configFile, prevConfig, 'utf-8');
			else await rm(configFile, { force: true });
			if (prevClientConfig !== null) await writeFile(clientConfigFile, prevClientConfig, 'utf-8');
			else await rm(clientConfigFile, { force: true });
		}
	});
});

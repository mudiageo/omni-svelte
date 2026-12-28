import { describe, it, expect, vi } from 'vite-plus/test';
import { omniSvelte, omni } from '../../vite/index';

// mock sveltekit to prevent it from trying to do real vite resolution
vi.mock('@sveltejs/kit/vite', () => ({
	sveltekit: vi.fn((opts) => ({ name: 'sveltekit', options: opts }))
}));

describe('omniSvelte Vite plugin', () => {
	it('auto-enables kit.experimental.remoteFunctions and compilerOptions.experimental.async', () => {
		const plugins = omniSvelte();
		// Find the sveltekit plugin instance (which we mocked to return its options)
		const kitPlugin = plugins.find((p: any) => p.name === 'sveltekit') as any;

		expect(kitPlugin).toBeDefined();
		expect(kitPlugin.options.experimental.remoteFunctions).toBe(true);
		expect(kitPlugin.options.compilerOptions.experimental.async).toBe(true);
	});

	it('warns and respects explicit false values for experimental flags', () => {
		const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

		const plugins = omniSvelte({
			kit: {
				experimental: { remoteFunctions: false }
			},
			compilerOptions: {
				experimental: { async: false }
			}
		} as any);

		const kitPlugin = plugins.find((p: any) => p.name === 'sveltekit') as any;

		expect(kitPlugin.options.experimental.remoteFunctions).toBe(false);
		expect(kitPlugin.options.compilerOptions.experimental.async).toBe(false);

		expect(warnSpy).toHaveBeenCalledWith(
			expect.stringContaining('kit.experimental.remoteFunctions is explicitly set to false')
		);
		expect(warnSpy).toHaveBeenCalledWith(
			expect.stringContaining('compilerOptions.experimental.async is explicitly set to false')
		);

		warnSpy.mockRestore();
	});

	it('includes omni core plugins', () => {
		const plugins = omniSvelte();
		expect(plugins.find((p: any) => p.name === 'omni-svelte')).toBeDefined();
		expect(plugins.find((p: any) => p.name === 'vite-plugin-omni-db-drivers')).toBeDefined();
		expect(plugins.find((p: any) => p.name === 'vite-plugin-omni-virtual-aliases')).toBeDefined();
	});

	it('bundles only the active dialect drivers from Omni and keeps inactive dialects external', () => {
		const plugins = omniSvelte({ database: { dialect: 'pg' } } as any);
		const core = plugins.find((p: any) => p.name === 'omni-svelte') as any;
		const drivers = plugins.find((p: any) => p.name === 'vite-plugin-omni-db-drivers') as any;
		const coreConfig = core.config();
		const driverConfig = drivers.config({});

		expect(driverConfig.define.__OMNI_DB_DIALECT__).toBe('"pg"');
		expect(driverConfig.resolve.alias.map((a: any) => a.find)).toEqual([
			'drizzle-orm/postgres-js',
			'postgres'
		]);
		for (const alias of driverConfig.resolve.alias) {
			expect(alias.replacement).toContain('node_modules');
		}
		expect(driverConfig.ssr.external).not.toContain('drizzle-orm/postgres-js');
		expect(driverConfig.ssr.external).not.toContain('postgres');
		expect(driverConfig.ssr.external).toEqual(
			expect.arrayContaining([
				'mysql2',
				'mysql2/promise',
				'drizzle-orm/mysql2',
				'@libsql/client',
				'drizzle-orm/libsql'
			])
		);
		expect(coreConfig.ssr.external).not.toContain('drizzle-orm/postgres-js');
	});

	it('awaits configureDatabase in the $db virtual module', async () => {
		const plugins = omniSvelte();
		const virtualAliases = plugins.find(
			(p: any) => p.name === 'vite-plugin-omni-virtual-aliases'
		) as any;
		const code = await virtualAliases.load('\0virtual:omni:db');
		expect(code).toContain('await configureDatabase(');
		expect(code).toContain('const db = getDatabase()');
	});
});

describe('omni Vite plugin (standalone)', () => {
	it('does not inject sveltekit', () => {
		const plugins = omni();
		expect(plugins.find((p: any) => p.name === 'sveltekit')).toBeUndefined();
	});

	it('returns an array of core omni plugins', () => {
		const plugins = omni();
		expect(Array.isArray(plugins)).toBe(true);
		expect(plugins.length).toBeGreaterThan(0);
		expect(plugins.find((p: any) => p.name === 'omni-svelte')).toBeDefined();
		expect(plugins.find((p: any) => p.name === 'vite-plugin-omni-virtual-aliases')).toBeDefined();
	});
});

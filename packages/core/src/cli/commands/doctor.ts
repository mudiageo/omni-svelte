import { cancel, intro, log, outro } from '@clack/prompts';
import pc from 'picocolors';
import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import { detectPackageManager } from '../utils/package-manager.js';
import { isSvelteKitProject, isOmniProject } from '../utils/project.js';
import {
	detectDialectMismatches,
	getDriverPackageForDialect,
	maskDatabaseUrl,
	resolveDatabaseConfig
} from '../../database/dialect.js';
import type { ResolvedNamingConfig } from '../../naming.js';
import { AUTH_SCHEMA_FILE, AUTH_SCHEMA_META_FILE } from '../../paths.js';

export interface DoctorCommandOptions {
	cwd?: string;
}

interface Check {
	label: string;
	ok: boolean;
	hint?: string;
}

export async function handleDoctorCommand(options: DoctorCommandOptions): Promise<void> {
	const cwd = options.cwd ?? process.cwd();

	intro(pc.bgMagenta(pc.white(' OmniSvelte Doctor ')));

	// ── Package Manager ────────────────────────────────────────────────────
	const pm = await detectPackageManager(cwd);
	log.info(`Detected package manager: ${pc.bold(pm.name)}`);

	// ── Node.js version ────────────────────────────────────────────────────
	const nodeVersion = process.version;
	const [nodeMajor, nodeMinor] = nodeVersion
		.slice(1)
		.split('.')
		.map((part) => parseInt(part, 10));
	const nodeOk = nodeMajor > 22 || (nodeMajor === 22 && nodeMinor >= 12);

	// ── File checks ────────────────────────────────────────────────────────
	const checks: Check[] = [
		{
			label: 'package.json',
			ok: existsSync(join(cwd, 'package.json')),
			hint: 'No package.json found. Are you in the project root?'
		},
		{
			label: 'vite.config.ts',
			ok: existsSync(join(cwd, 'vite.config.ts')),
			hint: 'vite.config.ts not found. Is this a Vite-based project?'
		},
		{
			label: 'SvelteKit project (@sveltejs/kit dependency)',
			ok: isSvelteKitProject(cwd),
			hint: '@sveltejs/kit not found in dependencies. Is this a SvelteKit project?'
		},
		{
			label: 'omni-svelte installed',
			ok: isOmniProject(cwd),
			hint: 'omni-svelte not found in dependencies. Run `omni migrate sveltekit` to install it.'
		},
		{
			label: '.omni directory',
			ok: existsSync(join(cwd, '.omni')),
			hint: 'Optional — .omni directory not present.'
		},
		{
			label: `Node.js >= 22.12 (${nodeVersion})`,
			ok: nodeOk,
			hint: `Node.js 22.12+ is required. You are running ${nodeVersion}.`
		}
	];

	// ── Database dialect & connection check ────────────────────────────────
	const resolvedDb = resolveDatabaseConfig();
	const driverPkg = getDriverPackageForDialect(resolvedDb.dialect);
	checks.push({
		label: `Database: ${resolvedDb.dialect} (${resolvedDb.source}) → ${maskDatabaseUrl(resolvedDb.url || 'unset')}`,
		ok: resolvedDb.dialect === 'sqlite' || !!resolvedDb.url,
		hint:
			resolvedDb.source === 'fallback'
				? `Using zero-config SQLite fallback via ${driverPkg}. Set DATABASE_URL to switch to Postgres or MySQL.`
				: resolvedDb.url
					? `Driver: ${driverPkg}`
					: `DATABASE_URL is required for ${resolvedDb.dialect}.`
	});

	const mismatches = detectDialectMismatches({
		root: cwd,
		resolved: resolvedDb
	});
	for (const mismatch of mismatches) {
		checks.push({
			label: `Dialect mismatch (${mismatch.location})`,
			ok: false,
			hint: mismatch.message
		});
	}

	// ── Effective auth naming vs. generated .omni/auth-schema.meta.json ─────
	const effectiveNaming = await loadEffectiveNaming(cwd);
	const metaPath = join(cwd, '.omni', 'auth-schema.meta.json');
	if (effectiveNaming && existsSync(metaPath)) {
		try {
			const meta = JSON.parse(readFileSync(metaPath, 'utf-8'));
			const expected = {
				camelCase: effectiveNaming.auth.db.casing === 'camelCase',
				usePlural: effectiveNaming.auth.db.usePlural
			};
			const stale =
				!meta.naming ||
				meta.naming.camelCase !== expected.camelCase ||
				meta.naming.usePlural !== expected.usePlural;
			checks.push({
				label: 'Auth schema naming matches config',
				ok: !stale,
				hint: stale
					? `Generated auth schema uses different naming (camelCase=${meta.naming?.camelCase ?? 'unknown'}, usePlural=${meta.naming?.usePlural ?? 'unknown'}) than configured (camelCase=${expected.camelCase}, usePlural=${expected.usePlural}). Re-run the dev server to regenerate ${AUTH_SCHEMA_FILE} and migrate existing tables/columns before deploying.`
					: undefined
			});
		} catch {
			// malformed metadata — report as stale
			checks.push({
				label: 'Auth schema naming matches config',
				ok: false,
				hint: `Could not read ${AUTH_SCHEMA_META_FILE}. Re-run the dev server to regenerate the auth schema.`
			});
		}
	}

	// ── omni-svelte version ────────────────────────────────────────────────
	try {
		const pkgPath = join(cwd, 'node_modules', 'omni-svelte', 'package.json');
		if (existsSync(pkgPath)) {
			const pkg = JSON.parse(readFileSync(pkgPath, 'utf-8'));
			log.info(`omni-svelte version: ${pc.bold(pkg.version ?? 'unknown')}`);
		}
	} catch {
		// not installed, already caught by check above
	}

	// ── Print results ──────────────────────────────────────────────────────
	let allOk = true;
	for (const check of checks) {
		if (check.ok) {
			log.success(check.label);
		} else {
			allOk = false;
			log.warn(`${check.label}${check.hint ? pc.dim(` — ${check.hint}`) : ''}`);
		}
	}

	outro(
		allOk
			? pc.green('Everything looks good!')
			: pc.yellow('Some checks failed. See warnings above.')
	);
}

/** Loads the resolved `naming` policy exposed by `omni()` plugins in vite.config.ts. */
async function loadEffectiveNaming(cwd: string): Promise<ResolvedNamingConfig | null> {
	try {
		const { loadConfigFromFile } = await import('vite');
		const loaded = await loadConfigFromFile(
			{ command: 'serve', mode: 'development' },
			undefined,
			cwd
		);
		const candidates: any[] = [];
		const walk = (items: any[]) => {
			for (const item of items) {
				if (!item) continue;
				candidates.push(item);
				if (Array.isArray(item)) walk(item);
			}
		};
		walk(loaded?.config.plugins ?? []);
		for (const candidate of candidates) {
			const naming = candidate?.omniNaming as ResolvedNamingConfig | undefined;
			if (naming) return naming;
		}
	} catch {
		// Vite config unavailable or not evaluable — skip the naming check.
	}
	return null;
}

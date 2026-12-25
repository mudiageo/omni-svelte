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

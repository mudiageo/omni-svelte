import { cancel, intro, isCancel, note, outro, select, text } from '@clack/prompts';
import pc from 'picocolors';
import { readFileSync, writeFileSync } from 'fs';
import { join } from 'path';
import { addOmniToViteConfig } from '../utils/project.js';
import {
	type PackageManager,
	SUPPORTED_PACKAGE_MANAGERS,
	installDependencies,
	runPackageExec,
	runPackageInstall,
	addAllowBuildsIfPnpm
} from '../utils/package-manager.js';
import { runInProcessStep, runStep } from '../utils/run-step.js';

export interface InitCommandOptions {
	omniPkg?: string;
	name?: string;
	cwd?: string;
	skipInstall?: boolean;
	packageManager?: PackageManager;
}

export async function handleInitCommand(options: InitCommandOptions): Promise<void> {
	intro(pc.bgBlue(pc.white(' OmniSvelte Init ')));

	let projectName = options.name;
	if (!projectName) {
		const name = await text({
			message: 'Project name',
			placeholder: 'my-omni-app',
			defaultValue: 'my-omni-app'
		});

		if (isCancel(name)) {
			cancel('Operation cancelled');
			return;
		}

		projectName = name.trim();
	}

	// Prompt for package manager if not specified via flag
	let packageManager = options.packageManager;
	if (!packageManager) {
		const selected = await select({
			message: 'Which package manager do you want to use?',
			options: SUPPORTED_PACKAGE_MANAGERS.map((pm) => ({
				value: pm,
				label: pm,
				hint: pm === 'vp' ? 'Vite+ toolchain' : pm === 'deno' ? 'Deno runtime' : undefined
			}))
		});

		if (isCancel(selected)) {
			cancel('Operation cancelled');
			return;
		}

		packageManager = selected as PackageManager;
	}

	const root = options.cwd ?? process.cwd();
	const projectPath = join(root, projectName);

	// Print actionable next steps on failure. Never delete a partially-created
	// project directory — the user may want to fix the issue (e.g. approve pnpm
	// build scripts) and resume manually instead of losing their scaffold.
	const showNextStepsOnFailure = () => {
		let nextSteps = `cd ${projectName}\n`;
		if (packageManager === 'pnpm' || packageManager === 'vp') {
			nextSteps += `${packageManager === 'vp' ? 'vp pm' : 'pnpm'} approve-builds\n`;
		}
		nextSteps += `${packageManager} install\n`;
		nextSteps += `${packageManager} run dev`;
		note(nextSteps, 'Next steps');
	};

	// runStep prints the step label and wraps the subprocess in try/catch.
	// Note on tailwindcss arg: no shell quoting — execa passes args directly (Bug 2 fix)
	if (
		!(await runStep('Creating SvelteKit project', () =>
			runPackageExec(
				'sv',
				[
					'create',
					projectName!,
					'--template',
					'minimal',
					'--types',
					'ts',
					'--add',
					'tailwindcss=plugins:none',
					'--no-install'
				],
				root,
				packageManager
			)
		))
	) {
		showNextStepsOnFailure();
		return;
	}

	if (options.skipInstall) {
		const success = await runInProcessStep('Adding omni-svelte to package.json', () => {
			const pkgPath = join(projectPath, 'package.json');
			const pkgContent = readFileSync(pkgPath, 'utf-8');
			const pkgJson = JSON.parse(pkgContent);

			// Resolve the current version of omni-svelte
			let cliVersion = 'latest';
			for (const searchPath of [
				new URL('../../package.json', import.meta.url),
				new URL('../../../package.json', import.meta.url)
			]) {
				try {
					const cliPkg = JSON.parse(readFileSync(searchPath, 'utf-8'));
					if (cliPkg.version) {
						cliVersion = `^${cliPkg.version}`;
						break;
					}
				} catch {
					// Ignore
				}
			}

			pkgJson.dependencies = pkgJson.dependencies || {};
			pkgJson.dependencies[options.omniPkg ?? 'omni-svelte'] = cliVersion;

			writeFileSync(pkgPath, JSON.stringify(pkgJson, null, '\t') + '\n');
		});

		if (!success) {
			showNextStepsOnFailure();
			return;
		}
	} else {
		if (
			!(await runStep('Installing omni-svelte', () => {
				addAllowBuildsIfPnpm({
					cwd: projectPath,
					packageManager,
					packages: ['@prisma/client', 'better-sqlite3', 'esbuild']
				});

				return installDependencies([options.omniPkg ?? 'omni-svelte'], {
					cwd: projectPath,
					packageManager
				});
			}))
		) {
			showNextStepsOnFailure();
			return;
		}
	}

	// addOmniToViteConfig is synchronous in-process — use runInProcessStep
	if (
		!(await runInProcessStep('Configuring vite plugin', () => addOmniToViteConfig(projectPath)))
	) {
		showNextStepsOnFailure();
		return;
	}

	if (!options.skipInstall) {
		// Bug 3 fix: pass the user-selected packageManager so we don't fall back to
		// auto-detection (which may pick the wrong PM if no lockfile exists yet).
		if (
			!(await runStep('Installing project dependencies', () =>
				runPackageInstall(projectPath, packageManager)
			))
		) {
			showNextStepsOnFailure();
			return;
		}
	}

	let nextSteps = `cd ${projectName}\n`;
	if (options.skipInstall) {
		nextSteps += `${packageManager} install\n`;
	}
	nextSteps += `${packageManager} run dev`;

	note(nextSteps, 'Next steps');

	outro(`${pc.green('✔ Success!')} Created ${pc.bold(projectName)} at ${pc.dim(projectPath)}`);
}

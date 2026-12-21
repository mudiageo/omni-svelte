import { beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import { execa } from 'execa';
import * as p from '@clack/prompts';
import {
	installDependencies,
	runPackageInstall,
	runPackageScript
} from '../../cli/utils/package-manager.js';

vi.mock('execa', () => ({
	execa: vi.fn()
}));

vi.mock('@clack/prompts', () => ({
	log: {
		warn: vi.fn(),
		success: vi.fn(),
		info: vi.fn()
	}
}));

describe('package-manager execa output capture', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it('installDependencies captures combined output while inheriting streams and warns on ERR_PNPM_IGNORED_BUILDS for vp', async () => {
		vi.mocked(execa).mockResolvedValue({
			exitCode: 1,
			all: 'Error: ERR_PNPM_IGNORED_BUILDS\nIgnored build scripts: esbuild@0.25.12'
		} as any);

		await expect(
			installDependencies(['omni-svelte'], { cwd: '/tmp/app', packageManager: 'vp' })
		).rejects.toThrow('Command failed with exit code 1: vp add omni-svelte');

		expect(execa).toHaveBeenCalledWith(
			'vp',
			['add', 'omni-svelte'],
			expect.objectContaining({
				cwd: '/tmp/app',
				stdout: ['inherit', 'pipe'],
				stderr: ['inherit', 'pipe'],
				all: true
			})
		);

		expect(p.log.warn).toHaveBeenCalledWith(expect.stringContaining('vp pm approve-builds'));
	});

	it('installDependencies warns with pnpm approve-builds for pnpm', async () => {
		vi.mocked(execa).mockResolvedValue({
			exitCode: 1,
			all: 'ERR_PNPM_IGNORED_BUILDS'
		} as any);

		await expect(
			installDependencies(['omni-svelte'], { cwd: '/tmp/app', packageManager: 'pnpm' })
		).rejects.toThrow('Command failed with exit code 1: pnpm add omni-svelte');

		expect(p.log.warn).toHaveBeenCalledWith(expect.stringContaining('pnpm approve-builds'));
	});

	it('runPackageInstall captures output and warns on ERR_PNPM_IGNORED_BUILDS', async () => {
		vi.mocked(execa).mockResolvedValue({
			exitCode: 1,
			all: 'ERR_PNPM_IGNORED_BUILDS'
		} as any);

		await expect(runPackageInstall('/tmp/app', 'vp')).rejects.toThrow(
			'Command failed with exit code 1: vp install'
		);

		expect(execa).toHaveBeenCalledWith(
			'vp',
			['install'],
			expect.objectContaining({
				stdout: ['inherit', 'pipe'],
				stderr: ['inherit', 'pipe'],
				all: true
			})
		);

		expect(p.log.warn).toHaveBeenCalledWith(expect.stringContaining('vp pm approve-builds'));
	});

	it('runPackageScript captures output and warns on ERR_PNPM_IGNORED_BUILDS', async () => {
		vi.mocked(execa).mockResolvedValue({
			exitCode: 1,
			all: 'ERR_PNPM_IGNORED_BUILDS'
		} as any);

		await expect(runPackageScript('build', [], '/tmp/app')).rejects.toThrow(
			'Command failed with exit code 1'
		);

		expect(execa).toHaveBeenCalledWith(
			expect.any(String),
			expect.any(Array),
			expect.objectContaining({
				stdout: ['inherit', 'pipe'],
				stderr: ['inherit', 'pipe'],
				all: true
			})
		);
	});
});

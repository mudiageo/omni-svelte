import type { AuthConfig } from './runtime/auth/types.js';
import type { OmniConfig } from './types.js';

/** Casing applied to SQL identifiers (tables and columns). */
export type DbCasing = 'snake_case' | 'camelCase';

/** Casing applied to TypeScript keys, AuthRegistry keys, validation schemas, and form fields. */
export type TsCasing = 'camelCase';

export interface NamingEntityOverride {
	/** Explicit SQL table name, e.g. `Legacy_Users`. */
	table?: string;
	/** Explicit SQL column name, e.g. `Email_Verified`. */
	column?: string;
}

/**
 * Framework-wide naming configuration.
 *
 * The `db` and `ts` dimensions are orthogonal: `db` controls SQL identifiers,
 * while `ts` controls TypeScript/API keys (always canonical camelCase singular).
 * Flat `casing` / `usePlural` shorthand targets `db`.
 */
export interface NamingConfig {
	/** Shorthand for `db.casing`. */
	casing?: DbCasing;
	/** Shorthand for `db.usePlural`. */
	usePlural?: boolean;
	/** SQL identifier naming for user schemas and auth tables. */
	db?: {
		casing?: DbCasing;
		usePlural?: boolean;
	};
	/** TypeScript / API key naming (canonical camelCase). */
	ts?: {
		casing?: TsCasing;
	};
	/** Auth-only overrides (falls back to `db`). */
	auth?: {
		db?: {
			casing?: DbCasing;
			usePlural?: boolean;
		};
	};
	/** Per-entity escape hatch keyed by `auth.twoFactor` or `user.emailVerified`. */
	entities?: Record<string, NamingEntityOverride>;
}

export interface ResolvedNamingConfig {
	db: {
		casing: DbCasing;
		usePlural: boolean;
	};
	ts: {
		casing: TsCasing;
	};
	auth: {
		db: {
			casing: DbCasing;
			usePlural: boolean;
		};
	};
	entities: Record<string, NamingEntityOverride>;
}

export const DEFAULT_NAMING: ResolvedNamingConfig = {
	db: { casing: 'snake_case', usePlural: false },
	ts: { casing: 'camelCase' },
	auth: { db: { casing: 'snake_case', usePlural: false } },
	entities: {}
};

let warnedLegacyAliases = false;

/** Returns true when the legacy auth naming aliases were used (emits a one-time warning). */
export function warnLegacyNamingAliases(auth?: AuthConfig): boolean {
	const used =
		auth?.camelCase !== undefined ||
		(auth as any)?.usePlural !== undefined ||
		(auth as any)?.advanced?.usePlural !== undefined;
	if (used && !warnedLegacyAliases) {
		warnedLegacyAliases = true;
		console.warn(
			'[omni-svelte] `auth.camelCase` and `auth.usePlural` are deprecated. Use top-level `naming: { db: { casing, usePlural } }` (or `naming.auth.db` for auth-only casing) instead.'
		);
	}
	return used;
}

/** Resets the one-time deprecation warning (for tests). */
export function resetLegacyNamingWarning(): void {
	warnedLegacyAliases = false;
}

/**
 * Normalizes `omni.naming` plus deprecated `auth.camelCase` / `auth.usePlural`
 * aliases into a single resolved policy.
 *
 * Precedence: `naming.db` / flat shorthand > deprecated aliases > defaults;
 * `naming.auth.db` > explicit `naming.db` / `naming.casing` > deprecated `auth.camelCase` > defaults.
 */
export function resolveNamingConfig(
	config: Pick<OmniConfig, 'naming' | 'auth'> = {}
): ResolvedNamingConfig {
	const naming = config.naming ?? {};
	const auth = config.auth as
		| (AuthConfig & { usePlural?: boolean; advanced?: { usePlural?: boolean } })
		| undefined;
	warnLegacyNamingAliases(auth);

	// Flat shorthand targets naming.db; explicit db.* wins over shorthand.
	const hasExplicitDbCasing = naming.db?.casing !== undefined || naming.casing !== undefined;
	const dbCasing = naming.db?.casing ?? naming.casing ?? DEFAULT_NAMING.db.casing;
	const legacyUsePlural = auth?.advanced?.usePlural ?? auth?.usePlural;
	const dbUsePlural =
		naming.db?.usePlural ?? naming.usePlural ?? legacyUsePlural ?? DEFAULT_NAMING.db.usePlural;

	const legacyAuthCasing =
		auth?.camelCase === undefined ? undefined : auth.camelCase ? 'camelCase' : 'snake_case';
	const authDbCasing =
		naming.auth?.db?.casing ?? (hasExplicitDbCasing ? dbCasing : (legacyAuthCasing ?? dbCasing));
	const authDbUsePlural = naming.auth?.db?.usePlural ?? dbUsePlural;

	return {
		db: { casing: dbCasing, usePlural: dbUsePlural },
		ts: { casing: naming.ts?.casing ?? DEFAULT_NAMING.ts.casing },
		auth: { db: { casing: authDbCasing, usePlural: authDbUsePlural } },
		entities: naming.entities ?? {}
	};
}

/** Converts a canonical TypeScript name to the configured SQL identifier casing. */
export function toDbCasing(name: string, casing: DbCasing): string {
	if (casing === 'camelCase') return name;
	return toSnakeCase(name);
}

/**
 * Converts a camelCase or snake_case identifier to canonical camelCase.
 * Uses Drizzle's Unicode-aware word splitting.
 */
export function toCamelCase(input: string): string {
	return (
		input
			.replace(/['’]/g, '')
			.match(/[\d\p{Ll}\p{Lo}]+|[\p{Lu}]+(?![\p{Ll}\p{Lo}])|[\p{Lu}][\d\p{Ll}\p{Lo}]+/gu) ?? []
	)
		.map((word, i) => (i === 0 ? word.toLowerCase() : `${word[0].toUpperCase()}${word.slice(1)}`))
		.join('');
}

/** Converts a camelCase or snake_case identifier to snake_case. */
export function toSnakeCase(input: string): string {
	return (
		input
			.replace(/['’]/g, '')
			.match(/[\d\p{Ll}\p{Lo}]+|[\p{Lu}]+(?![\p{Ll}\p{Lo}])|[\p{Lu}][\d\p{Ll}\p{Lo}]+/gu) ?? []
	)
		.map((word) => word.toLowerCase())
		.join('_');
}

/** Singularizes a plural DB table name (handles `-ies` and trailing `s`). */
export function singularize(name: string): string {
	if (name.endsWith('ies') && name.length > 3) return `${name.slice(0, -3)}y`;
	if (name.endsWith('sses') && name.length > 4) return name.slice(0, -2);
	if (name.endsWith('s') && !name.endsWith('ss') && name.length > 1) return name.slice(0, -1);
	return name;
}

/** Pluralizes a singular table name for `usePlural` DB identifiers. */
export function pluralize(name: string): string {
	if (name.endsWith('y') && name.length > 1 && !/[aeiou]y$/i.test(name)) {
		return `${name.slice(0, -1)}ies`;
	}
	if (/(s|x|z|ch|sh)$/i.test(name)) return `${name}es`;
	return `${name}s`;
}

/**
 * Derives a canonical camelCase singular key from a DB table or export name.
 * Handles camelCase, snake_case, singular, and plural forms so `AuthRegistry`
 * keys (`auth.twoFactor`) never leak SQL naming.
 */
export function canonicalKey(name: string, usePlural = false): string {
	return toCamelCase(usePlural ? singularize(name) : name);
}

/**
 * Maps a Drizzle export name or DB table name to a canonical camelCase singular
 * registry key. Prefers the Drizzle export name (which stays camelCase regardless
 * of DB casing) so `two_factor` / `two_factors` / `twoFactor` / `twoFactors` all
 * resolve to `auth.twoFactor`.
 */
export function deriveKey(name: string, usePlural: boolean): string {
	return canonicalKey(name, usePlural);
}

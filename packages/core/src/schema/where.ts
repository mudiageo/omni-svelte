/**
 * Index WHERE predicate helpers.
 *
 * These produce serializable descriptors that the schema parser/generator can
 * emit as Drizzle SQL helpers (isNull/eq/and/...) for partial indexes.
 *
 * Use field names (schema property names), not table column objects.
 */

export type IndexWhereValue = string | number | boolean | null;

export type IndexWhereExpr =
	| { $op: 'isNull'; field: string }
	| { $op: 'isNotNull'; field: string }
	| { $op: 'eq'; field: string; value: IndexWhereValue }
	| { $op: 'ne'; field: string; value: IndexWhereValue }
	| { $op: 'gt'; field: string; value: IndexWhereValue }
	| { $op: 'gte'; field: string; value: IndexWhereValue }
	| { $op: 'lt'; field: string; value: IndexWhereValue }
	| { $op: 'lte'; field: string; value: IndexWhereValue }
	| { $op: 'and'; args: IndexWhereExpr[] }
	| { $op: 'or'; args: IndexWhereExpr[] };

/** Shorthand: `{ deletedAt: null, status: 'active' }` => IS NULL / equality. */
export type IndexWhereShorthand = Record<string, IndexWhereValue>;

export type IndexWhere = string | IndexWhereShorthand | IndexWhereExpr;

export function isNull(field: string): IndexWhereExpr {
	return { $op: 'isNull', field };
}

export function isNotNull(field: string): IndexWhereExpr {
	return { $op: 'isNotNull', field };
}

export function eq(field: string, value: IndexWhereValue): IndexWhereExpr {
	return { $op: 'eq', field, value };
}

export function ne(field: string, value: IndexWhereValue): IndexWhereExpr {
	return { $op: 'ne', field, value };
}

export function gt(field: string, value: IndexWhereValue): IndexWhereExpr {
	return { $op: 'gt', field, value };
}

export function gte(field: string, value: IndexWhereValue): IndexWhereExpr {
	return { $op: 'gte', field, value };
}

export function lt(field: string, value: IndexWhereValue): IndexWhereExpr {
	return { $op: 'lt', field, value };
}

export function lte(field: string, value: IndexWhereValue): IndexWhereExpr {
	return { $op: 'lte', field, value };
}

export function and(...args: IndexWhereExpr[]): IndexWhereExpr {
	return { $op: 'and', args };
}

export function or(...args: IndexWhereExpr[]): IndexWhereExpr {
	return { $op: 'or', args };
}

export function isIndexWhereExpr(value: unknown): value is IndexWhereExpr {
	return !!value && typeof value === 'object' && '$op' in (value as any);
}

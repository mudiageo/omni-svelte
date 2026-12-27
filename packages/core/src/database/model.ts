import { eq, and, or, desc, asc, sql } from 'drizzle-orm';
import { getDatabase } from './database.js';
import { RelationshipLoader } from './relationships.js';
import { registerModel } from './hooks.js';
import type { PgTable } from 'drizzle-orm/pg-core';
import { QueryBuilder } from './query-builder.js';
import { safeParse, type AnyValidationSchema } from '../validation/index.js';
import { deepEqual } from '../utils/index.js';

export abstract class ReadonlyModel {
	static readonly: boolean = true;
	static table: any;
	static tableName: string;
	static primaryKey = 'id';
	static timestamps = false;
	static hidden: string[] = [];
	static casts: Record<string, 'string' | 'number' | 'boolean' | 'date' | 'json'> = {};
	static relationships: Record<string, any> = {};
	static systemKey?: string;

	// Instance properties
	public attributes: Record<string, any> = {};
	public relations: Record<string, any> = {};
	public exists = false;
	public isDirty = false;

	constructor(attributes: Record<string, any> = {}) {
		this.attributes = { ...attributes };
		this.setupAttributeAccessors();
	}

	static query<T extends typeof ReadonlyModel>(this: T): QueryBuilder<T> {
		return new QueryBuilder(this);
	}

	static with<T extends typeof ReadonlyModel>(this: T, relations: string[]) {
		return this.query().with(relations);
	}

	// Escape hatch for full Drizzle power
	static drizzle() {
		return getDatabase();
	}

	static all<T extends typeof ReadonlyModel>(this: T) {
		return this.query().get();
	}

	static find<T extends typeof ReadonlyModel>(this: T, id: any) {
		return this.query().where(this.primaryKey, id).first();
	}

	static findOrFail<T extends typeof ReadonlyModel>(this: T, id: any) {
		return this.query().where(this.primaryKey, id).firstOrFail();
	}

	static findMany<T extends typeof ReadonlyModel>(this: T, ids?: any[]) {
		if (Array.isArray(ids)) {
			return this.query().whereIn(this.primaryKey, ids).get();
		}
		return this.query().get();
	}

	static where<T extends typeof ReadonlyModel>(
		this: T,
		column: string,
		operator?: any,
		value?: any
	) {
		return this.query().where(column, operator, value);
	}

	static fromAttributes<T extends typeof ReadonlyModel>(
		this: T,
		attributes: Record<string, any>
	): InstanceType<T> {
		const instance = new (this as any)() as InstanceType<T>;
		instance.attributes = { ...attributes };
		instance.exists = true;
		instance.isDirty = false;
		instance.setupAttributeAccessors();
		return instance;
	}

	static register(name: string) {
		registerModel(name, this as any);
	}

	getKey() {
		const primaryKey = (this.constructor as typeof ReadonlyModel).primaryKey;
		return this.attributes[primaryKey];
	}

	getAttribute(key: string) {
		return this.attributes[key];
	}

	protected castAttribute(key: string, value: any) {
		if (value === null || value === undefined) return value;
		const cast = (this.constructor as typeof ReadonlyModel).casts[key];
		if (!cast) return value;
		switch (cast) {
			case 'string':
				return String(value);
			case 'number':
				return Number(value);
			case 'boolean':
				return typeof value === 'string'
					? ['true', '1', 'yes', 'on'].includes(value.toLowerCase())
					: Boolean(value);
			case 'date':
				return value instanceof Date ? value : new Date(value);
			case 'json':
				return typeof value === 'string' ? JSON.parse(value) : value;
			default:
				return value;
		}
	}

	protected setupAttributeAccessors() {
		const allKeys = new Set([
			...Object.keys(this.attributes),
			(this.constructor as typeof ReadonlyModel).primaryKey || 'id'
		]);
		try {
			const table = (this.constructor as typeof ReadonlyModel).table;
			if (table && typeof table === 'object') {
				Object.keys(table).forEach((col) => allKeys.add(col));
			}
		} catch {}

		for (const key of allKeys) {
			if (this.hasOwnProperty(key) || key in this) continue;
			Object.defineProperty(this, key, {
				get: () => this.getAttribute(key),
				enumerable: true,
				configurable: true
			});
		}
	}

	toJSON() {
		const attributes = { ...this.attributes };
		const hidden = (this.constructor as typeof ReadonlyModel).hidden || [];
		for (const key of hidden) {
			delete attributes[key];
		}
		for (const [key, value] of Object.entries(this.relations)) {
			if (Array.isArray(value)) {
				attributes[key] = value.map((v) => (v && typeof v.toJSON === 'function' ? v.toJSON() : v));
			} else if (value && typeof value.toJSON === 'function') {
				attributes[key] = value.toJSON();
			} else {
				attributes[key] = value;
			}
		}
		return attributes;
	}

	setRelation(name: string, value: any) {
		this.relations[name] = value;
		if (!(name in this)) {
			Object.defineProperty(this, name, {
				get: () => this.relations[name],
				set: (val: any) => {
					this.relations[name] = val;
				},
				enumerable: true,
				configurable: true
			});
		}
	}

	getRelation(name: string) {
		return this.relations[name];
	}

	async load(relations: string[]) {
		await RelationshipLoader.loadRelations([this as any], relations);
		return this;
	}
}

export abstract class Model extends ReadonlyModel {
	static override readonly: boolean = false;
	static override table: PgTable;
	static override primaryKey = 'id';
	static override timestamps = true;
	static fillable: string[] = [];
	static override hidden: string[] = [];
	static override casts: Record<string, 'string' | 'number' | 'boolean' | 'date' | 'json'> = {};
	static validation?: {
		create: AnyValidationSchema;
		update: AnyValidationSchema;
		base?: AnyValidationSchema;
	};
	static hooks: Record<string, Function[]>;
	static realtime: any;

	// Relationship definitions
	static override relationships: Record<string, any> = {};

	// Instance properties
	public original: Record<string, any> = {};

	constructor(attributes: Record<string, any> = {}) {
		super();
		this.fill(attributes);
		this.syncOriginal();
		this.setupAttributeAccessors();
	}

	static override query() {
		return new QueryBuilder(this);
	}

	static override with(relations: string[]) {
		return this.query().with(relations);
	}

	static create(attributes: Record<string, any>) {
		const instance = new (this as any)(attributes);
		return instance.save();
	}

	update(updatedData: Record<string, any>) {
		this.fill(updatedData);
		return this.save();
	}

	// Setup property accessors for attributes
	protected override setupAttributeAccessors() {
		// Get all possible attribute keys from current attributes and common table columns
		const allKeys = new Set([
			...Object.keys(this.attributes),
			// Add common table columns that might not be in attributes yet
			'id',
			'created_at',
			'updated_at'
		]);

		// Try to get column names from the table if available
		try {
			const table = (this.constructor as typeof Model).table;
			if (table && typeof table === 'object') {
				// Get column names from table schema
				const columns = Object.keys(table);
				columns.forEach((col) => allKeys.add(col));
			}
		} catch (error) {
			// Ignore errors accessing table schema
		}

		for (const key of allKeys) {
			// Skip if property already exists (avoid overriding methods)
			if (this.hasOwnProperty(key) || key in this) continue;

			Object.defineProperty(this, key, {
				get: () => this.getAttribute(key),
				set: (value: any) => this.setAttribute(key, value),
				enumerable: true,
				configurable: true
			});
		}
	}

	// Instance methods
	fill(attributes: Record<string, any>) {
		for (const [key, value] of Object.entries(attributes)) {
			if (this.isFillable(key)) {
				this.setAttribute(key, value);
			}
		}

		// Setup accessors for any new attributes
		this.setupAttributeAccessors();
		return this;
	}

	private isFillable(key: string): boolean {
		const fillable = (this.constructor as typeof Model).fillable;
		return fillable.length === 0 || fillable.includes(key);
	}

	async save() {
		if ((this.constructor as typeof Model).timestamps) {
			this.updateTimestamps();
		}

		if (this.exists) {
			return this.performUpdate();
		} else {
			return this.performInsert();
		}
	}

	async delete() {
		const constructor = this.constructor as typeof Model;

		if (!this.exists) return false;

		const db = getDatabase();

		// Check for soft deletes
		if (this.attributes.deleted_at !== undefined) {
			this.attributes.deleted_at = new Date();
			await this.save();
		} else {
			await db
				.delete(constructor.table)
				.where(eq((constructor.table as any)[constructor.primaryKey], this.getKey()));
		}

		this.exists = false;

		// Broadcast realtime event
		if (constructor.realtime?.enabled && constructor.realtime.events?.includes('deleted')) {
			constructor.broadcastRealtimeEvent('deleted', this);
		}

		return true;
	}

	// Enhanced attribute management with automatic casting
	setAttribute(key: string, value: any) {
		this.attributes[key] = this.castAttribute(key, value);
		this.isDirty = true;

		// Setup accessor if it doesn't exist
		if (!this.hasOwnProperty(key) && !(key in this)) {
			Object.defineProperty(this, key, {
				get: () => this.getAttribute(key),
				set: (value: any) => this.setAttribute(key, value),
				enumerable: true,
				configurable: true
			});
		}
	}

	getAttribute(key: string) {
		// Return the raw value from attributes without additional casting
		// since casting is already done in setAttribute
		return this.attributes[key];
	}

	// Automatic timestamp management
	private updateTimestamps() {
		const now = new Date();
		if (!this.exists) {
			this.setAttribute('created_at', now);
		}
		this.setAttribute('updated_at', now);
	}

	static override fromAttributes<T extends typeof ReadonlyModel>(
		this: T,
		attributes: Record<string, any>
	): InstanceType<T> {
		const instance = new (this as any)() as InstanceType<T>;

		// Directly set attributes without going through fill() to avoid fillable restrictions
		instance.attributes = { ...attributes };
		instance.exists = true;
		instance.isDirty = false;
		if (typeof (instance as any).syncOriginal === 'function') {
			(instance as any).syncOriginal();
		}
		instance.setupAttributeAccessors();

		return instance;
	}

	// Serialization with hidden attributes
	toJSON() {
		const attributes = { ...this.attributes };
		const hidden = (this.constructor as typeof Model).hidden;

		for (const key of hidden) {
			delete attributes[key];
		}

		// Include loaded relations
		for (const [key, value] of Object.entries(this.relations)) {
			if (Array.isArray(value)) {
				attributes[key] = value.map((v) => (v && typeof v.toJSON === 'function' ? v.toJSON() : v));
			} else if (value && typeof value.toJSON === 'function') {
				attributes[key] = value.toJSON();
			} else {
				attributes[key] = value;
			}
		}

		return attributes;
	}

	// Relationship methods
	setRelation(name: string, value: any) {
		this.relations[name] = value;
		if (!(name in this)) {
			Object.defineProperty(this, name, {
				get: () => this.relations[name],
				set: (val: any) => {
					this.relations[name] = val;
				},
				enumerable: true,
				configurable: true
			});
		}
	}

	getRelation(name: string) {
		return this.relations[name];
	}

	async load(relations: string[]) {
		await RelationshipLoader.loadRelations([this], relations);
		return this;
	}

	// Helper methods for defining relationships
	static hasMany(related: typeof Model, foreignKey?: string, localKey?: string) {
		return {
			type: 'hasMany',
			related,
			foreignKey: foreignKey || `${this.name.toLowerCase()}_id`,
			localKey: localKey || this.primaryKey
		};
	}

	static belongsTo(related: typeof Model, foreignKey?: string, ownerKey?: string) {
		return {
			type: 'belongsTo',
			related,
			foreignKey: foreignKey || `${related.name.toLowerCase()}_id`,
			ownerKey: ownerKey || related.primaryKey
		};
	}

	static hasOne(related: typeof Model, foreignKey?: string, localKey?: string) {
		return {
			type: 'hasOne',
			related,
			foreignKey: foreignKey || `${this.name.toLowerCase()}_id`,
			localKey: localKey || this.primaryKey
		};
	}

	static belongsToMany(
		related: typeof Model,
		pivotTable?: string,
		foreignPivotKey?: string,
		relatedPivotKey?: string
	) {
		return {
			type: 'belongsToMany',
			related,
			pivotTable:
				pivotTable || [this.name.toLowerCase(), related.name.toLowerCase()].sort().join('_'),
			foreignPivotKey: foreignPivotKey || `${this.name.toLowerCase()}_id`,
			relatedPivotKey: relatedPivotKey || `${related.name.toLowerCase()}_id`
		};
	}

	async performInsert() {
		const db = getDatabase();
		const insertData = this.getAttributesForInsert();
		const constructor = this.constructor as typeof Model;

		// Run validation
		if (constructor.validation) {
			const validation = safeParse(constructor.validation.create, insertData);
			if (!validation.success) {
				throw new Error(`Validation failed: ${validation.error?.message ?? 'Invalid input'}`);
			}
		}

		// Run creating hooks
		await constructor.runHooks('creating', this);

		const result = await db.insert(constructor.table).values(insertData).returning();

		if (result[0]) {
			this.fill(result[0]);
			//Manually set id
			this.setAttribute('id', result[0]?.id);
			this.exists = true;
			this.isDirty = false;
			this.syncOriginal();
		}
		// Run created hooks
		await constructor.runHooks('created', this);

		// Broadcast realtime event
		if (constructor.realtime?.enabled && constructor.realtime.events?.includes('created')) {
			constructor.broadcastRealtimeEvent('created', this);
		}

		return this;
	}

	async performUpdate() {
		const constructor = this.constructor as typeof Model;

		const db = getDatabase();
		const updateData = this.getDirtyAttributes();

		if (Object.keys(updateData).length === 0) {
			return this;
		}

		// Run validation
		if (constructor.validation) {
			const validation = safeParse(constructor.validation.update, updateData);
			if (!validation.success) {
				throw new Error(`Validation failed: ${validation.error?.message ?? 'Invalid input'}`);
			}
		}

		// Run updating hooks
		await constructor.runHooks('updating', this);

		await db
			.update(constructor.table)
			.set(updateData)
			.where(eq((constructor.table as any)[constructor.primaryKey], this.getKey()));

		this.isDirty = false;
		this.syncOriginal();

		// Run updated hooks
		await constructor.runHooks('updated', this);

		// Broadcast realtime event
		if (constructor.realtime?.enabled && constructor.realtime.events?.includes('updated')) {
			constructor.broadcastRealtimeEvent('updated', this);
		}
		return this;
	}

	private getAttributesForInsert() {
		const attributes = { ...this.attributes };

		if ((this.constructor as typeof Model).timestamps) {
			const now = new Date();
			attributes.created_at = now;
			attributes.updated_at = now;
		}

		return attributes;
	}

	private getDirtyAttributes() {
		const dirty: Record<string, any> = {};

		for (const [key, value] of Object.entries(this.attributes)) {
			if (this.original[key] !== value) {
				dirty[key] = value;
			}
		}

		if ((this.constructor as typeof Model).timestamps && Object.keys(dirty).length > 0) {
			const timestamp =
				this.attributes.updated_at instanceof Date ? this.attributes.updated_at : new Date();
			dirty.updated_at = timestamp;
			this.setAttribute('updated_at', timestamp);
		}

		return dirty;
	}

	isDirtyField(fieldName: string): boolean {
		//TODO: Consider tracking durty fields instead of checking everytime
		// return this.dirtyFields.includes(fieldName)

		return !deepEqual(this.original[fieldName], this.attributes[fieldName]);
	}

	private syncOriginal() {
		this.original = { ...this.attributes };
		this.isDirty = false;
	}

	// Auto-register model when class is defined
	static register(name?: string) {
		const modelName = name || this.name;
		registerModel(modelName, this);
		return this;
	}

	// Hook system
	static async runHooks(event: string, model: any): Promise<void> {
		const hooks = this.hooks[event] || [];
		for (const hook of hooks) {
			await hook(model);
		}
	}

	// Realtime system
	static broadcastRealtimeEvent(event: string, model: any): void {
		if (this.realtime?.channels) {
			const channels = this.realtime.channels(model);
			channels.forEach((channel: string) => {
				// Implementation would depend on our realtime system (e.g. CrossWS, SSE)
				// broadcast(channel, event, model.toJSON());
			});
		}
	}

	// Extension system
	static extend(extensions: any): typeof Model {
		const ExtendedModel = class extends this {};

		Object.entries(extensions).forEach(([key, value]) => {
			if (typeof value === 'function') {
				(ExtendedModel.prototype as any)[key] = value;
			} else {
				(ExtendedModel as any)[key] = value;
			}
		});

		return ExtendedModel;
	}
}

// Decorator for auto-registration
export function RegisterModel(name?: string) {
	return function <T extends typeof Model>(target: T) {
		target.register(name);
		return target;
	};
}

export interface ModelConfig {
	table: PgTable;
	primaryKey?: string;
	fillable?: string[];
	hidden?: string[];
	validation?: {
		create: AnyValidationSchema;
		update: AnyValidationSchema;
	};
	timestamps?: boolean;
	hooks?: Record<string, Function[]>;
	realtime?: any;
	relationships?: Record<string, any>;
	casts?: Record<string, 'string' | 'number' | 'boolean' | 'date' | 'json'>;
}

//Helper function to create a model instance
export function createModel(name: string, config: ModelConfig): typeof Model {
	class NewModel extends Model {
		static table = config.table;
		static primaryKey = config.primaryKey || 'id';
		static fillable = config.fillable || [];
		static hidden = config.hidden || [];
		static validation = config.validation
			? {
					create: config.validation.create,
					update: config.validation.update
				}
			: undefined;
		static timestamps = config.timestamps !== false; // Default to true unless explicitly set to false
		static hooks = config.hooks || {};
		static realtime = config.realtime || {};
		static relationships = config.relationships || {};

		static casts = config.casts || {};
	}

	//Auto reister the model
	NewModel.register(name);

	return NewModel;
}

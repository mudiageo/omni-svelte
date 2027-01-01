import { defineJob, type JobHandle } from '../queue/index.js';
import type { Duration, JobDefinition } from '../queue/types.js';

/**
 * Omni Events - typed event bus with optional queued listeners.
 * Zero-config: in-memory sync listeners by default.
 */

export type EventHandler<T = any> = (payload: T) => void | Promise<void>;

export interface EventSubscription {
	event: string;
	handler: EventHandler;
	once: boolean;
	unsubscribe: () => void;
}

export interface EventDef<TPayload = any> {
	name: string;
	/** @internal type carrier */
	readonly __payload?: TPayload;
}

export interface ListenerContext<TPayload = any> {
	data: TPayload;
	event: string;
	meta?: Record<string, unknown>;
}

export interface EmitOptions {
	meta?: Record<string, unknown>;
	/** Queue/job id for queued listeners */
	id?: string;
	/** Dedupe key for queued listeners */
	dedupeKey?: string;
	/** DB/tx handle forwarded to queued listeners (when supported) */
	tx?: unknown;
	db?: unknown;
	/** Run emit after an external transaction commits. */
	afterCommit?: (fn: () => void | Promise<void>) => void | Promise<void>;
	/** Listener failure behavior. Default: 'best-effort'. */
	mode?: 'best-effort' | 'fail-fast';
}

export interface ListenerOptions {
	queue?: string;
	delay?: Duration;
	attempts?: number;
	backoff?: JobDefinition<any, any>['backoff'];
	timeout?: Duration;
}

export interface ListenerDef<TPayload = any> extends ListenerOptions {
	name: string;
	event: EventDef<TPayload> | string;
	handle: (ctx: ListenerContext<TPayload>) => void | Promise<void>;
}

type ListenerEntry = { handler: EventHandler; once: boolean };

const listeners = new Map<string, Set<ListenerEntry>>();
const listenerJobs = new Map<string, JobHandle<any, unknown>>();
const listenerDefs = new Map<string, ListenerDef<any>>();

function isQueuedListener(def: ListenerDef<any>): boolean {
	return (
		def.queue !== undefined ||
		def.delay !== undefined ||
		def.attempts !== undefined ||
		def.backoff !== undefined ||
		def.timeout !== undefined
	);
}

function eventName(event: EventDef<any> | string): string {
	return typeof event === 'string' ? event : event.name;
}

export function defineEvent<TPayload = void>(name: string): EventDef<TPayload> {
	if (!name) throw new Error('defineEvent: name is required');
	return { name } as EventDef<TPayload>;
}

function listenerJobName(def: ListenerDef<any>): string {
	return `__event_listener__:${eventName(def.event)}:${def.name}`;
}

export function defineListener<TPayload = any>(def: ListenerDef<TPayload>): ListenerDef<TPayload> {
	if (!def?.name) throw new Error('defineListener: name is required');
	if (!def?.event) throw new Error(`defineListener(${def.name}): event is required`);
	if (typeof def.handle !== 'function')
		throw new Error(`defineListener(${def.name}): handle is required`);

	// If queued, register an internal job so dispatch goes through the queue system.
	if (isQueuedListener(def)) {
		const jobName = listenerJobName(def);
		listenerDefs.set(jobName, def as ListenerDef<any>);
		// Always (re)define so queue-side handler is present even after __resetQueueForTests().
		const job = defineJob({
			name: jobName,
			queue: def.queue,
			attempts: def.attempts,
			backoff: def.backoff,
			timeout: def.timeout,
			handle: async ({ data }: any) => {
				const current = listenerDefs.get(jobName);
				if (!current) return;
				await current.handle({
					data: (data as any).payload,
					event: (data as any).event,
					meta: (data as any).meta
				});
			}
		});
		listenerJobs.set(jobName, job);
	}
	return def;
}

export function registerListeners(defs: Array<ListenerDef<any>>): () => void {
	const unsubs = defs.map((def) => {
		const name = eventName(def.event);
		const queued = isQueuedListener(def);
		if (queued) {
			const jobName = listenerJobName(def);
			defineListener(def); // ensures job exists and updates current def
			const job = listenerJobs.get(jobName)!;
			return on(name, async (payload: any, opts?: EmitOptions) => {
				await job.dispatch({ event: name, payload, meta: opts?.meta }, {
					delay: def.delay,
					queue: def.queue,
					attempts: def.attempts,
					backoff: def.backoff,
					timeout: def.timeout,
					...(opts?.meta ? { meta: opts.meta } : {}),
					...(opts?.id ? { id: opts.id } : {}),
					...(opts?.dedupeKey ? { dedupeKey: opts.dedupeKey } : {}),
					...(opts?.db ? { db: opts.db } : {}),
					...(opts?.tx ? { tx: opts.tx } : {})
				} as any);
			});
		}
		// non-queued: ensure any stale queued registration does not hijack this name
		const jobName = listenerJobName(def);
		listenerDefs.delete(jobName);
		listenerJobs.delete(jobName);
		return on(name, async (payload: any, opts?: EmitOptions) => {
			await def.handle({ data: payload, event: name, meta: opts?.meta });
		});
	});
	return () => unsubs.forEach((s) => s.unsubscribe());
}

function unsubscribeEntry(name: string, entry: ListenerEntry) {
	const set = listeners.get(name);
	if (!set) return;
	set.delete(entry);
	if (set.size === 0) listeners.delete(name);
}

/** Register an event listener */
export function on<T = any>(
	event: EventDef<T> | string,
	handler: EventHandler<T>
): EventSubscription {
	const name = eventName(event);
	if (!listeners.has(name)) listeners.set(name, new Set());
	const entry: ListenerEntry = { handler: handler as EventHandler, once: false };
	listeners.get(name)!.add(entry);
	return {
		event: name,
		handler: handler as EventHandler,
		once: false,
		unsubscribe: () => unsubscribeEntry(name, entry)
	};
}

/** Register a one-time event listener */
export function once<T = any>(
	event: EventDef<T> | string,
	handler: EventHandler<T>
): EventSubscription {
	const name = eventName(event);
	if (!listeners.has(name)) listeners.set(name, new Set());
	const entry: ListenerEntry = { handler: handler as EventHandler, once: true };
	listeners.get(name)!.add(entry);
	return {
		event: name,
		handler: handler as EventHandler,
		once: true,
		unsubscribe: () => unsubscribeEntry(name, entry)
	};
}

function isEmitOptions(value: unknown): value is EmitOptions {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
	const o = value as Record<string, unknown>;
	return (
		'meta' in o ||
		'id' in o ||
		'dedupeKey' in o ||
		'tx' in o ||
		'db' in o ||
		'afterCommit' in o ||
		'mode' in o
	);
}

/** Emit an event. Supports typed event defs and string names. */
export async function emit<TPayload>(
	event: EventDef<TPayload>,
	...args: TPayload extends void
		? [] | [options: EmitOptions]
		: [payload: TPayload] | [payload: TPayload, options: EmitOptions]
): Promise<void>;
export async function emit<T = any>(
	event: string,
	payload?: T,
	options?: EmitOptions
): Promise<void>;
export async function emit(
	event: EventDef<any> | string,
	payload?: any,
	options?: EmitOptions
): Promise<void> {
	const name = eventName(event);
	let actualPayload = payload;
	let opts = options;
	// Support emit(eventDefWithoutPayload, options)
	if (opts === undefined && isEmitOptions(payload)) {
		opts = payload as EmitOptions;
		actualPayload = undefined;
	}
	const run = async () => {
		const eventListeners = listeners.get(name);
		if (!eventListeners || eventListeners.size === 0) return;

		for (const entry of [...eventListeners]) {
			if (entry.once) {
				// If another in-flight emission already consumed this once listener, skip it.
				if (!eventListeners.has(entry)) continue;
				eventListeners.delete(entry);
			} else if (!eventListeners.has(entry)) {
				// Listener was unsubscribed during an earlier handler.
				continue;
			}
			try {
				await (entry.handler as any)(actualPayload, opts);
			} catch (error) {
				console.error(`[omni] event handler error for '${name}':`, error);
				if (opts?.mode === 'fail-fast') throw error;
			}
		}
		if (eventListeners.size === 0 && listeners.get(name) === eventListeners) listeners.delete(name);
	};

	if (opts?.afterCommit) {
		await opts.afterCommit(run);
		return;
	}
	await run();
}

/** Remove all listeners for an event (or all events) */
export function off(event?: EventDef<any> | string): void {
	if (event) listeners.delete(eventName(event));
	else listeners.clear();
}

/** Get the number of listeners for an event */
export function listenerCount(event: EventDef<any> | string): number {
	return listeners.get(eventName(event))?.size || 0;
}

/** Get all registered event names */
export function eventNames(): string[] {
	return Array.from(listeners.keys());
}

/** Alias */
export const registerEvents = registerListeners;

/** Test helper */
export function __resetEventsForTests(): void {
	listeners.clear();
	listenerJobs.clear();
	listenerDefs.clear();
}

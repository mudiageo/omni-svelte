import { betterAuth } from 'better-auth';
import generatedConfig, { adapterConfig } from './__generated__/config.js';
import { getRequestEvent } from '$app/server';
import { drizzleAdapter } from '@better-auth/drizzle-adapter/relations-v2';
import { getDatabase } from '../../database/index.js';
import { sveltekitCookies } from 'better-auth/svelte-kit';
import { redirect, type RequestEvent } from '@sveltejs/kit';
import { getAuthSchema } from './schema-generator.js';
import { validateAuthSchema, logValidationResults } from './schema-validator.js';

// We wrap the db in a lazy Proxy so that we don't trigger "Database not initialized"
// errors at top-level module evaluation time (before SvelteKit hooks run or virtual alias configures DB).
const db = new Proxy({} as ReturnType<typeof getDatabase>, {
	get(_target, prop, receiver) {
		return Reflect.get(getDatabase(), prop, receiver);
	}
});
const isDev = process.env.NODE_ENV !== 'production';
const projectRoot = process.cwd();

// Always pass the generated Drizzle schema module to the adapter: Better Auth
// 1.7.3+ validates `config.schema` against Drizzle Table instances in production too.
const schema = await getAuthSchema(projectRoot, generatedConfig, isDev, adapterConfig);
// Validate schema in development
if (isDev) {
	const validation = validateAuthSchema(schema, generatedConfig);
	logValidationResults(validation, true);

	if (!validation.valid) {
		console.error('\n⚠️  Auth schema validation failed. Authentication may not work correctly.');
		console.error('Run the build process to regenerate the auth schema.\n');
	}
}

// Single auth instance
export const auth = betterAuth({
	...generatedConfig,
	database: drizzleAdapter(db, {
		provider: adapterConfig?.provider ?? 'pg',
		camelCase: adapterConfig?.camelCase ?? false,
		usePlural: adapterConfig?.usePlural ?? false,
		schema
	}),
	plugins: [...(generatedConfig.plugins || []), sveltekitCookies(getRequestEvent)]
} as any);

// Re-export common server utilities
export const { api: authApi, handler: authHandler } = auth;

// Helper to get session in SvelteKit load functions
export async function getSession(event: RequestEvent) {
	const session = await auth.api.getSession({
		headers: event.request.headers
	});

	return session;
}

// Helper for protected routes
export async function requireAuth(event: RequestEvent) {
	const session = await getSession(event);

	if (!session?.user) {
		redirect(302, '/sign-in');
	}

	return session;
}

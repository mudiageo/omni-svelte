export interface AuthConfig {
	enabled?: boolean;
	sync?: boolean;

	// Basic Configuration
	appName?: string;
	baseURL?: string;
	basePath?: string;
	secret?: string;
	trustedOrigins?: string[];
	redirectOnError?: string;
	redirectOnSuccess?: string;

	// Social Providers
	socialProviders?: {
		[key: string]: {
			enabled?: boolean;
			clientId: string;
			clientSecret: string;
			redirectURI?: string;
			scope?: string[];
		};
	};

	// Email & Password
	emailAndPassword?: {
		enabled: boolean;
		/** Reject public sign-ups (invite-only registration). Passed through to Better Auth. */
		disableSignUp?: boolean;
		requireEmailVerification?: boolean;
		autoSignIn?: boolean;
		minPasswordLength?: number;
		maxPasswordLength?: number;
		sendResetPasswordEmail?: boolean;
		sendVerificationEmail?: boolean;
	};

	// Session
	session?: {
		expiresIn?: number;
		updateAge?: number;
		cookieCache?: {
			enabled?: boolean;
			maxAge?: number;
		};
		freshAge?: number;
	};

	// Security
	security?: {
		rateLimit?: {
			enabled?: boolean;
			window?: number;
			max?: number;
		};
		csrf?: {
			enabled?: boolean;
		};
	};

	// Account
	account?: {
		accountLinking?: {
			enabled?: boolean;
			trustedProviders?: string[];
		};
	};

	// User
	user?: {
		additionalFields?: Record<string, any>;
		deleteUser?: {
			enabled?: boolean;
		};
		changeEmail?: {
			enabled?: boolean;
			requireVerification?: boolean;
		};
		changePassword?: {
			enabled?: boolean;
			requireVerification?: boolean;
		};
	};

	// Advanced
	advanced?: {
		useSecureCookies?: boolean;
		cookiePrefix?: string;
		generateId?: boolean;
		crossSubDomainCookies?: {
			enabled?: boolean;
		};
		defaultCookieAttributes?: Record<string, any>;
		/** Trust `x-forwarded-host` / `x-forwarded-proto` when inferring baseURL (Better Auth 1.7+). */
		trustedProxyHeaders?: boolean;
		database?: {
			/** Enable adapter-level join queries (Better Auth 1.7+). */
			joins?: boolean;
			/** Runtime schema validation; defaults to true in all environments (Better Auth 1.7.3+). */
			validateSchema?: boolean;
		};
	};

	// Migrations
	migrations?: {
		autoMigrate?: boolean;
		strategy?: 'push' | 'migrate';
	};

	/**
	 * Whether Better Auth uses plural table names (e.g. `users` instead of `user`).
	 *
	 * @deprecated Use top-level `naming: { db: { usePlural } }` (or `naming.auth.db.usePlural`).
	 */
	usePlural?: boolean;

	/**
	 * Whether Better Auth Drizzle tables and columns use camelCase names
	 * (e.g. `emailVerified`, `createdAt`) instead of snake_case
	 * (e.g. `email_verified`, `created_at`).
	 *
	 * @deprecated Use top-level `naming: { db: { casing: 'camelCase' } }` (or
	 * `naming.auth.db.casing` for auth-only casing). Defaults to snake_case.
	 */
	camelCase?: boolean;

	/**
	 * Custom overrides for auth code generation per auth table key.
	 * Default: `{ model: 'readonly', factory: false }`.
	 */
	generate?: Record<
		string,
		{
			model?: 'readonly' | false;
			factory?: boolean;
		}
	>;

	// Schema Sync Configuration
	schemaSync?: {
		/**
		 * How to handle auth schema generation:
		 * - 'none': Use default schema, don't modify user files (safest, default)
		 * - 'separate': Generate all auth tables in .omni/auth-schema.ts (clean separation)
		 * - 'integrated': Add ALL auth tables to user schema (all-in-one)
		 * - 'hybrid': User table updates in user schema, other tables in .omni/ (recommended)
		 */
		strategy?: 'none' | 'separate' | 'integrated' | 'hybrid';
	};

	// Plugins
	plugins?: {
		username?: boolean;
		anonymous?: boolean;
		phoneNumber?: boolean | PluginOptions;
		magicLink?:
			| boolean
			| {
					sendMagicLink?: boolean;
			  };
		emailOTP?:
			| boolean
			| {
					sendVerificationOTP?: boolean;
			  };
		genericOAuth?: {
			config: any[];
		};
		oneTap?: boolean | PluginOptions;
		passkey?: boolean | PluginOptions;
		apiKey?: boolean;
		admin?: boolean | PluginOptions;
		organization?: boolean | PluginOptions;
		bearer?: boolean;
		multiSession?: boolean | PluginOptions;
		openAPI?: boolean | PluginOptions;
		jwt?: boolean | PluginOptions;
		twoFactor?: boolean | PluginOptions;
		sso?: boolean | PluginOptions;
	};
}

export interface PluginOptions {
	enabled?: boolean;
}

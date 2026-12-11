import { defineEnvVars } from '@sveltejs/kit/env';

export const variables = defineEnvVars({
	SITE_URL: {
		public: true,
		schema: (value) => value || undefined,
		description:
			'Canonical site URL (e.g. https://omnisvelte.dev). Optional; falls back to site config.'
	}
});

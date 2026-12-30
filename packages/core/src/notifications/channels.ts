/** Built-in channel adapter helpers (no extra deps). */

export interface TwilioSmsConfig {
	accountSid: string;
	authToken: string;
	from: string;
	fetch?: typeof fetch;
}

export function twilioSms(config: TwilioSmsConfig) {
	return async (message: { to: string; text: string }) => {
		const auth = btoa(`${config.accountSid}:${config.authToken}`);
		const body = new URLSearchParams({ To: message.to, From: config.from, Body: message.text });
		const res = await (config.fetch ?? fetch)(
			`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(config.accountSid)}/Messages.json`,
			{
				method: 'POST',
				headers: {
					Authorization: `Basic ${auth}`,
					'content-type': 'application/x-www-form-urlencoded'
				},
				body
			}
		);
		if (!res.ok) throw new Error(`[omni:notification:sms] Twilio failed (${res.status})`);
	};
}

export interface VonageSmsConfig {
	apiKey: string;
	apiSecret: string;
	from: string;
	fetch?: typeof fetch;
}

export function vonageSms(config: VonageSmsConfig) {
	return async (message: { to: string; text: string }) => {
		const res = await (config.fetch ?? fetch)('https://rest.nexmo.com/sms/json', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({
				api_key: config.apiKey,
				api_secret: config.apiSecret,
				from: config.from,
				to: message.to,
				text: message.text
			})
		});
		if (!res.ok) throw new Error(`[omni:notification:sms] Vonage failed (${res.status})`);
		const data: any = await res.json().catch(() => null);
		const msg = data?.messages?.[0];
		if (msg && msg.status && msg.status !== '0') {
			throw new Error(`[omni:notification:sms] Vonage error: ${msg['error-text'] ?? msg.status}`);
		}
	};
}

export interface SlackWebhookConfig {
	url: string;
	fetch?: typeof fetch;
}

export function slackWebhook(config: SlackWebhookConfig) {
	return async (message: { webhookUrl?: string; text: string }) => {
		const url = message.webhookUrl ?? config.url;
		const res = await (config.fetch ?? fetch)(url, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ text: message.text })
		});
		if (!res.ok) throw new Error(`[omni:notification:slack] webhook failed (${res.status})`);
	};
}

export interface SignedWebhookConfig {
	/** Header name for signature (default: x-omni-signature). */
	header?: string;
	/** HMAC secret. */
	secret: string;
	/** Hash algorithm for Web Crypto (default: SHA-256). */
	algorithm?: 'SHA-256' | 'SHA-1';
	fetch?: typeof fetch;
}

async function hmacHex(secret: string, payload: string, algorithm: 'SHA-256' | 'SHA-1') {
	const enc = new TextEncoder();
	const key = await crypto.subtle.importKey(
		'raw',
		enc.encode(secret),
		{ name: 'HMAC', hash: algorithm },
		false,
		['sign']
	);
	const sig = await crypto.subtle.sign('HMAC', key, enc.encode(payload));
	return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function signedWebhook(config: SignedWebhookConfig) {
	return async (message: { url: string; payload?: any; headers?: Record<string, string> }) => {
		const body = JSON.stringify(message.payload ?? {});
		const signature = await hmacHex(config.secret, body, config.algorithm ?? 'SHA-256');
		const res = await (config.fetch ?? fetch)(message.url, {
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				[config.header ?? 'x-omni-signature']: signature,
				...(message.headers ?? {})
			},
			body
		});
		if (!res.ok) throw new Error(`[omni:notification:webhook] failed (${res.status})`);
	};
}

export interface WebPushConfig {
	/** Web Push send function (provide your own web-push/FCM adapter). */
	send: (message: {
		token?: string;
		title: string;
		body?: string;
		data?: Record<string, any>;
	}) => Promise<void> | void;
}

/** Adapter wrapper for push providers (FCM/APNs/web-push) via a user-supplied send function. */
export function pushAdapter(config: WebPushConfig) {
	return async (message: {
		token?: string;
		title: string;
		body?: string;
		data?: Record<string, any>;
	}) => {
		await config.send(message);
	};
}

export interface FcmPushConfig {
	projectId: string;
	/** OAuth2 access token (or a function that returns one). */
	accessToken: string | (() => Promise<string> | string);
	fetch?: typeof fetch;
}

/** Firebase Cloud Messaging (HTTP v1) push adapter. No extra deps; provide an access token. */
export function fcmPush(config: FcmPushConfig) {
	return async (message: {
		token?: string;
		title: string;
		body?: string;
		data?: Record<string, string>;
	}) => {
		if (!message.token) throw new Error('[omni:notification:push] FCM requires a device token');
		const token =
			typeof config.accessToken === 'function' ? await config.accessToken() : config.accessToken;
		const res = await (config.fetch ?? fetch)(
			`https://fcm.googleapis.com/v1/projects/${encodeURIComponent(config.projectId)}/messages:send`,
			{
				method: 'POST',
				headers: { Authorization: `Bearer ${token}`, 'content-type': 'application/json' },
				body: JSON.stringify({
					message: {
						token: message.token,
						notification: { title: message.title, body: message.body },
						data: message.data
					}
				})
			}
		);
		if (!res.ok) throw new Error(`[omni:notification:push] FCM failed (${res.status})`);
	};
}

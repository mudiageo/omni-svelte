import type { MailMessage } from './index.js';

export interface SmtpConfig {
	host: string;
	port: number;
	secure?: boolean;
	auth?: { user: string; pass: string };
}

export interface SesConfig {
	region?: string;
	accessKeyId?: string;
	secretAccessKey?: string;
	sessionToken?: string;
}

export interface MailProviderConfig {
	apiKey?: string;
	smtp?: SmtpConfig;
	ses?: SesConfig;
	/** Override the provider API endpoint (useful for proxies/tests). */
	endpoint?: string;
}

export function recipients(value?: string | string[]): string[] {
	if (!value) return [];
	return Array.isArray(value) ? value : [value];
}

function parseAddress(value?: string): { email: string; name?: string } | undefined {
	if (!value) return undefined;
	const m = value.match(/^\s*(.*?)\s*<([^>]+)>\s*$/);
	if (m) return { email: m[2].trim(), ...(m[1] ? { name: m[1].trim() } : {}) };
	return { email: value.trim() };
}

async function postJson(url: string, headers: Record<string, string>, body: unknown, name: string) {
	const res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body) });
	if (!res.ok) {
		throw new Error(`[omni:mail] ${name} failed: ${res.status} ${await res.text()}`);
	}
}

export async function sendViaResend(
	message: MailMessage,
	config: MailProviderConfig
): Promise<void> {
	const key = config.apiKey ?? (globalThis as any).process?.env?.RESEND_API_KEY;
	if (!key) throw new Error('[omni:mail] resend provider requires apiKey or RESEND_API_KEY');
	await postJson(
		config.endpoint ?? 'https://api.resend.com/emails',
		{ Authorization: `Bearer ${key}`, 'content-type': 'application/json' },
		{
			from: message.from,
			to: recipients(message.to),
			subject: message.subject,
			html: message.html,
			text: message.text,
			reply_to: message.replyTo,
			cc: message.cc,
			bcc: message.bcc,
			...(message.headers ? { headers: message.headers } : {})
		},
		'resend'
	);
}

export async function sendViaSendGrid(
	message: MailMessage,
	config: MailProviderConfig
): Promise<void> {
	const key = config.apiKey ?? (globalThis as any).process?.env?.SENDGRID_API_KEY;
	if (!key) throw new Error('[omni:mail] sendgrid provider requires apiKey or SENDGRID_API_KEY');
	const content: Array<{ type: string; value: string }> = [];
	if (message.text) content.push({ type: 'text/plain', value: message.text });
	if (message.html) content.push({ type: 'text/html', value: message.html });
	if (content.length === 0) content.push({ type: 'text/plain', value: '' });
	await postJson(
		config.endpoint ?? 'https://api.sendgrid.com/v3/mail/send',
		{ Authorization: `Bearer ${key}`, 'content-type': 'application/json' },
		{
			personalizations: [
				{
					to: recipients(message.to).map((email) => parseAddress(email) ?? { email }),
					...(recipients(message.cc).length
						? { cc: recipients(message.cc).map((email) => parseAddress(email) ?? { email }) }
						: {}),
					...(recipients(message.bcc).length
						? { bcc: recipients(message.bcc).map((email) => parseAddress(email) ?? { email }) }
						: {})
				}
			],
			from: parseAddress(message.from),
			subject: message.subject,
			content,
			...(message.replyTo ? { reply_to: parseAddress(message.replyTo) } : {}),
			...(message.headers ? { headers: message.headers } : {})
		},
		'sendgrid'
	);
}

export async function sendViaPostmark(
	message: MailMessage,
	config: MailProviderConfig
): Promise<void> {
	const key = config.apiKey ?? (globalThis as any).process?.env?.POSTMARK_SERVER_TOKEN;
	if (!key)
		throw new Error('[omni:mail] postmark provider requires apiKey or POSTMARK_SERVER_TOKEN');
	await postJson(
		config.endpoint ?? 'https://api.postmarkapp.com/email',
		{ 'X-Postmark-Server-Token': key, 'content-type': 'application/json' },
		{
			From: message.from,
			To: recipients(message.to).join(','),
			Subject: message.subject,
			HtmlBody: message.html,
			TextBody: message.text,
			ReplyTo: message.replyTo,
			Cc: recipients(message.cc).length ? recipients(message.cc).join(',') : undefined,
			Bcc: recipients(message.bcc).length ? recipients(message.bcc).join(',') : undefined,
			Headers: message.headers
				? Object.entries(message.headers).map(([Name, Value]) => ({ Name, Value }))
				: undefined,
			Metadata: message.tags ? { tags: message.tags.join(',') } : undefined
		},
		'postmark'
	);
}

export async function sendViaSmtp(message: MailMessage, config: MailProviderConfig): Promise<void> {
	const smtp = config.smtp;
	if (!smtp?.host) throw new Error('[omni:mail] smtp provider requires smtp config');
	let nodemailer: any;
	try {
		nodemailer = await import(/* @vite-ignore */ 'nodemailer');
	} catch {
		throw new Error('[omni:mail] smtp provider requires optional dependency "nodemailer"');
	}
	const transporter = nodemailer.createTransport(smtp);
	await transporter.sendMail({
		from: message.from,
		to: message.to,
		subject: message.subject,
		html: message.html,
		text: message.text,
		cc: message.cc,
		bcc: message.bcc,
		replyTo: message.replyTo,
		headers: message.headers,
		attachments: message.attachments
	});
}

export async function sendViaSes(message: MailMessage, config: MailProviderConfig): Promise<void> {
	const region = config.ses?.region ?? (globalThis as any).process?.env?.AWS_REGION;
	if (!region) throw new Error('[omni:mail] ses provider requires ses.region or AWS_REGION');
	let sdk: any;
	try {
		sdk = await import(/* @vite-ignore */ '@aws-sdk/client-ses');
	} catch {
		throw new Error('[omni:mail] ses provider requires optional dependency "@aws-sdk/client-ses"');
	}
	const client = new sdk.SESClient({
		region,
		...(config.ses?.accessKeyId
			? {
					credentials: {
						accessKeyId: config.ses.accessKeyId,
						secretAccessKey: config.ses.secretAccessKey,
						...(config.ses.sessionToken ? { sessionToken: config.ses.sessionToken } : {})
					}
				}
			: {})
	});
	await client.send(
		new sdk.SendEmailCommand({
			Source: message.from,
			Destination: {
				ToAddresses: recipients(message.to),
				...(message.cc ? { CcAddresses: recipients(message.cc) } : {}),
				...(message.bcc ? { BccAddresses: recipients(message.bcc) } : {})
			},
			Message: {
				Subject: { Data: message.subject, Charset: 'UTF-8' },
				Body: {
					...(message.text ? { Text: { Data: message.text, Charset: 'UTF-8' } } : {}),
					...(message.html ? { Html: { Data: message.html, Charset: 'UTF-8' } } : {})
				}
			},
			...(message.replyTo ? { ReplyToAddresses: [message.replyTo] } : {})
		})
	);
}

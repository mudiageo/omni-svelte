import { defineJob } from '../queue/index.js';
import {
	sendViaResend,
	sendViaSendGrid,
	sendViaPostmark,
	sendViaSmtp,
	sendViaSes,
	recipients,
	__resetMailDriversForTests
} from './drivers.js';
import type { MailProviderConfig } from './drivers.js';
export type { SmtpConfig, SesConfig, MailProviderConfig } from './drivers.js';

/**
 * Omni Mail - zero-config functional mail API.
 * Default driver: console (safe for dev; no external deps).
 */

export interface MailConfig extends MailProviderConfig {
	provider?: 'console' | 'log' | 'smtp' | 'resend' | 'sendgrid' | 'postmark' | 'ses';
	from?: string;
	replyTo?: string;
	/** Optional custom transport; overrides `provider`. */
	driver?: (message: MailMessage) => Promise<void> | void;
	/** Optional template renderer for app-managed templates. */
	renderTemplate?: (
		name: string,
		data: Record<string, any>
	) => Promise<Partial<MailMessage>> | Partial<MailMessage>;
}

export interface MailAttachment {
	filename: string;
	content: string | Buffer;
	contentType?: string;
}

export interface MailMessage {
	to: string | string[];
	subject: string;
	html?: string;
	text?: string;
	from?: string;
	replyTo?: string;
	cc?: string | string[];
	bcc?: string | string[];
	attachments?: MailAttachment[];
	headers?: Record<string, string>;
	tags?: string[];
	metadata?: Record<string, any>;
	template?: { name: string; data?: Record<string, any> };
}

export interface Mailable<TInput = void> {
	name: string;
	queue?: string | null;
	build: (input: TInput) => MailMessage | Promise<MailMessage>;
}

export interface MailableInstance {
	__mailable: true;
	name: string;
	queue?: string | null;
	build: () => Promise<MailMessage>;
}

export interface MailableBuilder<TInput = void> {
	(input: TInput): MailableInstance;
	def: Mailable<TInput>;
	queue: (input: TInput, options?: { delay?: string | number; queue?: string }) => Promise<void>;
}

let mailConfig: MailConfig = { provider: 'console', from: 'noreply@localhost' };
const sentMessages: MailMessage[] = [];

export function configureMail(config: MailConfig): void {
	mailConfig = { ...mailConfig, ...config };
}

export function getMailConfig(): Readonly<MailConfig> {
	return mailConfig;
}

/** Test helper */
export function __resetMailForTests(): void {
	mailConfig = { provider: 'console', from: 'noreply@localhost' };
	sentMessages.length = 0;
	mailJob = null;
	__resetMailDriversForTests();
}

/** Test helper */
export function getSentMessages(): readonly MailMessage[] {
	return sentMessages;
}

export function defineMailable<TInput = void>(def: Mailable<TInput>): MailableBuilder<TInput> {
	if (!def?.name) throw new Error('defineMailable: name is required');
	if (typeof def.build !== 'function')
		throw new Error(`defineMailable(${def.name}): build is required`);
	const builder = ((input: TInput) => ({
		__mailable: true as const,
		name: def.name,
		queue: def.queue,
		build: () => Promise.resolve(def.build(input))
	})) as MailableBuilder<TInput>;
	builder.def = def;
	builder.queue = async (input: TInput, options?: { delay?: string | number; queue?: string }) => {
		await mail().later(builder(input), options);
	};
	return builder;
}

function escapeHtml(value: string): string {
	return value
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;')
		.replace(/'/g, '&#39;');
}

function assertNoCrlf(name: string, value: string | undefined): void {
	if (!value) return;
	for (let i = 0; i < value.length; i++) {
		const c = value.charCodeAt(i);
		if (c === 10 || c === 13) throw new Error(`[omni:mail] invalid ${name}: CRLF not allowed`);
	}
}

function reviveAttachmentContent(content: any): string | Buffer {
	if (
		content &&
		typeof content === 'object' &&
		content.type === 'Buffer' &&
		Array.isArray(content.data)
	) {
		return Buffer.from(content.data);
	}
	return content;
}

function normalizeMessage(message: MailMessage): MailMessage {
	return {
		...message,
		...(message.attachments
			? {
					attachments: message.attachments.map((a) => ({
						...a,
						content: reviveAttachmentContent(a.content as any)
					}))
				}
			: {})
	};
}

function applyDefaults(message: MailMessage): MailMessage {
	return {
		...message,
		from: message.from ?? mailConfig.from,
		replyTo: message.replyTo ?? mailConfig.replyTo
	};
}

function assertNoCrlfFields(message: MailMessage): void {
	assertNoCrlf('subject', message.subject);
	assertNoCrlf('from', message.from);
	assertNoCrlf('replyTo', message.replyTo);
	for (const addr of recipients(message.to)) assertNoCrlf('to', addr);
	for (const addr of recipients(message.cc)) assertNoCrlf('cc', addr);
	for (const addr of recipients(message.bcc)) assertNoCrlf('bcc', addr);
	for (const tag of message.tags ?? []) assertNoCrlf('tag', String(tag));
	for (const [k, v] of Object.entries(message.headers ?? {})) {
		assertNoCrlf(`header:${k}`, k);
		assertNoCrlf(`header:${k}`, String(v));
	}
	for (const a of message.attachments ?? []) {
		assertNoCrlf('attachment.filename', a.filename);
		if (a.contentType) assertNoCrlf('attachment.contentType', a.contentType);
	}
}

async function deliver(message: MailMessage): Promise<void> {
	let base = message;
	if (base.template && mailConfig.renderTemplate) {
		const rendered = await mailConfig.renderTemplate(base.template.name, base.template.data ?? {});
		base = { ...rendered, ...base, subject: base.subject || rendered.subject || '' };
	}
	const msg = normalizeMessage(applyDefaults(base));
	assertNoCrlfFields(msg);
	const provider = mailConfig.provider ?? 'console';
	const retain = (provider === 'console' || provider === 'log') && !mailConfig.driver;

	if (mailConfig.driver) {
		await mailConfig.driver(msg);
		return;
	}

	switch (provider) {
		case 'console':
		case 'log': {
			const to = recipients(msg.to).join(', ');
			console.log(
				`[omni:mail] to=${to} subject="${msg.subject}"${
					msg.text
						? `
${msg.text}`
						: ''
				}${
					msg.html
						? `
${msg.html}`
						: ''
				}`
			);
			if (retain) sentMessages.push(msg);
			return;
		}
		case 'resend':
			await sendViaResend(msg, mailConfig);
			return;
		case 'sendgrid':
			await sendViaSendGrid(msg, mailConfig);
			return;
		case 'postmark':
			await sendViaPostmark(msg, mailConfig);
			return;
		case 'smtp':
			await sendViaSmtp(msg, mailConfig);
			return;
		case 'ses':
			await sendViaSes(msg, mailConfig);
			return;
		default:
			throw new Error(`[omni:mail] unknown provider '${provider}'`);
	}
}

let mailJob: ReturnType<typeof defineJob<{ message: MailMessage }, void>> | null = null;
function getMailJob() {
	if (!mailJob) {
		mailJob = defineJob({
			name: '__mail_send__',
			async handle({ data }) {
				await deliver((data as any).message as MailMessage);
			}
		});
	}
	return mailJob;
}

export async function send(message: MailMessage): Promise<void> {
	await deliver(message);
}

export function mail() {
	const msg: Partial<MailMessage> = {};
	const api = {
		to(value: string | string[]) {
			msg.to = value;
			return api;
		},
		cc(value: string | string[]) {
			msg.cc = value;
			return api;
		},
		bcc(value: string | string[]) {
			msg.bcc = value;
			return api;
		},
		from(value: string) {
			msg.from = value;
			return api;
		},
		replyTo(value: string) {
			msg.replyTo = value;
			return api;
		},
		subject(value: string) {
			msg.subject = value;
			return api;
		},
		html(value: string) {
			msg.html = value;
			return api;
		},
		text(value: string) {
			msg.text = value;
			return api;
		},
		async send(
			input: MailMessage | { __mailable: true; build: () => Promise<MailMessage> },
			_options?: { meta?: Record<string, unknown> }
		) {
			const built = '__mailable' in input ? await input.build() : input;
			await deliver({
				...built,
				...(msg.from ? { from: msg.from } : {}),
				...(msg.replyTo ? { replyTo: msg.replyTo } : {}),
				...(msg.cc ? { cc: msg.cc } : {}),
				...(msg.bcc ? { bcc: msg.bcc } : {}),
				...(msg.html ? { html: msg.html } : {}),
				...(msg.text ? { text: msg.text } : {}),
				to: (msg.to ?? built.to) as any,
				subject: (msg.subject ?? built.subject) as any
			});
		},
		async later(
			input:
				| MailMessage
				| {
						__mailable: true;
						build: () => Promise<MailMessage>;
						name?: string;
						queue?: string | null;
				  },
			options?: {
				delay?: string | number;
				queue?: string;
				id?: string;
				dedupeKey?: string;
				meta?: Record<string, unknown>;
				db?: unknown;
				tx?: unknown;
			}
		) {
			const built = '__mailable' in input ? await input.build() : input;
			const mailableQueue =
				'__mailable' in input ? ((input as any).queue as string | null | undefined) : undefined;
			const finalMsg: MailMessage = {
				...built,
				...(msg.from ? { from: msg.from } : {}),
				...(msg.replyTo ? { replyTo: msg.replyTo } : {}),
				...(msg.cc ? { cc: msg.cc } : {}),
				...(msg.bcc ? { bcc: msg.bcc } : {}),
				...(msg.html ? { html: msg.html } : {}),
				...(msg.text ? { text: msg.text } : {}),
				to: (msg.to ?? built.to) as any,
				subject: (msg.subject ?? built.subject) as any
			};
			await getMailJob().dispatch({ message: finalMsg } as any, {
				delay: options?.delay,
				queue: options?.queue ?? mailableQueue ?? undefined,
				...(options?.id ? { id: options.id } : {}),
				...(options?.dedupeKey ? { dedupeKey: options.dedupeKey } : {}),
				...(options?.meta ? { meta: options.meta } : {}),
				...(options?.db ? { db: options.db as any } : {}),
				...(options?.tx ? { tx: options.tx as any } : {})
			});
		}
	};
	return api;
}

export async function sendTemplate(options: {
	to: string | string[];
	subject: string;
	template: string;
	data?: Record<string, any>;
}): Promise<void> {
	let html = options.template;
	const data = options.data ?? {};
	html = html.replace(/{{\s*([\w.-]+)\s*}}/g, (_, k) => {
		if (!Object.hasOwn(data, k)) return '';
		const value = (data as any)[k];
		return escapeHtml(String(value ?? ''));
	});
	await send({ to: options.to, subject: options.subject, html });
}

// Auth email helpers (used by auth flows). Zero-config console provider makes these safe.
export async function sendResetPasswordEmail(
	user: { email: string },
	url: string,
	_request?: unknown
): Promise<void> {
	await send({
		to: user.email,
		subject: 'Reset Your Password',
		html: `<h1>Reset Your Password</h1><p>Click the link below to reset your password:</p><p><a href="${escapeHtml(url)}">${escapeHtml(url)}</a></p><p>If you didn't request this, you can safely ignore this email.</p>`,
		text: `Reset your password: ${url}`
	});
}

export async function sendVerificationEmail(
	user: { email: string },
	url: string,
	_request?: unknown
): Promise<void> {
	await send({
		to: user.email,
		subject: 'Verify Your Email',
		html: `<h1>Verify Your Email</h1><p>Click the link below to verify your email address:</p><p><a href="${escapeHtml(url)}">${escapeHtml(url)}</a></p>`,
		text: `Verify your email: ${url}`
	});
}

export async function sendMagicLink(
	data: { email: string; token: string; url: string },
	_request?: unknown
): Promise<void> {
	await send({
		to: data.email,
		subject: 'Your Magic Link',
		html: `<h1>Sign In</h1><p>Click the link below to sign in:</p><p><a href="${escapeHtml(data.url)}">${escapeHtml(data.url)}</a></p>`,
		text: `Sign in: ${data.url}`
	});
}

export async function sendVerificationOTP(
	data: { email: string; otp: string; type: string },
	_request?: unknown
): Promise<void> {
	await send({
		to: data.email,
		subject: 'Your Verification Code',
		html: `<h1>Verification Code</h1><p>Your code is: <strong>${escapeHtml(data.otp)}</strong></p><p>This code expires in 5 minutes.</p>`,
		text: `Your verification code: ${data.otp}`
	});
}

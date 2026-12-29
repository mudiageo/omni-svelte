import { parseDuration } from '../utils/duration.js';
import type { Duration } from './types.js';

export interface CronSchedule {
	/** Compute the next occurrence strictly after `from`. */
	next(from?: Date): Date;
	/** Interval in ms for @every schedules, or null for calendar cron. */
	intervalMs: number | null;
}

type Field = Set<number>;

const MONTHS: Record<string, number> = {
	jan: 1,
	feb: 2,
	mar: 3,
	apr: 4,
	may: 5,
	jun: 6,
	jul: 7,
	aug: 8,
	sep: 9,
	oct: 10,
	nov: 11,
	dec: 12
};
const DAYS: Record<string, number> = {
	sun: 0,
	mon: 1,
	tue: 2,
	wed: 3,
	thu: 4,
	fri: 5,
	sat: 6
};

function parseField(
	raw: string,
	min: number,
	max: number,
	names?: Record<string, number>
): Field | null {
	const out = new Set<number>();
	for (const part of raw.split(',')) {
		const token = part.trim().toLowerCase();
		if (!token) return null;
		const [rangePart, stepPart] = token.split('/');
		let step = 1;
		if (stepPart !== undefined) {
			if (!/^\d+$/.test(stepPart)) return null;
			step = Number(stepPart);
			if (step < 1) return null;
		}
		const mapName = (s: string): number | null => {
			if (/^\d+$/.test(s)) return Number(s);
			if (names && s in names) return names[s];
			return null;
		};
		let start: number;
		let end: number;
		if (rangePart === '*') {
			start = min;
			end = max;
		} else if (rangePart.includes('-')) {
			const [a, b] = rangePart.split('-');
			const from = mapName(a);
			const to = mapName(b);
			if (from === null || to === null) return null;
			start = from;
			end = to;
			if (start > end) return null;
		} else {
			const v = mapName(rangePart);
			if (v === null) return null;
			start = stepPart !== undefined ? v : v;
			end = stepPart !== undefined ? max : v;
		}
		if (start < min || end > max) return null;
		for (let v = start; v <= end; v += step) out.add(v);
	}
	return out.size ? out : null;
}

function localParts(
	date: Date,
	timezone?: string
): {
	year: number;
	month: number;
	day: number;
	hour: number;
	minute: number;
	weekday: number;
} | null {
	if (!timezone) {
		return {
			year: date.getFullYear(),
			month: date.getMonth() + 1,
			day: date.getDate(),
			hour: date.getHours(),
			minute: date.getMinutes(),
			weekday: date.getDay()
		};
	}
	try {
		const fmt = new Intl.DateTimeFormat('en-US', {
			timeZone: timezone,
			year: 'numeric',
			month: '2-digit',
			day: '2-digit',
			hour: '2-digit',
			minute: '2-digit',
			hourCycle: 'h23',
			weekday: 'short'
		});
		const parts = Object.fromEntries(fmt.formatToParts(date).map((p) => [p.type, p.value]));
		return {
			year: Number(parts.year),
			month: Number(parts.month),
			day: Number(parts.day),
			hour: Number(parts.hour),
			minute: Number(parts.minute),
			weekday: DAYS[parts.weekday.toLowerCase()] ?? 0
		};
	} catch {
		return null;
	}
}

/** Parse a cron expression (`@every`, aliases, or 5-field cron) with optional IANA timezone. */
export function parseCron(expr: string, timezone?: string): CronSchedule | null {
	const trimmed = expr.trim().toLowerCase();
	if (trimmed.startsWith('@every ')) {
		let ms: number;
		try {
			ms = parseDuration(trimmed.slice(7).trim() as Duration);
		} catch {
			return null;
		}
		if (!ms || ms <= 0) return null;
		return { intervalMs: ms, next: (from = new Date()) => new Date(from.getTime() + ms) };
	}
	const aliases: Record<string, string> = {
		'@yearly': '0 0 1 1 *',
		'@annually': '0 0 1 1 *',
		'@monthly': '0 0 1 * *',
		'@weekly': '0 0 * * 0',
		'@daily': '0 0 * * *',
		'@hourly': '0 * * * *'
	};
	const normalized = aliases[trimmed] ?? trimmed;
	const parts = normalized.split(/\s+/);
	if (parts.length !== 5) return null;
	const [minF, hourF, domF, monF, dowF] = parts;
	const minutes = parseField(minF, 0, 59);
	const hours = parseField(hourF, 0, 23);
	const doms = parseField(domF, 1, 31);
	const months = parseField(monF, 1, 12, MONTHS);
	const dows = parseField(dowF, 0, 6, DAYS);
	if (!minutes || !hours || !doms || !months || !dows) return null;
	const domRestricted = domF !== '*';
	const dowRestricted = dowF !== '*';
	if (timezone && !localParts(new Date(), timezone)) return null;

	return {
		intervalMs: null,
		next(from = new Date()) {
			// Start at the next whole minute after `from`.
			const cursor = new Date(Math.floor(from.getTime() / 60_000) * 60_000 + 60_000);
			const limit = cursor.getTime() + 4 * 366 * 24 * 60 * 60_000;
			while (cursor.getTime() <= limit) {
				const p = localParts(cursor, timezone);
				if (
					p &&
					months.has(p.month) &&
					hours.has(p.hour) &&
					minutes.has(p.minute) &&
					(domRestricted || dowRestricted
						? (domRestricted && doms.has(p.day)) || (dowRestricted && dows.has(p.weekday))
						: doms.has(p.day))
				) {
					return new Date(cursor.getTime());
				}
				// Advance by one minute; calendar-aware stepping handles DST shifts better than fixed ms.
				cursor.setTime(cursor.getTime() + 60_000);
			}
			throw new Error(`parseCron: no occurrence found for '${expr}'`);
		}
	};
}

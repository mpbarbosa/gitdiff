// Dates and hashes as shown on screen.

const MINUTE = 60;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const WEEK = 7 * DAY;
const MONTH = 30 * DAY;
const YEAR = 365 * DAY;

/**
 * "3 days ago", or "3d" when `short`. `time` and `now` are seconds since the epoch. Dates in the
 * future (clock skew between machines) read as "now".
 */
export function relativeDate(time: number, now: number, short = false): string {
	const seconds = Math.max(0, now - time);
	const units: [limit: number, size: number, long: string, short: string][] = [
		[HOUR, MINUTE, 'minute', 'm'],
		[DAY, HOUR, 'hour', 'h'],
		[2 * WEEK, DAY, 'day', 'd'],
		[9 * WEEK, WEEK, 'week', 'w'],
		[YEAR, MONTH, 'month', 'mo'],
		[Infinity, YEAR, 'year', 'y']
	];
	if (seconds < MINUTE) return short ? 'now' : 'just now';
	for (const [limit, size, long, abbreviation] of units) {
		if (seconds < limit) {
			const count = Math.floor(seconds / size);
			return short
				? `${count}${abbreviation}`
				: `${count} ${long}${count === 1 ? '' : 's'} ago`;
		}
	}
	return '';
}

const pad = (n: number) => String(n).padStart(2, '0');

/** "2024-01-01 14:05" in the local time zone. */
export function absoluteDate(time: number): string {
	const d = new Date(time * 1000);
	return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function shortHash(hash: string): string {
	return hash.slice(0, 7);
}

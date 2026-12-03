import {describe, expect, it} from 'vitest';
import {relativeDate} from '../src/format.js';

const now = 1_800_000_000;
const ago = (seconds: number, short = false) =>
	relativeDate(now - seconds, now, short);

describe('relativeDate', () => {
	it.each([
		[30, 'just now', 'now'],
		[60, '1 minute ago', '1m'],
		[3 * 3600, '3 hours ago', '3h'],
		[86400, '1 day ago', '1d'],
		[13 * 86400, '13 days ago', '13d'],
		[20 * 86400, '2 weeks ago', '2w'],
		[100 * 86400, '3 months ago', '3mo'],
		[3 * 365 * 86400, '3 years ago', '3y']
	])('%i seconds: "%s" / "%s"', (seconds, long, short) => {
		expect(ago(seconds)).toBe(long);
		expect(ago(seconds, true)).toBe(short);
	});

	it('treats future dates as now', () => {
		expect(relativeDate(now + 500, now)).toBe('just now');
	});
});

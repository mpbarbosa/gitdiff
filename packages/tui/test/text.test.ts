import {describe, expect, it} from 'vitest';
import {
	displayWidth,
	expandTabs,
	fit,
	layoutRow,
	truncate
} from '../src/text.js';

describe('truncate and fit', () => {
	it('counts wide characters as two cells', () => {
		expect(displayWidth('日本')).toBe(4);
		expect(truncate('日本語', 5)).toBe('日本…');
		// "日" would need cells 3-4 of 4; it does not fit before the ellipsis, so a space fills in.
		expect(truncate('a日本', 4)).toBe('a日…');
		expect(truncate('日本語', 4)).toBe('日 …');
	});

	it('never splits an emoji sequence', () => {
		const cut = truncate('ab 👩‍💻 cd', 5);
		expect(cut).toBe('ab  …');
		expect(displayWidth(cut)).toBe(5);
	});

	it('pads to the exact width', () => {
		expect(fit('ab', 4)).toBe('ab  ');
		expect(fit('abcdef', 4)).toBe('abc…');
		expect(fit('x', 0)).toBe('');
	});
});

describe('expandTabs', () => {
	it('expands to the next tab stop, counting wide characters', () => {
		expect(expandTabs('\tx')).toBe('    x');
		expect(expandTabs('ab\tx')).toBe('ab  x');
		expect(expandTabs('日\tx')).toBe('日  x');
	});
});

describe('layoutRow', () => {
	it('sanitizes, fits fixed columns and pads to the row width', () => {
		const row = layoutRow([{text: 'abc', width: 5}, {text: 'x\x1b[2Jy'}], 12);
		const text = row.map((s) => s.text).join('');
		expect(text).toBe(`abc  x${String.fromCodePoint(0x241b)}[2Jy `);
		expect(displayWidth(text)).toBe(12);
	});

	it('cuts the row at the width', () => {
		const row = layoutRow([{text: 'hello '}, {text: 'world'}], 8);
		expect(row.map((s) => s.text).join('')).toBe('hello w…');
	});
});

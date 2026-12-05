import {
	CROSS,
	DOWN,
	layoutGraph,
	LEFT,
	NODE,
	RIGHT,
	UP,
	type GraphRow
} from '@gitdiff/core';
import {describe, expect, it} from 'vitest';
import {
	cellGlyph,
	detectCharset,
	graphSegments,
	usedColumns
} from '../src/graph.js';

const text = (row: GraphRow, columns: number, charset?: 'ascii') =>
	graphSegments(row, columns, charset)
		.map((s) => s.text)
		.join('');

// Every combination of directions a layout row can produce.
const SHAPES = [
	UP | DOWN,
	LEFT | RIGHT,
	DOWN | RIGHT,
	DOWN | LEFT,
	UP | RIGHT,
	UP | LEFT,
	UP | DOWN | RIGHT,
	UP | DOWN | LEFT,
	DOWN | LEFT | RIGHT,
	UP | LEFT | RIGHT,
	UP | DOWN | LEFT | RIGHT
];

describe('cellGlyph', () => {
	it('gives every shape its own box-drawing character', () => {
		const glyphs = SHAPES.map((shape) => cellGlyph(shape));
		expect(new Set(glyphs).size).toBe(SHAPES.length);
		expect(glyphs.every((g) => g.trim().length === 1)).toBe(true);
	});

	it('draws a crossing as an unbroken vertical line, unlike a junction', () => {
		const crossing = UP | DOWN | LEFT | RIGHT | CROSS;
		expect(cellGlyph(crossing)).toBe('│');
		expect(cellGlyph(UP | DOWN | LEFT | RIGHT)).toBe('┼');
		expect(cellGlyph(crossing, 'ascii')).toBe('|');
	});

	it('draws the commit as a dot, in both charsets', () => {
		expect(cellGlyph(NODE | UP | DOWN)).toBe('●');
		expect(cellGlyph(NODE, 'ascii')).toBe('*');
	});
});

describe('graphSegments', () => {
	// m merges b; b and a both come from c.
	const rows = layoutGraph([
		{hash: 'm', parents: ['a', 'b']},
		{hash: 'b', parents: ['c']},
		{hash: 'a', parents: ['c']},
		{hash: 'c', parents: []}
	]);

	it('draws a merge, its branch and the fork point', () => {
		expect(rows.map((row) => text(row, 2))).toEqual([
			'●─╮ ',
			'│ ● ',
			'● │ ',
			'●─╯ '
		]);
		expect(rows.map((row) => text(row, 2, 'ascii'))).toEqual([
			'*-. ',
			'| * ',
			'* | ',
			"*-' "
		]);
	});

	it('pads narrower rows to the width asked for', () => {
		const linear = layoutGraph([{hash: 'a', parents: []}]);
		expect(text(linear[0]!, 3)).toBe('●     ');
	});

	it('folds lanes past the cap into one column', () => {
		const wide = layoutGraph([
			{hash: 'o', parents: ['p', 'q', 'r', 's']},
			{hash: 's', parents: []}
		]);
		expect(usedColumns(wide[0]!)).toBe(4);
		expect(text(wide[0]!, 3)).toBe('●─┬─┄ ');
		// A commit in a folded column is drawn in the fold column, so it is never lost.
		expect(text(wide[1]!, 3)).toBe('│ │ ● ');
	});

	it('colours each lane, and a horizontal line like the lane it leads to', () => {
		const segments = graphSegments(rows[0]!, 2);
		expect(segments.map((s) => s.color)).toEqual([
			'magenta',
			'cyan',
			'cyan',
			undefined
		]);
		expect(segments[0]!.bold).toBe(true);
	});
});

describe('detectCharset', () => {
	it('uses box drawing in a UTF-8 locale and ASCII otherwise', () => {
		expect(detectCharset({LANG: 'en_US.UTF-8'})).toBe('unicode');
		expect(detectCharset({LC_ALL: 'C', LANG: 'en_US.UTF-8'})).toBe('ascii');
		expect(detectCharset({LC_CTYPE: 'pt_BR.utf8'})).toBe('unicode');
		expect(detectCharset({})).toBe('ascii');
	});
});

// The bits are part of the layout's contract with the drawing; a renumbering must show up here.
it('uses distinct bits for each direction', () => {
	const bits = [UP, DOWN, LEFT, RIGHT, NODE, CROSS];
	expect(bits.reduce((a, b) => a | b)).toBe(63);
});

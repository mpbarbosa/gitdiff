// Draws laid-out graph rows (from @gitdiff/core) as text: one character per column and one for the
// gap after it, so each column is two cells wide. Box-drawing characters by default; ASCII for
// terminals without them.

import {CROSS, DOWN, LEFT, NODE, RIGHT, UP, type GraphRow} from '@gitdiff/core';
import type {Segment} from './text.js';

export type Charset = 'unicode' | 'ascii';

interface Glyphs {
	node: string;
	fold: string;
	horizontal: string;
	/** By the directions a cell's lines leave it in. */
	lines: Record<number, string>;
}

const UNICODE: Glyphs = {
	node: '●',
	fold: '┄',
	horizontal: '─',
	lines: {
		[UP | DOWN]: '│',
		[LEFT | RIGHT]: '─',
		[DOWN | RIGHT]: '╭',
		[DOWN | LEFT]: '╮',
		[UP | RIGHT]: '╰',
		[UP | LEFT]: '╯',
		[UP | DOWN | RIGHT]: '├',
		[UP | DOWN | LEFT]: '┤',
		[DOWN | LEFT | RIGHT]: '┬',
		[UP | LEFT | RIGHT]: '┴',
		[UP | DOWN | LEFT | RIGHT]: '┼'
	}
};

const ASCII: Glyphs = {
	node: '*',
	fold: '~',
	horizontal: '-',
	lines: {
		[UP | DOWN]: '|',
		[LEFT | RIGHT]: '-',
		[DOWN | RIGHT]: '.',
		[DOWN | LEFT]: '.',
		[UP | RIGHT]: "'",
		[UP | LEFT]: "'",
		[UP | DOWN | RIGHT]: '|',
		[UP | DOWN | LEFT]: '|',
		[DOWN | LEFT | RIGHT]: '.',
		[UP | LEFT | RIGHT]: "'",
		[UP | DOWN | LEFT | RIGHT]: '+'
	}
};

/** Lane colours, in the order lanes take them. */
export const GRAPH_COLORS = [
	'magenta',
	'cyan',
	'green',
	'yellow',
	'blue',
	'red'
] as const;

/** The character for one cell. A lane crossing a horizontal line is drawn unbroken, as `│`. */
export function cellGlyph(cell: number, charset: Charset = 'unicode'): string {
	const glyphs = charset === 'ascii' ? ASCII : UNICODE;
	if (cell & NODE) return glyphs.node;
	if (cell & CROSS) return glyphs.lines[UP | DOWN]!;
	return glyphs.lines[cell & (UP | DOWN | LEFT | RIGHT)] ?? ' ';
}

/** How many columns a row uses, ignoring empty ones on the right. */
export function usedColumns(row: GraphRow): number {
	let n = row.cells.length;
	while (n > 0 && row.cells[n - 1] === 0) n--;
	return n;
}

/**
 * One row of the graph as segments, `2 * columns` cells wide. Lanes from column `columns - 1` on
 * are folded into that column: it shows the commit if the commit is there, otherwise `┄` when any
 * lane is.
 */
export function graphSegments(
	row: GraphRow,
	columns: number,
	charset: Charset = 'unicode'
): Segment[] {
	const glyphs = charset === 'ascii' ? ASCII : UNICODE;
	const {cells, colors, column: node} = row;
	const color = (i: number): string =>
		GRAPH_COLORS[colors[i]! % GRAPH_COLORS.length]!;
	// A cell where a line reaches the commit's horizontal line, rather than crossing it.
	const isEnd = (i: number) =>
		i !== node && cells[i]! & (UP | DOWN) && !(cells[i]! & CROSS);
	/** A horizontal line takes the colour of the line it leads to, further from the commit. */
	const gapColor = (i: number) => {
		if (i >= node) {
			for (let j = i + 1; j < cells.length; j++) if (isEnd(j)) return color(j);
		} else {
			for (let j = i; j >= 0; j--) if (isEnd(j)) return color(j);
		}
		return color(node);
	};

	const out: Segment[] = [];
	const folds = cells.length > columns;
	const shown = folds ? columns - 1 : columns;
	for (let i = 0; i < shown; i++) {
		const cell = cells[i] ?? 0;
		const text = cellGlyph(cell, charset);
		const style =
			cell & (UP | DOWN | NODE)
				? {color: color(i), ...(cell & NODE ? {bold: true} : {})}
				: {color: gapColor(i)};
		out.push(text === ' ' ? {text} : {text, ...style});
		const right = cell & RIGHT && i + 1 < columns;
		out.push(
			right ? {text: glyphs.horizontal, color: gapColor(i)} : {text: ' '}
		);
	}
	if (folds) {
		const hidden = [...cells.subarray(columns - 1)];
		if (node >= columns - 1) {
			out.push({text: glyphs.node, color: color(node), bold: true});
		} else if (hidden.some(Boolean)) {
			out.push({text: glyphs.fold, dimColor: true});
		} else {
			out.push({text: ' '});
		}
		out.push({text: ' '});
	}
	return out;
}

/**
 * The charset the terminal can show: ASCII when the locale is not UTF-8. The first of LC_ALL,
 * LC_CTYPE and LANG that is set decides, as it does for other programs.
 */
export function detectCharset(env: NodeJS.ProcessEnv = process.env): Charset {
	const locale = env.LC_ALL || env.LC_CTYPE || env.LANG || '';
	return /utf-?8/i.test(locale) ? 'unicode' : 'ascii';
}

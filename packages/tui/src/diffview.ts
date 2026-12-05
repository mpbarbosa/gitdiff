// Turns parsed diffs into rows: unified, or side by side on wide terminals, with syntax colours and
// the changed words of each edited line marked. Pure functions: no Ink, no git.

import {
	diffWords,
	pairChangedLines,
	type DiffLine,
	type FileDiff,
	type Hunk,
	type WordSpan
} from '@gitdiff/core';
import stringWidth from 'string-width';
import {highlightLines, languageFor, type Token} from './highlight.js';
import {fitSegments, type Row, type Segment, type Style} from './text.js';

/**
 * `full`: syntax colours, and backgrounds for changed lines and words (256 colours or more).
 * `basic`: red and green text, with changed words in inverse, for terminals with fewer colours.
 */
export type ColorMode = 'full' | 'basic';

export interface DiffView {
	width: number;
	/** Side by side. The caller decides, from the width and the user's choice. */
	split: boolean;
	colors: ColorMode;
	/** Show large files in full instead of collapsing them. */
	expanded: boolean;
}

/**
 * Rows where a change starts: the first row of each run of added or deleted lines, and the header
 * of a file whose change has no lines to show (binary, collapsed, or only renamed). Rows keep their
 * identity when copied into the detail pane, so the app finds them there with `isChangeStart`.
 */
const changeStarts = new WeakSet<Row>();

/** Marks `row` as the start of a change and returns it. */
function changeStart(row: Row): Row {
	changeStarts.add(row);
	return row;
}

/** Whether a row from `diffRows` is where a change starts, for jumping between changes. */
export function isChangeStart(row: Row): boolean {
	return changeStarts.has(row);
}

/**
 * Files with more added and deleted lines than this are collapsed until expanded. Unchanged lines
 * do not count, so showing whole files collapses no more files than showing only the changes.
 */
export const LARGE_FILE_LINES = 400;

/** Narrowest terminal that gets side by side: two 80-column halves. */
export const SPLIT_MIN_WIDTH = 160;

const ADD_BG = '#12351d';
const ADD_WORD_BG = '#22693a';
const DELETE_BG = '#3d1616';
const DELETE_WORD_BG = '#7d2a2a';

/** Token colours by highlight.js class, after One Dark. */
const SYNTAX: Record<string, string> = {
	keyword: '#c678dd',
	built_in: '#56b6c2',
	symbol: '#56b6c2',
	type: '#e5c07b',
	class: '#e5c07b',
	bullet: '#e5c07b',
	literal: '#d19a66',
	number: '#d19a66',
	'selector-class': '#d19a66',
	string: '#98c379',
	regexp: '#98c379',
	comment: '#7f848e',
	doctag: '#7f848e',
	quote: '#7f848e',
	title: '#61afef',
	section: '#61afef',
	link: '#61afef',
	attr: '#e06c75',
	attribute: '#e06c75',
	variable: '#e06c75',
	property: '#e06c75',
	tag: '#e06c75',
	name: '#e06c75',
	'selector-tag': '#e06c75',
	'template-variable': '#e06c75',
	meta: '#abb2bf'
};

const MARKER = {add: '+', delete: '-', context: ' '} as const;

/** A piece of a line with its syntax kind and whether it is a changed word. */
interface Piece {
	text: string;
	kind: string | null;
	changed: boolean;
}

/** Cuts a line at both the token and the word-span boundaries, so each piece has one of each. */
function overlay(
	tokens: readonly Token[],
	spans: readonly WordSpan[] | null
): Piece[] {
	const pieces: Piece[] = [];
	const words = spans ?? [];
	let w = 0;
	let wordLeft = words[0]?.text.length ?? Infinity;
	for (const token of tokens) {
		let text = token.text;
		while (text) {
			const take = Math.min(text.length, wordLeft);
			pieces.push({
				text: text.slice(0, take),
				kind: token.kind,
				changed: words[w]?.changed ?? false
			});
			text = text.slice(take);
			wordLeft -= take;
			if (wordLeft === 0) {
				w++;
				wordLeft = words[w]?.text.length ?? Infinity;
			}
		}
	}
	return pieces;
}

const graphemes = new Intl.Segmenter(undefined, {granularity: 'grapheme'});

/** Expands tabs across pieces, counting columns in cells from the start of the line. */
function expandTabs(pieces: Piece[], tabWidth = 4): Piece[] {
	let column = 0;
	return pieces.map((piece) => {
		if (!piece.text.includes('\t')) {
			column += stringWidth(piece.text);
			return piece;
		}
		let text = '';
		for (const {segment} of graphemes.segment(piece.text)) {
			if (segment === '\t') {
				const spaces = tabWidth - (column % tabWidth);
				text += ' '.repeat(spaces);
				column += spaces;
			} else {
				text += segment;
				column += stringWidth(segment);
			}
		}
		return {...piece, text};
	});
}

function lineStyle(type: DiffLine['type'], colors: ColorMode): Style {
	if (colors === 'basic')
		return type === 'add'
			? {color: 'green'}
			: type === 'delete'
				? {color: 'red'}
				: {};
	return type === 'add'
		? {backgroundColor: ADD_BG}
		: type === 'delete'
			? {backgroundColor: DELETE_BG}
			: {};
}

function pieceSegment(
	piece: Piece,
	type: DiffLine['type'],
	colors: ColorMode
): Segment {
	const base = lineStyle(type, colors);
	if (colors === 'basic') {
		return {
			text: piece.text,
			...base,
			...(piece.changed ? {inverse: true} : {})
		};
	}
	const color = piece.kind ? SYNTAX[piece.kind] : undefined;
	return {
		text: piece.text,
		...base,
		...(color ? {color} : {}),
		...(piece.changed
			? {backgroundColor: type === 'add' ? ADD_WORD_BG : DELETE_WORD_BG}
			: {})
	};
}

/** Each line of a hunk as styled segments, without its marker. */
function styleHunk(
	hunk: Hunk,
	path: string | null,
	colors: ColorMode
): Segment[][] {
	const lines = hunk.lines;
	const language = colors === 'full' ? languageFor(path) : null;
	const tokens: Token[][] = lines.map((line) => [
		{text: line.content, kind: null}
	]);
	if (language) {
		// Each side as one text, so comments and strings that span lines are coloured throughout.
		for (const side of ['delete', 'add'] as const) {
			const indexes = lines.flatMap((line, i) =>
				line.type === side || line.type === 'context' ? [i] : []
			);
			const highlighted = highlightLines(
				indexes.map((i) => lines[i]!.content),
				language
			);
			for (const [k, i] of indexes.entries()) {
				// Context lines take the new side's colours; both sides agree on them anyway.
				if (side === 'delete' && lines[i]!.type === 'context') continue;
				const line = highlighted[k] ?? [];
				if (line.map((t) => t.text).join('') === lines[i]!.content)
					tokens[i] = line;
			}
		}
	}
	const spans = new Map<number, WordSpan[]>();
	for (const [d, a] of pairChangedLines(hunk)) {
		const words = diffWords(lines[d]!.content, lines[a]!.content);
		if (!words) continue;
		spans.set(d, words.old);
		spans.set(a, words.new);
	}
	return lines.map((line, i) =>
		expandTabs(overlay(tokens[i]!, spans.get(i) ?? null)).map((piece) =>
			pieceSegment(piece, line.type, colors)
		)
	);
}

const STATUS_COLOR: Record<FileDiff['status'], string> = {
	added: 'green',
	modified: 'yellow',
	deleted: 'red',
	renamed: 'cyan',
	copied: 'cyan',
	typechange: 'magenta',
	unmerged: 'red',
	unknown: 'gray'
};

/** "1.5 KiB" and the like. */
export function formatSize(bytes: number): string {
	if (bytes < 1024) return `${bytes} B`;
	const units = ['KiB', 'MiB', 'GiB'];
	let value = bytes / 1024;
	let unit = 0;
	while (value >= 1024 && unit < units.length - 1) {
		value /= 1024;
		unit++;
	}
	return `${value.toFixed(1)} ${units[unit]}`;
}

/** What a binary file's change did to its size: "1000 B → 1.5 KiB (+500 B)". */
export function binarySummary(file: FileDiff): string {
	const before = file.oldSize ?? null;
	const after = file.newSize ?? null;
	if (before === null && after === null) return 'Binary file';
	if (before === null) return `Binary file added: ${formatSize(after!)}`;
	if (after === null) return `Binary file deleted: ${formatSize(before)}`;
	const change = after - before;
	const delta =
		change === 0
			? 'same size'
			: `${change > 0 ? '+' : '−'}${formatSize(Math.abs(change))}`;
	return `Binary file: ${formatSize(before)} → ${formatSize(after)} (${delta})`;
}

function fileHeader(file: FileDiff): Row[] {
	const path =
		file.status === 'renamed' || file.status === 'copied'
			? `${file.oldPath} → ${file.newPath}`
			: (file.newPath ?? file.oldPath ?? '');
	const notes: string[] = [];
	if (file.status === 'added') notes.push('new file');
	if (file.status === 'deleted') notes.push('deleted');
	if (file.status === 'copied') notes.push('copy');
	if (file.similarity !== undefined && file.status !== 'modified') {
		notes.push(`${file.similarity}% similar`);
	}
	if (file.oldMode && file.newMode && file.oldMode !== file.newMode) {
		notes.push(`mode ${file.oldMode} → ${file.newMode}`);
	}
	const rows: Row[] = [
		[],
		[
			{text: '━━ ', color: STATUS_COLOR[file.status]},
			{text: path, bold: true},
			...(notes.length
				? [{text: `  (${notes.join(', ')})`, dimColor: true}]
				: [])
		]
	];
	if (file.binary) rows.push([{text: binarySummary(file), dimColor: true}]);
	return rows;
}

const changedLines = (file: FileDiff) =>
	file.hunks.reduce(
		(sum, h) => sum + h.lines.filter((l) => l.type !== 'context').length,
		0
	);

/** The diff of every file, as rows `view.width` wide. */
export function diffRows(files: readonly FileDiff[], view: DiffView): Row[] {
	const rows: Row[] = [];
	for (const file of files) {
		const header = fileHeader(file);
		rows.push(...header);
		const size = changedLines(file);
		const collapsed = size > LARGE_FILE_LINES && !view.expanded;
		// No changed lines to jump to: the file itself is the change.
		if (size === 0 || collapsed) changeStart(header[1]!);
		if (collapsed) {
			rows.push([
				{
					text: `Large diff collapsed: ${size.toLocaleString('en')} changed lines. Press e to expand.`,
					dimColor: true
				}
			]);
			continue;
		}
		const path = file.newPath ?? file.oldPath;
		const total = file.hunks.reduce((sum, h) => sum + h.lines.length, 0);
		let hunks = file.hunks;
		if (total > MAX_FILE_LINES) {
			hunks = file.hunks.flatMap((h) => trimContext(h));
			const shown = hunks.reduce((sum, h) => sum + h.lines.length, 0);
			if (shown < total) {
				rows.push([
					{
						text: `Too long to show whole: ${total.toLocaleString('en')} lines. Showing the changes.`,
						dimColor: true
					}
				]);
			}
		}
		for (const hunk of hunks) {
			rows.push([{text: hunk.header, color: 'cyan'}]);
			const styled = styleHunk(hunk, path, view.colors);
			if (view.split) rows.push(...splitRows(hunk, styled, view));
			else rows.push(...unifiedRows(hunk, styled, view));
		}
	}
	return rows;
}

/**
 * Most lines a file's diff shows, unchanged ones included. Whole files past this keep only the
 * unchanged lines near their changes, as git shows them by default, so a huge file with a few
 * changes does not build, colour and hold a row for every line.
 */
export const MAX_FILE_LINES = 20_000;

/** Unchanged lines kept around each change when a file is cut down: git's default. */
const CONTEXT = 3;

/** git's `-start,count` for one side of a hunk header; a count of 1 is left out, as git does. */
function range(start: number, count: number): string {
	return count === 1 ? `${start}` : `${start},${count}`;
}

/**
 * The hunk cut down to its changes and `context` unchanged lines around each, as git would have
 * produced it with that much context: one hunk per group of changes, with headers to match.
 */
export function trimContext(hunk: Hunk, context = CONTEXT): Hunk[] {
	const lines = hunk.lines;
	// Ranges of line indexes to keep, merged where they touch.
	const keep: [number, number][] = [];
	for (const [i, line] of lines.entries()) {
		if (line.type === 'context') continue;
		const from = Math.max(0, i - context);
		const to = Math.min(lines.length - 1, i + context);
		const last = keep.at(-1);
		if (last && from <= last[1] + 1) last[1] = Math.max(last[1], to);
		else keep.push([from, to]);
	}
	let oldBefore = 0;
	let newBefore = 0;
	let at = 0;
	return keep.map(([from, to]) => {
		for (; at < from; at++) {
			if (lines[at]!.type !== 'add') oldBefore++;
			if (lines[at]!.type !== 'delete') newBefore++;
		}
		const kept = lines.slice(from, to + 1);
		const oldLines = kept.filter((l) => l.type !== 'add').length;
		const newLines = kept.filter((l) => l.type !== 'delete').length;
		// git numbers an empty side by the line before it, as in "@@ -0,0 +1,3 @@", so the
		// first line of a side is one past its start when that side is empty.
		const first = (start: number, count: number) => start + (count ? 0 : 1);
		const oldStart =
			first(hunk.oldStart, hunk.oldLines) + oldBefore - (oldLines ? 0 : 1);
		const newStart =
			first(hunk.newStart, hunk.newLines) + newBefore - (newLines ? 0 : 1);
		return {
			header: `@@ -${range(oldStart, oldLines)} +${range(newStart, newLines)} @@`,
			oldStart,
			oldLines,
			newStart,
			newLines,
			section: '',
			lines: kept
		};
	});
}

const NO_NEWLINE: Row = [
	{text: '\\ No newline at end of file', dimColor: true}
];

function unifiedRows(hunk: Hunk, styled: Segment[][], view: DiffView): Row[] {
	const rows: Row[] = [];
	for (const [i, line] of hunk.lines.entries()) {
		const style = lineStyle(line.type, view.colors);
		// A run of changed lines starts after a context line or at the top of the hunk.
		const starts =
			line.type !== 'context' &&
			(hunk.lines[i - 1]?.type ?? 'context') === 'context';
		const row: Row = [
			{
				text: MARKER[line.type],
				...style,
				...(line.type !== 'context'
					? {color: line.type === 'add' ? 'green' : 'red'}
					: {})
			},
			...styled[i]!,
			{text: '', fill: true, ...style}
		];
		rows.push(starts ? changeStart(row) : row);
		if (line.noNewlineAtEnd) rows.push(NO_NEWLINE);
	}
	return rows;
}

/**
 * One side of a side-by-side row: line number, marker and text, exactly `width` cells. The old side
 * numbers lines as the old file does, the new side as the new file does.
 */
function half(
	line: DiffLine | undefined,
	segments: Segment[] | undefined,
	side: 'old' | 'new',
	width: number,
	gutter: number,
	view: DiffView
): Segment[] {
	if (!line) return [{text: ' '.repeat(width)}];
	const number = side === 'old' ? line.oldLine : line.newLine;
	const style = lineStyle(line.type, view.colors);
	const marker: Segment = {
		text: MARKER[line.type],
		...style,
		...(line.type !== 'context'
			? {color: line.type === 'add' ? 'green' : 'red'}
			: {})
	};
	return [
		{text: `${String(number ?? '').padStart(gutter)} `, dimColor: true},
		...fitSegments([marker, ...segments!], width - gutter - 1, style)
	];
}

function splitRows(hunk: Hunk, styled: Segment[][], view: DiffView): Row[] {
	const lines = hunk.lines;
	const gutter = String(
		Math.max(hunk.oldStart + hunk.oldLines, hunk.newStart + hunk.newLines)
	).length;
	const width = Math.floor((view.width - 1) / 2);
	const rows: Row[] = [];
	const note = (shown: boolean | undefined): Segment[] =>
		shown
			? fitSegments([{text: ' '.repeat(gutter + 1)}, ...NO_NEWLINE], width, {})
			: [{text: ' '.repeat(width)}];
	const row = (
		left: number | undefined,
		right: number | undefined,
		starts = false
	) => {
		const old = left === undefined ? undefined : lines[left];
		const now = right === undefined ? undefined : lines[right];
		const cells: Row = [
			...half(
				old,
				left === undefined ? undefined : styled[left],
				'old',
				width,
				gutter,
				view
			),
			{text: '│', dimColor: true},
			...half(
				now,
				right === undefined ? undefined : styled[right],
				'new',
				width,
				gutter,
				view
			)
		];
		rows.push(starts ? changeStart(cells) : cells);
		if (old?.noNewlineAtEnd || now?.noNewlineAtEnd) {
			rows.push([
				...note(old?.noNewlineAtEnd),
				{text: '│', dimColor: true},
				...note(now?.noNewlineAtEnd)
			]);
		}
	};
	let i = 0;
	while (i < lines.length) {
		if (lines[i]!.type === 'context') {
			row(i, i);
			i++;
			continue;
		}
		// A run of deleted lines and the added lines after it, side by side.
		const deletes: number[] = [];
		const adds: number[] = [];
		while (i < lines.length && lines[i]!.type === 'delete') deletes.push(i++);
		while (i < lines.length && lines[i]!.type === 'add') adds.push(i++);
		for (let k = 0; k < Math.max(deletes.length, adds.length); k++) {
			row(deletes[k], adds[k], k === 0);
		}
	}
	return rows;
}

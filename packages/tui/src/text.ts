// Column arithmetic for terminal text. Widths are measured in terminal cells with string-width, so
// wide characters (CJK, most emoji) count as two and combining marks as zero.
//
// layoutRow is the single place where repository text becomes screen text: it sanitizes every
// segment before measuring it, so nothing reaches Ink with escape sequences in it.

import {sanitizeForTerminal} from '@gitdiff/core';
import stringWidth from 'string-width';

export interface Style {
	color?: string;
	backgroundColor?: string;
	bold?: boolean;
	dimColor?: boolean;
	inverse?: boolean;
}

export interface Segment extends Style {
	text: string;
	/** Exact width in cells: the text is truncated or padded to fit. Default: as wide as it is. */
	width?: number;
	/** Spaces in this segment's style to the end of the row; its text is ignored. */
	fill?: true;
}

export type Row = Segment[];

/** A segment after layout: sanitized, cut to fit, with no width left to apply. */
export type LaidOutSegment = Style & {text: string};

const graphemes = new Intl.Segmenter(undefined, {granularity: 'grapheme'});

export function displayWidth(text: string): number {
	return stringWidth(text);
}

/** Cuts `text` to at most `width` cells, ending in "…" when anything was cut. */
export function truncate(text: string, width: number): string {
	if (width <= 0) return '';
	if (stringWidth(text) <= width) return text;
	let out = '';
	let used = 0;
	for (const {segment} of graphemes.segment(text)) {
		const w = stringWidth(segment);
		if (used + w > width - 1) break;
		out += segment;
		used += w;
	}
	// A wide character that did not fit leaves a gap; fill it so the column stays exact.
	return out + ' '.repeat(width - 1 - used) + '…';
}

/** The first `width` cells of `text`, cut between characters, padded if a wide one did not fit. */
function cut(text: string, width: number): string {
	let out = '';
	let used = 0;
	for (const {segment} of graphemes.segment(text)) {
		const w = stringWidth(segment);
		if (used + w > width) break;
		out += segment;
		used += w;
	}
	return out + ' '.repeat(width - used);
}

/**
 * Sanitizes `segments` and fits them into exactly `width` cells: cut with a "…" when too long,
 * padded with `fill` when too short. For a column made of several styled pieces, such as one
 * side of a side-by-side diff.
 */
export function fitSegments(
	segments: readonly Segment[],
	width: number,
	fill: Style = {}
): Segment[] {
	const clean = segments.map((s) => ({
		...s,
		text: sanitizeForTerminal(s.text)
	}));
	const total = clean.reduce((sum, s) => sum + stringWidth(s.text), 0);
	const out: Segment[] = [];
	if (total <= width) {
		out.push(...clean);
		if (total < width) out.push({...fill, text: ' '.repeat(width - total)});
		return out;
	}
	let used = 0;
	for (const segment of clean) {
		const room = width - 1 - used;
		if (room <= 0) break;
		const text = cut(segment.text, room);
		out.push({...segment, text});
		used += stringWidth(text);
	}
	out.push({...(clean.at(-1) ?? fill), text: '…'});
	return out;
}

/** Truncates or pads `text` to exactly `width` cells. */
export function fit(text: string, width: number): string {
	const cut = truncate(text, width);
	return cut + ' '.repeat(Math.max(0, width - stringWidth(cut)));
}

/** Replaces tabs with spaces up to the next multiple of `tabWidth`, counting cells. */
export function expandTabs(text: string, tabWidth = 4): string {
	if (!text.includes('\t')) return text;
	let out = '';
	let column = 0;
	for (const {segment} of graphemes.segment(text)) {
		if (segment === '\t') {
			const spaces = tabWidth - (column % tabWidth);
			out += ' '.repeat(spaces);
			column += spaces;
		} else {
			out += segment;
			column += stringWidth(segment);
		}
	}
	return out;
}

/**
 * Sanitizes every segment, then truncates and pads so the row is exactly `width` cells. The padding
 * takes the style of `fill`, so a highlighted row is highlighted edge to edge.
 */
export function layoutRow(
	row: Row,
	width: number,
	fill: Style = {}
): LaidOutSegment[] {
	const out: LaidOutSegment[] = [];
	let used = 0;
	for (const {text: raw, width: fixed, fill: stretch, ...style} of row) {
		const room = width - used;
		if (room <= 0) break;
		if (stretch) {
			append(out, {...style, text: ' '.repeat(room)});
			used = width;
			break;
		}
		const text = sanitizeForTerminal(raw);
		const fitted =
			fixed === undefined
				? truncate(text, room)
				: fit(text, Math.min(fixed, room));
		if (!fitted) continue;
		append(out, {...style, text: fitted});
		used += stringWidth(fitted);
	}
	if (used < width) append(out, {...fill, text: ' '.repeat(width - used)});
	return out;
}

const STYLE_KEYS = [
	'color',
	'backgroundColor',
	'bold',
	'dimColor',
	'inverse'
] as const;

const shows = (s: Style) => Boolean(s.backgroundColor || s.inverse);

/**
 * Adds a segment, joining it to the previous one when that looks the same: when their styles
 * match, or when it is only spaces and neither has a background (a space shows no foreground).
 * Ink draws each segment as its own element, so a graph or a ref list drawn in many small
 * segments would otherwise cost a redraw dearly.
 */
function append(out: LaidOutSegment[], segment: LaidOutSegment): void {
	const last = out.at(-1);
	const blank = !segment.text.trim();
	if (
		last &&
		((blank && !shows(segment) && !shows(last)) ||
			STYLE_KEYS.every((key) => last[key] === segment[key]))
	) {
		out[out.length - 1] = {...last, text: last.text + segment.text};
		return;
	}
	out.push(segment);
}

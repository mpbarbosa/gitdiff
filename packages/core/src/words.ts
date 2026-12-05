// Word-level changes inside a hunk: which deleted line became which added line, and which words of
// each changed. Pure functions over parsed hunks; no git involved.

import type {Hunk} from './types.js';

/** A piece of a line, marked when it is part of what changed. */
export interface WordSpan {
	text: string;
	changed: boolean;
}

export interface WordDiff {
	old: WordSpan[];
	new: WordSpan[];
}

/**
 * The deleted and added lines that are edits of each other, as `[deleted, added]` indexes into
 * `hunk.lines`. A run of deleted lines followed straight away by a run of added lines is paired in
 * order, as far as the shorter run goes; the rest of the longer run is wholly new or wholly gone.
 */
export function pairChangedLines(hunk: Hunk): [number, number][] {
	const pairs: [number, number][] = [];
	const lines = hunk.lines;
	let i = 0;
	while (i < lines.length) {
		if (lines[i]!.type !== 'delete') {
			i++;
			continue;
		}
		const deletes = i;
		while (i < lines.length && lines[i]!.type === 'delete') i++;
		const adds = i;
		while (i < lines.length && lines[i]!.type === 'add') i++;
		const count = Math.min(adds - deletes, i - adds);
		for (let k = 0; k < count; k++) pairs.push([deletes + k, adds + k]);
	}
	return pairs;
}

// Words (letters, digits, underscores, in any script), runs of whitespace, or any other single
// character. Combining marks stay with their letter.
const TOKEN = /[\p{L}\p{N}_\p{M}]+|\s+|[^]/gu;

export function tokenize(line: string): string[] {
	return line.match(TOKEN) ?? [];
}

/** Lines with more tokens than this are not compared word by word: the table would be too big. */
const MAX_TOKENS = 1000;

/**
 * Above this share of changed characters, the two lines are treated as rewritten rather than
 * edited, and no words are marked.
 */
const MAX_CHANGED = 0.6;

/**
 * Which words changed between an old and a new version of a line. Joining the spans of each side
 * gives back that side's line exactly. Returns null when the lines are too long to compare or too
 * different for word marks to help.
 */
export function diffWords(before: string, after: string): WordDiff | null {
	const a = tokenize(before);
	const b = tokenize(after);
	if (a.length > MAX_TOKENS || b.length > MAX_TOKENS) return null;

	// Longest common subsequence of tokens, filled from the end so it can be read forwards.
	const width = b.length + 1;
	const table = new Uint16Array((a.length + 1) * width);
	for (let i = a.length - 1; i >= 0; i--) {
		for (let j = b.length - 1; j >= 0; j--) {
			table[i * width + j] =
				a[i] === b[j]
					? table[(i + 1) * width + j + 1]! + 1
					: Math.max(table[(i + 1) * width + j]!, table[i * width + j + 1]!);
		}
	}
	const keptA = new Array<boolean>(a.length).fill(false);
	const keptB = new Array<boolean>(b.length).fill(false);
	for (let i = 0, j = 0; i < a.length && j < b.length;) {
		if (a[i] === b[j]) {
			keptA[i++] = true;
			keptB[j++] = true;
		} else if (table[(i + 1) * width + j]! >= table[i * width + j + 1]!) i++;
		else j++;
	}

	const changedChars = (tokens: string[], kept: boolean[]) =>
		tokens.reduce((sum, t, i) => sum + (kept[i] ? 0 : t.length), 0);
	const total = before.length + after.length;
	if (total === 0) return null;
	const changed = changedChars(a, keptA) + changedChars(b, keptB);
	if (changed === 0 || changed / total > MAX_CHANGED) return null;

	return {old: spans(a, keptA), new: spans(b, keptB)};
}

/**
 * Joins tokens into spans. Whitespace kept between two changed tokens counts as changed, so
 * "foo bar" → "baz qux" marks one stretch rather than two words and the gap.
 */
function spans(tokens: string[], kept: boolean[]): WordSpan[] {
	const changed = tokens.map((_, i) => !kept[i]);
	for (let i = 1; i < tokens.length - 1; i++) {
		if (
			!changed[i] &&
			/^\s+$/.test(tokens[i]!) &&
			changed[i - 1] &&
			changed[i + 1]
		)
			changed[i] = true;
	}
	const out: WordSpan[] = [];
	for (const [i, text] of tokens.entries()) {
		const last = out.at(-1);
		if (last && last.changed === changed[i]) last.text += text;
		else out.push({text, changed: changed[i]!});
	}
	return out;
}

// One-line text editing for prompts and form fields: type to append, Backspace to delete,
// Ctrl+U to clear. There is no cursor; editing always happens at the end.

import type {Key} from 'ink';

const graphemes = new Intl.Segmenter(undefined, {granularity: 'grapheme'});

export interface Edit {
	value: string;
	/** Enter was pressed: on its own, or at the end of text that arrived in the same chunk. */
	submit: boolean;
}

/**
 * The edited value, or null when the key is not an editing key.
 *
 * Ink splits Backspace and Ctrl+C out of a chunk of input but keeps `\r` inside text, so text
 * typed quickly (or over a slow link) and the Enter after it can arrive as one string. A chunk
 * that ends in `\r` is that text followed by Enter.
 */
export function editLine(value: string, input: string, key: Key): Edit | null {
	if (key.return) return {value, submit: true};
	if (key.backspace || key.delete) {
		const parts = [...graphemes.segment(value)];
		return {
			value: parts
				.slice(0, -1)
				.map((p) => p.segment)
				.join(''),
			submit: false
		};
	}
	if (key.ctrl && input === 'u') return {value: '', submit: false};
	if (key.ctrl || key.meta || key.escape || key.tab) return null;
	if (key.upArrow || key.downArrow || key.leftArrow || key.rightArrow)
		return null;
	if (key.pageUp || key.pageDown || key.home || key.end) return null;
	// Pasted text may carry newlines or other controls; a one-line field keeps only the text.
	// eslint-disable-next-line no-control-regex -- removing control characters is the point
	const text = input.replace(/[\x00-\x1f\x7f]/g, '');
	const submit = input.length > 1 && input.endsWith('\r');
	return text || submit ? {value: value + text, submit} : null;
}

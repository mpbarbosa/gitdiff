// git C-quotes a path in diff headers when it contains a double quote, a backslash or a control
// character: "a/tab\t\"q\".txt". Octal escapes are raw bytes, so a quoted path may also carry
// bytes that are not UTF-8.

import {decode} from './git.js';

const ESCAPES: Record<string, number> = {
	a: 0x07,
	b: 0x08,
	t: 0x09,
	n: 0x0a,
	v: 0x0b,
	f: 0x0c,
	r: 0x0d,
	'"': 0x22,
	'\\': 0x5c
};

/**
 * Reads one C-quoted string starting at `start` (which must be a `"`). Returns the decoded value
 * and the index just past the closing quote, or null if the quoting is malformed.
 */
export function readQuoted(
	text: string,
	start = 0
): {value: string; end: number} | null {
	if (text[start] !== '"') return null;
	const bytes: number[] = [];
	const encoder = new TextEncoder();
	for (let i = start + 1; i < text.length; i++) {
		const char = text[i]!;
		if (char === '"')
			return {value: decode(Uint8Array.from(bytes)), end: i + 1};
		if (char !== '\\') {
			const codePoint = text.codePointAt(i)!;
			const literal = String.fromCodePoint(codePoint);
			bytes.push(...encoder.encode(literal));
			i += literal.length - 1;
			continue;
		}
		const next = text[++i];
		if (next === undefined) return null;
		if (next in ESCAPES) bytes.push(ESCAPES[next]!);
		else if (/[0-7]/.test(next) && /^[0-7]{3}$/.test(text.slice(i, i + 3))) {
			bytes.push(parseInt(text.slice(i, i + 3), 8));
			i += 2;
		} else return null;
	}
	return null;
}

/** Unquotes a path if git quoted it; returns it unchanged otherwise. */
export function unquotePath(text: string): string {
	if (!text.startsWith('"')) return text;
	const quoted = readQuoted(text);
	return quoted && quoted.end === text.length ? quoted.value : text;
}

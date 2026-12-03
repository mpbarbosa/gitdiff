// Commit messages, names, ref names, paths and file contents are written by other people. Drawing
// them raw would let a crafted commit move the cursor, clear or recolour the screen, set the window
// title or write to the clipboard (OSC 52). Everything shown on screen goes through this first.

export interface SanitizeOptions {
	/** Keep `\n` as is, for multi-line text such as a commit body. Default false. */
	newlines?: boolean;
	/** Keep `\t` as is, for diff lines the UI expands itself. Default false. */
	tabs?: boolean;
}

/**
 * Bidirectional formatting characters reorder the text around them without being visible
 * ("Trojan Source"), and line and paragraph separators break the layout.
 */
const INVISIBLE_FORMATTING =
	/[\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/;

/**
 * Returns `text` with every control character made visible: C0 controls and DEL become the Unicode
 * Control Pictures (ESC shows as U+241B, a visible "ESC" symbol), C1 controls and invisible formatting characters become
 * `<U+XXXX>`. Printable text, including wide characters and emoji, is unchanged.
 */
export function sanitizeForTerminal(
	text: string,
	options: SanitizeOptions = {}
): string {
	let out = '';
	for (const char of text) {
		const code = char.codePointAt(0)!;
		if (code === 0x0a && options.newlines) out += char;
		else if (code === 0x09 && options.tabs) out += char;
		else if (code < 0x20) out += String.fromCodePoint(0x2400 + code);
		else if (code === 0x7f) out += '\u2421';
		else if (
			(code >= 0x80 && code <= 0x9f) ||
			INVISIBLE_FORMATTING.test(char)
		) {
			out += `<U+${code.toString(16).toUpperCase().padStart(4, '0')}>`;
		} else out += char;
	}
	return out;
}

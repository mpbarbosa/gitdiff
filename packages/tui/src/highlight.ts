// Syntax highlighting for diff lines, with highlight.js. Text stays raw here: highlight.js only
// decides where tokens start and end, and what kind each is.

import hljs from 'highlight.js/lib/common';

export interface Token {
	text: string;
	/** highlight.js's class for the token without the `hljs-` prefix ("keyword", "string"), if any. */
	kind: string | null;
}

/** File names highlight.js does not know by extension. */
const BY_NAME: Record<string, string> = {
	Dockerfile: 'bash',
	Makefile: 'makefile',
	GNUmakefile: 'makefile'
};

/** The highlight.js language for a path, by file name or extension; null when there is none. */
export function languageFor(path: string | null): string | null {
	if (!path) return null;
	const name = path.slice(path.lastIndexOf('/') + 1);
	if (BY_NAME[name]) return BY_NAME[name];
	const dot = name.lastIndexOf('.');
	if (dot <= 0) return null;
	const language = hljs.getLanguage(name.slice(dot + 1).toLowerCase());
	// "Plain text" has nothing to colour.
	return language && language.name !== 'Plain text'
		? name.slice(dot + 1).toLowerCase()
		: null;
}

const ENTITIES: Record<string, string> = {
	'&lt;': '<',
	'&gt;': '>',
	'&amp;': '&',
	'&quot;': '"',
	'&#x27;': "'"
};

const unescape = (html: string) =>
	html.replace(/&(?:lt|gt|amp|quot|#x27);/g, (entity) => ENTITIES[entity]!);

/**
 * Highlights `lines` as one piece of text, so a comment or string that spans lines is coloured on
 * every line, and returns each line's tokens. Joining a line's tokens gives back the line.
 */
export function highlightLines(
	lines: readonly string[],
	language: string
): Token[][] {
	let html: string;
	try {
		html = hljs.highlight(lines.join('\n'), {
			language,
			ignoreIllegals: true
		}).value;
	} catch {
		return lines.map((text) => [{text, kind: null}]);
	}
	const out: Token[][] = [[]];
	const stack: string[] = [];
	// highlight.js emits only <span class="hljs-…">, </span> and escaped text.
	for (const [, open, close, text] of html.matchAll(
		/<span class="([^"]*)">|(<\/span>)|([^<]+)/g
	)) {
		if (open !== undefined) {
			stack.push(open.split(' ')[0]!.replace(/^hljs-/, ''));
		} else if (close) {
			stack.pop();
		} else if (text) {
			const kind = stack.at(-1) ?? null;
			const parts = unescape(text).split('\n');
			for (const [i, part] of parts.entries()) {
				if (i > 0) out.push([]);
				if (part) out.at(-1)!.push({text: part, kind});
			}
		}
	}
	while (out.length < lines.length) out.push([]);
	return out;
}

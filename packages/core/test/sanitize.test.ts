import {describe, expect, it} from 'vitest';
import {sanitizeForTerminal} from '../src/sanitize.js';

describe('sanitizeForTerminal', () => {
	it('leaves printable text, wide characters and emoji alone', () => {
		const text = 'José 山田 🚀 👩‍💻 café';
		expect(sanitizeForTerminal(text)).toBe(text);
	});

	it('makes escape sequences visible so the terminal cannot act on them', () => {
		const out = sanitizeForTerminal('a\x1b]0;title\x07b\x1b[2Jc');
		expect(out).toBe('a\u241b]0;title\u2407b\u241b[2Jc');
		// eslint-disable-next-line no-control-regex -- the test looks for control characters
		expect(out).not.toMatch(/[\x00-\x1f\x7f]/);
	});

	it('replaces C1 controls, including the 8-bit CSI', () => {
		expect(sanitizeForTerminal('x\u009b31my')).toBe('x<U+009B>31my');
	});

	it('shows bidi overrides and line separators instead of applying them', () => {
		expect(sanitizeForTerminal('a\u202eb\u2066c\u2028d')).toBe(
			'a<U+202E>b<U+2066>c<U+2028>d'
		);
	});

	it('replaces newlines, tabs and DEL by default, and keeps newlines and tabs on request', () => {
		expect(sanitizeForTerminal('a\nb\tc\x7f')).toBe('a\u240ab\u2409c\u2421');
		expect(sanitizeForTerminal('a\nb\tc', {newlines: true, tabs: true})).toBe(
			'a\nb\tc'
		);
		expect(sanitizeForTerminal('a\r\n', {newlines: true})).toBe('a\u240d\n');
	});
});

import {describe, expect, it} from 'vitest';
import {readQuoted, unquotePath} from '../src/quote.js';

describe('unquotePath', () => {
	it('returns unquoted paths unchanged', () => {
		expect(unquotePath('src/file name.ts')).toBe('src/file name.ts');
		expect(unquotePath('文档/说明.md')).toBe('文档/说明.md');
	});

	it('decodes C escapes', () => {
		expect(unquotePath('"a/tab\\t\\"q\\".txt"')).toBe('a/tab\t"q".txt');
		expect(unquotePath('"back\\\\slash"')).toBe('back\\slash');
	});

	it('decodes octal escapes as UTF-8 bytes', () => {
		expect(unquotePath('"emoji-\\360\\237\\216\\211.txt"')).toBe(
			'emoji-🎉.txt'
		);
	});

	it('leaves malformed quoting alone', () => {
		expect(unquotePath('"unterminated')).toBe('"unterminated');
		expect(unquotePath('"bad\\qescape"')).toBe('"bad\\qescape"');
	});

	it('reports where a quoted string ends', () => {
		expect(readQuoted('"a/x" "b/x"')).toEqual({value: 'a/x', end: 5});
	});
});

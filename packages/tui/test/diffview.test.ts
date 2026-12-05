import type {DiffLine, FileDiff, Hunk} from '@gitdiff/core';
import {describe, expect, it} from 'vitest';
import {
	binarySummary,
	diffRows,
	formatSize,
	isChangeStart,
	LARGE_FILE_LINES,
	type DiffView
} from '../src/diffview.js';
import {highlightLines, languageFor} from '../src/highlight.js';
import {layoutRow, type Row} from '../src/text.js';

/** A hunk from lines written as in a patch: a marker, then the text. */
function hunk(patch: string[], oldStart = 1, newStart = 1): Hunk {
	let oldLine = oldStart;
	let newLine = newStart;
	const lines = patch.map((text): DiffLine => {
		const type = ({'+': 'add', '-': 'delete', ' ': 'context'} as const)[
			text[0] as '+' | '-' | ' '
		];
		return {
			type,
			content: text.slice(1),
			oldLine: type === 'add' ? null : oldLine++,
			newLine: type === 'delete' ? null : newLine++
		};
	});
	const oldLines = lines.filter((l) => l.type !== 'add').length;
	const newLines = lines.filter((l) => l.type !== 'delete').length;
	return {
		header: `@@ -${oldStart},${oldLines} +${newStart},${newLines} @@`,
		oldStart,
		oldLines,
		newStart,
		newLines,
		section: '',
		lines
	};
}

function file(hunks: Hunk[], extra: Partial<FileDiff> = {}): FileDiff {
	return {
		status: 'modified',
		oldPath: 'src/app.ts',
		newPath: 'src/app.ts',
		binary: false,
		hunks,
		...extra
	};
}

const unified: DiffView = {
	width: 80,
	split: false,
	colors: 'full',
	expanded: false
};
const text = (rows: Row[], width: number) =>
	rows.map((row) =>
		layoutRow(row, width)
			.map((s) => s.text)
			.join('')
			.trimEnd()
	);

const greeting = hunk([
	' function greet() {',
	"-\tconsole.log('Hello');",
	"+\tconsole.log('Hi');",
	' }'
]);

describe('diffRows, unified', () => {
	it('shows each line with its marker, tabs expanded', () => {
		expect(text(diffRows([file([greeting])], unified), 80)).toEqual([
			'',
			'━━ src/app.ts',
			'@@ -1,3 +1,3 @@',
			' function greet() {',
			"-    console.log('Hello');",
			"+    console.log('Hi');",
			' }'
		]);
	});

	it('fills changed lines to the edge with their background', () => {
		const rows = diffRows([file([greeting])], unified);
		const added = layoutRow(rows[5]!, 80);
		expect(added.map((s) => s.text).join('')).toHaveLength(80);
		expect(added.at(-1)!.backgroundColor).toBe('#12351d');
	});

	it('marks the changed word with a stronger background', () => {
		const rows = diffRows([file([greeting])], unified);
		const strong = (row: Row, color: string) =>
			row
				.filter((s) => s.backgroundColor === color)
				.map((s) => s.text)
				.join('');
		expect(strong(rows[4]!, '#7d2a2a')).toBe('Hello');
		expect(strong(rows[5]!, '#22693a')).toBe('Hi');
	});

	it('colours syntax: the string differs from the keyword', () => {
		const rows = diffRows([file([greeting])], unified);
		const colorOf = (word: string) =>
			rows[3]!.find((s) => s.text.includes(word))?.color;
		expect(colorOf('function')).toBeDefined();
		expect(colorOf('function')).not.toBe(colorOf('greet'));
	});

	it('marks changed words with inverse when the terminal has few colours', () => {
		const rows = diffRows([file([greeting])], {...unified, colors: 'basic'});
		const inverse = rows[5]!.filter((s) => s.inverse).map((s) => s.text);
		expect(inverse).toEqual(['Hi']);
		expect(rows[5]!.every((s) => !s.backgroundColor?.startsWith('#'))).toBe(
			true
		);
	});
});

describe('diffRows, side by side', () => {
	const view: DiffView = {...unified, width: 161, split: true};

	it('puts the old file on the left and the new file on the right', () => {
		const shifted = hunk([' a', '-b', '+B', '+extra', ' c'], 10, 20);
		const lines = text(diffRows([file([shifted])], view), 161).slice(3);
		const halves = lines.map((line) => line.split('│').map((h) => h.trim()));
		expect(halves).toEqual([
			['10  a', '20  a'],
			['11 -b', '21 +B'],
			['', '22 +extra'],
			['12  c', '23  c']
		]);
	});

	it('keeps every row exactly the terminal width', () => {
		const long = hunk([`-${'x'.repeat(300)}`, `+${'y'.repeat(300)}`]);
		for (const row of diffRows([file([long])], view).slice(3)) {
			expect(
				layoutRow(row, 161)
					.map((s) => s.text)
					.join('')
			).toHaveLength(161);
		}
	});

	it('says which side has no newline at the end', () => {
		const h = hunk(['-old', '+new']);
		h.lines[1]!.noNewlineAtEnd = true;
		const lines = text(diffRows([file([h])], view), 161).slice(3);
		const [left, right] = lines[1]!.split('│');
		expect(left!.trim()).toBe('');
		expect(right).toContain('No newline at end of file');
	});
});

describe('large diffs', () => {
	const big = hunk(
		Array.from({length: LARGE_FILE_LINES + 1}, (_, i) => `+line ${i}`)
	);

	it('are collapsed until expanded', () => {
		const collapsed = text(diffRows([file([big])], unified), 80);
		expect(collapsed).toContain(
			'Large diff collapsed: 401 changed lines. Press e to expand.'
		);
		expect(collapsed.join('\n')).not.toContain('line 0');
		const expanded = text(
			diffRows([file([big])], {...unified, expanded: true}),
			80
		);
		expect(expanded).toContain('+line 400');
	});

	it('count only changed lines, so a whole file with few changes stays open', () => {
		const whole = hunk([
			...Array.from({length: LARGE_FILE_LINES * 2}, (_, i) => ` same ${i}`),
			'-old end',
			'+new end'
		]);
		const rows = text(diffRows([file([whole])], unified), 80).join('\n');
		expect(rows).not.toContain('Large diff collapsed');
		expect(rows).toContain('+new end');
	});

	it('leave the other files alone', () => {
		const rows = text(
			diffRows([file([big]), file([greeting], {newPath: 'b.ts'})], unified),
			80
		);
		expect(rows).toContain("+    console.log('Hi');");
	});
});

describe('change starts, for jumping between changes', () => {
	/** The text of every row marked as the start of a change. */
	const starts = (files: FileDiff[], view: DiffView) =>
		text(
			diffRows(files, view).filter((row) => isChangeStart(row)),
			view.width
		);
	const twoChanges = hunk([' a', '-b', '+B', '+extra', ' c', ' d', '+e', ' f']);

	it('marks the first row of each run of changed lines, unified', () => {
		expect(starts([file([twoChanges])], unified)).toEqual(['-b', '+e']);
	});

	it('marks the same runs side by side', () => {
		const view: DiffView = {...unified, width: 161, split: true};
		const marked = starts([file([twoChanges])], view).map((line) =>
			line.split('│').map((h) => h.trim())
		);
		expect(marked).toEqual([
			['2 -b', '2 +B'],
			['', '6 +e']
		]);
	});

	it('marks a run at the top of a hunk, and each hunk', () => {
		const top = hunk(['-gone', ' kept'], 1, 1);
		const later = hunk([' x', '+y'], 40, 39);
		expect(starts([file([top, later])], unified)).toEqual(['-gone', '+y']);
	});

	it('marks the header of a file with no lines to show', () => {
		const binary = file([], {
			binary: true,
			newPath: 'logo.png',
			oldPath: 'logo.png'
		});
		const big = hunk(
			Array.from({length: LARGE_FILE_LINES + 1}, (_, i) => `+line ${i}`)
		);
		expect(
			starts(
				[binary, file([big], {newPath: 'big.txt', oldPath: 'big.txt'})],
				unified
			)
		).toEqual(['━━ logo.png', '━━ big.txt']);
		// Expanded, the big file's lines are the change, not its header.
		expect(starts([file([big])], {...unified, expanded: true})).toEqual([
			'+line 0'
		]);
	});

	it('leaves the headers of files with changed lines unmarked', () => {
		expect(starts([file([greeting])], unified)).toEqual([
			"-    console.log('Hello');"
		]);
	});
});

describe('file headers', () => {
	it('show renames and copies with their similarity', () => {
		const rows = text(
			diffRows(
				[
					file([], {
						status: 'renamed',
						oldPath: 'config.json',
						newPath: 'settings.json',
						similarity: 90
					}),
					file([], {
						status: 'copied',
						oldPath: 'a.ts',
						newPath: 'b.ts',
						similarity: 100
					})
				],
				unified
			),
			80
		);
		expect(rows).toContain('━━ config.json → settings.json  (90% similar)');
		expect(rows).toContain('━━ a.ts → b.ts  (copy, 100% similar)');
	});

	it('summarise binary files by size', () => {
		const rows = text(
			diffRows(
				[
					file([], {
						binary: true,
						newPath: 'blob.bin',
						oldSize: 1000,
						newSize: 1500
					})
				],
				unified
			),
			80
		);
		expect(rows).toContain('Binary file: 1000 B → 1.5 KiB (+500 B)');
	});
});

describe('binarySummary', () => {
	const bin = (oldSize: number | null, newSize: number | null) =>
		binarySummary(file([], {binary: true, oldSize, newSize}));

	it('describes additions, deletions and changes', () => {
		expect(bin(null, 2048)).toBe('Binary file added: 2.0 KiB');
		expect(bin(10, null)).toBe('Binary file deleted: 10 B');
		expect(bin(3000, 1000)).toBe('Binary file: 2.9 KiB → 1000 B (−2.0 KiB)');
		expect(bin(5, 5)).toBe('Binary file: 5 B → 5 B (same size)');
		expect(bin(null, null)).toBe('Binary file');
	});

	it('formats sizes in binary units', () => {
		expect(formatSize(1023)).toBe('1023 B');
		expect(formatSize(1024 * 1024 * 3)).toBe('3.0 MiB');
	});
});

describe('highlight', () => {
	it('finds the language by extension or name', () => {
		expect(languageFor('src/app.ts')).toBe('ts');
		expect(languageFor('tools/build.py')).toBe('py');
		expect(languageFor('Makefile')).toBe('makefile');
		expect(languageFor('notes.txt')).toBeNull();
		expect(languageFor('README')).toBeNull();
		expect(languageFor('.gitignore')).toBeNull();
		expect(languageFor(null)).toBeNull();
	});

	it('gives back each line exactly, entities and all', () => {
		const lines = ['const a = "<b>" && x < 1;', '', "let s = 'it\\'s';"];
		const tokens = highlightLines(lines, 'ts');
		expect(tokens.map((line) => line.map((t) => t.text).join(''))).toEqual(
			lines
		);
	});

	it('colours a comment on every line it spans', () => {
		const tokens = highlightLines(['/* one', 'two */ x'], 'ts');
		expect(tokens[1]![0]).toEqual({text: 'two */', kind: 'comment'});
	});
});

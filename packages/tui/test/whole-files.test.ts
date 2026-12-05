// Whole files past MAX_FILE_LINES are cut down to their changes locally. The cut must give what
// git itself gives with its default context, so the view looks the same either way.

import {openRepository, type DiffLine, type Hunk} from '@gitdiff/core';
import {execFileSync} from 'node:child_process';
import {describe, expect, inject, it} from 'vitest';
import {
	FIXTURE_NAMES,
	type FixtureName
} from '../../../scripts/fixtures/build.js';
import {diffRows, MAX_FILE_LINES, trimContext} from '../src/diffview.js';
import {layoutRow} from '../src/text.js';

const fixtures = inject('fixtures');

const commitsOf = (name: FixtureName) =>
	execFileSync('git', ['log', '--all', '--format=%H'], {cwd: fixtures[name]})
		.toString('utf8')
		.split('\n')
		.filter(Boolean);

/** A hunk without the section name git prints after the second @@, which the cut leaves out. */
const shape = (hunk: Hunk) => ({
	...hunk,
	header: hunk.header.replace(/^(@@ [^@]* @@).*$/, '$1'),
	section: ''
});

describe('trimContext', () => {
	it.each(FIXTURE_NAMES.filter((n) => n !== 'empty'))(
		'cuts whole files to what git shows by default: %s',
		async (name) => {
			const repo = await openRepository(fixtures[name]);
			for (const hash of commitsOf(name)) {
				const [whole, changes] = await Promise.all([
					repo.getDiff(hash, {wholeFiles: true}),
					repo.getDiff(hash)
				]);
				expect(whole.length, hash).toBe(changes.length);
				for (const [i, file] of whole.entries()) {
					expect(
						file.hunks.flatMap((h) => trimContext(h)),
						`${hash} ${file.newPath}`
					).toEqual(changes[i]!.hunks.map(shape));
				}
			}
		}
	);
});

describe('whole files past MAX_FILE_LINES', () => {
	const line = (
		type: DiffLine['type'],
		oldLine: number | null,
		newLine: number | null
	): DiffLine => ({
		type,
		content: `line ${oldLine ?? newLine}`,
		oldLine,
		newLine
	});
	// One changed line in the middle of a file a line longer than the limit.
	const size = MAX_FILE_LINES + 1;
	const middle = Math.floor(size / 2);
	const lines = Array.from({length: size}, (_, i) =>
		line('context', i + 1, i + 1)
	);
	lines.splice(middle, 1, line('delete', middle + 1, null), {
		...line('add', null, middle + 1),
		content: 'changed'
	});
	const hunk: Hunk = {
		header: `@@ -1,${size} +1,${size} @@`,
		oldStart: 1,
		oldLines: size,
		newStart: 1,
		newLines: size,
		section: '',
		lines
	};
	const rows = diffRows(
		[
			{
				status: 'modified',
				oldPath: 'big.txt',
				newPath: 'big.txt',
				binary: false,
				hunks: [hunk]
			}
		],
		{width: 80, split: false, colors: 'basic', expanded: false}
	);
	const text = rows.map((row) =>
		layoutRow(row, 80)
			.map((s) => s.text)
			.join('')
			.trimEnd()
	);

	it('show only the lines near the changes, and say so', () => {
		expect(text).toContain(
			`Too long to show whole: ${(size + 1).toLocaleString('en')} lines. Showing the changes.`
		);
		expect(text).toContain('+changed');
		expect(rows.length).toBeLessThan(20);
	});
});

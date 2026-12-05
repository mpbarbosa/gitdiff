import {describe, expect, it} from 'vitest';
import {parseUnifiedDiff} from '../src/diff.js';

const patch = (...lines: string[]) => lines.join('\n') + '\n';

describe('parseUnifiedDiff', () => {
	it('numbers lines and reads the section name', () => {
		const [file] = parseUnifiedDiff(
			patch(
				'diff --git a/f.ts b/f.ts',
				'index 1111111..2222222 100644',
				'--- a/f.ts',
				'+++ b/f.ts',
				'@@ -10,3 +10,3 @@ function main() {',
				' keep',
				'-old',
				'+new',
				' keep'
			)
		);
		expect(file).toMatchObject({
			status: 'modified',
			oldPath: 'f.ts',
			newPath: 'f.ts',
			oldMode: '100644'
		});
		expect(file!.hunks[0]!.section).toBe('function main() {');
		expect(file!.hunks[0]!.lines).toEqual([
			{type: 'context', content: 'keep', oldLine: 10, newLine: 10},
			{type: 'delete', content: 'old', oldLine: 11, newLine: null},
			{type: 'add', content: 'new', oldLine: null, newLine: 11},
			{type: 'context', content: 'keep', oldLine: 12, newLine: 12}
		]);
	});

	it('does not mistake deleted lines that look like headers for a new file', () => {
		const files = parseUnifiedDiff(
			patch(
				'diff --git a/notes.md b/notes.md',
				'--- a/notes.md',
				'+++ b/notes.md',
				'@@ -1,2 +1,1 @@',
				'--- a/fake',
				'-+++ b/fake',
				'+@@ -1 +1 @@'
			)
		);
		expect(files).toHaveLength(1);
		expect(files[0]!.hunks[0]!.lines.map((l) => [l.type, l.content])).toEqual([
			['delete', '-- a/fake'],
			['delete', '+++ b/fake'],
			['add', '@@ -1 +1 @@']
		]);
	});

	it('marks a missing newline at the end of file on the line before the marker', () => {
		const [file] = parseUnifiedDiff(
			patch(
				'diff --git a/f b/f',
				'--- a/f',
				'+++ b/f',
				'@@ -1 +1 @@',
				'-a',
				'\\ No newline at end of file',
				'+b',
				'\\ No newline at end of file'
			)
		);
		const lines = file!.hunks[0]!.lines;
		expect(lines.map((l) => l.noNewlineAtEnd)).toEqual([true, true]);
	});

	it('reads quoted paths, and paths with spaces that git marks with a trailing tab', () => {
		const files = parseUnifiedDiff(
			patch(
				'diff --git "a/tab\\t.txt" "b/tab\\t.txt"',
				'new file mode 100644',
				'--- /dev/null',
				'+++ "b/tab\\t.txt"',
				'@@ -0,0 +1 @@',
				'+x',
				'diff --git a/with space b/with space',
				'--- a/with space\t',
				'+++ b/with space\t',
				'@@ -1 +1 @@',
				'-a',
				'+b'
			)
		);
		expect(files.map((f) => [f.status, f.oldPath, f.newPath])).toEqual([
			['added', null, 'tab\t.txt'],
			['modified', 'with space', 'with space']
		]);
	});

	it('handles binary, mode-only and renamed files that have no hunks', () => {
		const files = parseUnifiedDiff(
			patch(
				'diff --git a/logo.png b/logo.png',
				'deleted file mode 100644',
				'index e720f81..0000000',
				'Binary files a/logo.png and /dev/null differ',
				'diff --git a/run.sh b/run.sh',
				'old mode 100644',
				'new mode 100755',
				'diff --git a/a b/x b/c',
				'similarity index 100%',
				'rename from a b/x',
				'rename to c'
			)
		);
		expect(files).toEqual([
			{
				status: 'deleted',
				oldPath: 'logo.png',
				newPath: null,
				oldMode: '100644',
				oldBlob: 'e720f81',
				newBlob: '0000000',
				binary: true,
				hunks: []
			},
			{
				status: 'modified',
				oldPath: 'run.sh',
				newPath: 'run.sh',
				oldMode: '100644',
				newMode: '100755',
				binary: false,
				hunks: []
			},
			{
				status: 'renamed',
				oldPath: 'a b/x',
				newPath: 'c',
				similarity: 100,
				binary: false,
				hunks: []
			}
		]);
	});
});

// Every commit of every fixture, diffed by gitdiff and by git itself, must agree: the same files,
// statuses and paths, the same hunks line for line, and binary files with the same sizes. git's
// patch is cut into files and hunks by a plain line filter, not by the parser under test.

import {execFileSync} from 'node:child_process';
import {describe, expect, inject, it} from 'vitest';
import {
	diffWords,
	NoMergeBaseError,
	openRepository,
	pairChangedLines,
	UnknownRevisionError,
	type FileDiff
} from '../src/index.js';
import {decode} from '../src/git.js';
import {
	FIXTURE_NAMES,
	type FixtureName
} from '../../../scripts/fixtures/build.js';

const fixtures = inject('fixtures');

/** git with no user or system config, so its output is the default one. */
function git(name: FixtureName, args: string[]): string {
	return execFileSync('git', args, {
		cwd: fixtures[name],
		env: {
			...process.env,
			GIT_CONFIG_NOSYSTEM: '1',
			GIT_CONFIG_GLOBAL: '/dev/null',
			LC_ALL: 'C'
		},
		maxBuffer: 1 << 28
	}).toString('utf8');
}

const DIFF = ['--no-color', '--no-ext-diff', '--no-textconv', '-M', '-C'];

/** Each file's hunk lines, from git's own patch: everything from the first `@@` to the next file. */
function gitHunks(patch: string): string[][] {
	const files: string[][] = [];
	let inHunks = false;
	for (const line of patch.split('\n')) {
		if (line.startsWith('diff --git ')) {
			files.push([]);
			inHunks = false;
		} else if (line.startsWith('@@ ')) inHunks = true;
		if (inHunks && files.length) files.at(-1)!.push(line);
	}
	// A patch ends with a newline, which leaves an empty last line in the last hunk.
	if (files.at(-1)?.at(-1) === '') files.at(-1)!.pop();
	return files;
}

/** The same lines from parsed files. */
function ourHunks(files: FileDiff[]): string[][] {
	return files.map((file) =>
		file.hunks.flatMap((hunk) => [
			hunk.header,
			...hunk.lines.flatMap((line) => [
				`${{add: '+', delete: '-', context: ' '}[line.type]}${line.content}`,
				...(line.noNewlineAtEnd ? ['\\ No newline at end of file'] : [])
			])
		])
	);
}

const LETTER = {
	added: 'A',
	modified: 'M',
	deleted: 'D',
	renamed: 'R',
	copied: 'C',
	typechange: 'T',
	unmerged: 'U',
	unknown: 'X'
} as const;

/** "R100 old new" style lines from `--name-status`. */
function gitStatuses(output: string): string[] {
	const tokens = output.split('\0').filter(Boolean);
	const out: string[] = [];
	for (let i = 0; i < tokens.length;) {
		const status = tokens[i]!;
		const two = /^[RC]/.test(status);
		out.push(
			[status[0], tokens[i + 1], two ? tokens[i + 2] : tokens[i + 1]].join(' ')
		);
		i += two ? 3 : 2;
	}
	return out;
}

function ourStatuses(files: FileDiff[]): string[] {
	return files.map((f) =>
		[LETTER[f.status], f.oldPath ?? f.newPath, f.newPath ?? f.oldPath].join(' ')
	);
}

/** "path added deleted" per file from `--numstat -z`, where a rename's paths follow the counts. */
function gitNumstat(output: string): string[] {
	const tokens = output.split('\0');
	const out: string[] = [];
	for (let i = 0; i < tokens.length && tokens[i];) {
		const [add, del, path] = tokens[i]!.split('\t');
		const shown = path ? path : tokens[i + 2]!;
		i += path ? 1 : 3;
		out.push(add === '-' ? `${shown} null null` : `${shown} ${add} ${del}`);
	}
	return out;
}

/** "path old new" for each binary file, from `--stat`'s "Bin 1000 -> 1500 bytes". */
function gitBinarySizes(stat: string): string[] {
	return [...stat.matchAll(/^ (.+?)\s+\|\s+Bin (\d+) -> (\d+) bytes$/gm)]
		.map((m) => `${m[2]} ${m[3]}`)
		.sort();
}

function ourBinarySizes(files: FileDiff[]): string[] {
	return files
		.filter((f) => f.binary)
		.map((f) => `${f.oldSize ?? 0} ${f.newSize ?? 0}`)
		.sort();
}

/** Every commit in a fixture, from all refs. */
function commitsOf(name: FixtureName): string[] {
	return git(name, ['log', '--all', '--format=%H']).split('\n').filter(Boolean);
}

const repos = FIXTURE_NAMES.filter((name) => name !== 'empty');

describe('diffs agree with git diff', () => {
	describe.each(repos)('%s', (name) => {
		it.each([false, true])(
			'every commit, ignoring whitespace: %s',
			async (ignoreWhitespace) => {
				const repo = await openRepository(fixtures[name]);
				const w = ignoreWhitespace ? ['-w'] : [];
				for (const hash of commitsOf(name)) {
					const show = (args: string[]) =>
						git(name, [
							'show',
							'--format=',
							'--diff-merges=first-parent',
							...DIFF,
							...w,
							...args,
							hash
						]);
					const [diff, details] = await Promise.all([
						repo.getDiff(hash, {ignoreWhitespace}),
						repo.getCommit(hash, {ignoreWhitespace})
					]);
					expect(ourHunks(diff), hash).toEqual(gitHunks(show(['--patch'])));
					expect(ourStatuses(diff), hash).toEqual(
						gitStatuses(show(['--name-status', '-z']))
					);
					expect(
						details.files.map((f) => `${f.path} ${f.additions} ${f.deletions}`),
						hash
					).toEqual(gitNumstat(show(['--numstat', '-z'])));
					expect(ourBinarySizes(diff), hash).toEqual(
						gitBinarySizes(show(['--stat=1000']))
					);
				}
			}
		);
	});
});

/** One side of a file, rebuilt from its diff lines: what `git cat-file blob` gives for that side. */
function sideOf(file: FileDiff, side: 'old' | 'new'): string {
	const skip = side === 'old' ? 'add' : 'delete';
	const lines = file.hunks
		.flatMap((h) => h.lines)
		.filter((l) => l.type !== skip);
	if (!lines.length) return '';
	return (
		lines.map((l) => l.content).join('\n') +
		(lines.at(-1)!.noNewlineAtEnd ? '' : '\n')
	);
}

describe('whole files', () => {
	describe.each(repos)('%s', (name) => {
		it('agree with git diff -U, every commit, with and without -w', async () => {
			const repo = await openRepository(fixtures[name]);
			for (const hash of commitsOf(name)) {
				for (const ignoreWhitespace of [false, true]) {
					const diff = await repo.getDiff(hash, {
						ignoreWhitespace,
						wholeFiles: true
					});
					const patch = git(name, [
						'show',
						'--format=',
						'--diff-merges=first-parent',
						...DIFF,
						...(ignoreWhitespace ? ['-w'] : []),
						'--unified=1000000000',
						'--patch',
						hash
					]);
					expect(ourHunks(diff), hash).toEqual(gitHunks(patch));
				}
			}
		});

		it('hold every line of both sides, in one hunk', async () => {
			const repo = await openRepository(fixtures[name]);
			const blob = (id: string | undefined) =>
				!id || /^0+$/.test(id)
					? ''
					: decode(
							execFileSync('git', ['cat-file', 'blob', id], {
								cwd: fixtures[name],
								maxBuffer: 1 << 28
							})
						);
			for (const hash of commitsOf(name)) {
				for (const file of await repo.getDiff(hash, {wholeFiles: true})) {
					if (file.binary || !file.hunks.length) continue;
					expect(file.hunks, `${hash} ${file.newPath}`).toHaveLength(1);
					expect(sideOf(file, 'old'), `${hash} ${file.oldPath}`).toBe(
						blob(file.oldBlob)
					);
					expect(sideOf(file, 'new'), `${hash} ${file.newPath}`).toBe(
						blob(file.newBlob)
					);
				}
			}
		});
	});
});

describe('compare', () => {
	const cases: [string, string, boolean][] = [
		['main', 'topic', false],
		['main', 'topic', true],
		['topic', 'main', true],
		['topic~1', 'main', false]
	];

	it.each(cases)(
		'%s %s, from the merge base: %s',
		async (from, to, mergeBase) => {
			const repo = await openRepository(fixtures.diffs);
			const result = await repo.compare(from, to, {mergeBase});
			const range = mergeBase ? [`${from}...${to}`] : [from, to];
			const diff = (args: string[]) =>
				git('diffs', ['diff', ...DIFF, ...args, ...range]);
			expect(ourHunks(result.diff)).toEqual(gitHunks(diff(['--patch'])));
			expect(ourStatuses(result.diff)).toEqual(
				gitStatuses(diff(['--name-status', '-z']))
			);
			expect(ourBinarySizes(result.diff)).toEqual(
				gitBinarySizes(diff(['--stat=1000']))
			);
			const resolve = (rev: string) => git('diffs', ['rev-parse', rev]).trim();
			expect(result.target).toBe(resolve(to));
			expect(result.base).toBe(
				mergeBase
					? git('diffs', ['merge-base', from, to]).trim()
					: resolve(from)
			);
		}
	);

	it('names an unknown revision', async () => {
		const repo = await openRepository(fixtures.diffs);
		const error = await repo.compare('main', 'nope').catch((e: unknown) => e);
		expect(error).toBeInstanceOf(UnknownRevisionError);
		expect((error as UnknownRevisionError).revision).toBe('nope');
	});

	it('refuses to compare unrelated histories from a merge base', async () => {
		const repo = await openRepository(fixtures.tangled);
		await expect(
			repo.compare('docs', 'old', {mergeBase: true})
		).rejects.toBeInstanceOf(NoMergeBaseError);
	});

	it('never reads a revision as an option', async () => {
		const repo = await openRepository(fixtures.diffs);
		await expect(
			repo.compare('--output=/tmp/x', 'main')
		).rejects.toBeInstanceOf(UnknownRevisionError);
	});
});

describe('word-level changes', () => {
	it('marks only the word that changed', async () => {
		const repo = await openRepository(fixtures.diffs);
		const hash = git('diffs', ['rev-parse', 'main~1']).trim();
		const app = (await repo.getDiff(hash)).find(
			(f) => f.newPath === 'src/app.ts'
		)!;
		const hunk = app.hunks[0]!;
		const greeting = pairChangedLines(hunk)
			.map(([d, a]) => [hunk.lines[d]!.content, hunk.lines[a]!.content])
			.find(([before]) => before!.includes('Hello'))!;
		const words = diffWords(greeting[0]!, greeting[1]!)!;
		expect(words.old.filter((s) => s.changed).map((s) => s.text)).toEqual([
			'Hello'
		]);
		expect(words.new.filter((s) => s.changed).map((s) => s.text)).toEqual([
			'Hi'
		]);
	});

	it('gives back each line exactly, for every paired line in every fixture', async () => {
		let pairs = 0;
		for (const name of repos) {
			const repo = await openRepository(fixtures[name]);
			for (const hash of commitsOf(name)) {
				for (const file of await repo.getDiff(hash)) {
					for (const hunk of file.hunks) {
						for (const [d, a] of pairChangedLines(hunk)) {
							const before = hunk.lines[d]!;
							const after = hunk.lines[a]!;
							expect([before.type, after.type]).toEqual(['delete', 'add']);
							const words = diffWords(before.content, after.content);
							if (!words) continue;
							pairs++;
							expect(words.old.map((s) => s.text).join('')).toBe(
								before.content
							);
							expect(words.new.map((s) => s.text).join('')).toBe(after.content);
						}
					}
				}
			}
		}
		expect(pairs).toBeGreaterThan(0);
	});
});

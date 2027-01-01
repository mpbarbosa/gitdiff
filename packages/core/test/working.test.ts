// Staged and uncommitted changes, compared by gitdiff and by `git diff` itself. Each test builds
// its own repository, because these tests change the index and the working tree.

import {execFileSync} from 'node:child_process';
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	statSync,
	utimesSync,
	writeFileSync
} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterAll, describe, expect, it} from 'vitest';
import {
	NoMergeBaseError,
	NoWorkTreeError,
	openRepository,
	type FileDiff
} from '../src/index.js';

const scratch = mkdtempSync(join(tmpdir(), 'gitdiff-working-test-'));
afterAll(() => rmSync(scratch, {recursive: true, force: true}));

const ENV = {
	...process.env,
	GIT_CONFIG_NOSYSTEM: '1',
	GIT_CONFIG_GLOBAL: '/dev/null',
	GIT_AUTHOR_NAME: 'Test',
	GIT_AUTHOR_EMAIL: 'test@example.com',
	GIT_COMMITTER_NAME: 'Test',
	GIT_COMMITTER_EMAIL: 'test@example.com',
	LC_ALL: 'C'
};

let count = 0;
function newRepo(...init: string[]): {
	dir: string;
	git: (...a: string[]) => string;
} {
	const dir = join(scratch, `repo-${count++}`);
	mkdirSync(dir);
	const git = (...args: string[]) =>
		execFileSync('git', args, {cwd: dir, env: ENV}).toString('utf8');
	git('init', '-q', '-b', 'main', ...init);
	return {dir, git};
}

const lines = (n: number, word = 'line') =>
	Array.from({length: n}, (_, i) => `${word} ${i + 1}`).join('\n') + '\n';

/**
 * A repository with every kind of change: staged, unstaged, both on one file, a staged new file,
 * a deletion in the working tree, a binary that grew on disk, and a rename.
 */
function dirtyRepo() {
	const repo = newRepo();
	const {dir, git} = repo;
	const write = (path: string, text: string | Buffer) =>
		writeFileSync(join(dir, path), text);
	write('both.txt', lines(20));
	write('staged.txt', lines(10));
	write('unstaged.txt', lines(10));
	write('gone.txt', 'bye\n');
	write('old-name.txt', lines(30, 'moving'));
	write('image.bin', Buffer.from([0, 1, 2, 3, 0, 5]));
	git('add', '.');
	git('commit', '-q', '-m', 'base');

	write('both.txt', lines(20).replace('line 3\n', 'line three\n'));
	write('staged.txt', lines(10).replace('line 5\n', 'line five\n'));
	write('new.txt', 'brand new\n');
	git('add', 'both.txt', 'staged.txt', 'new.txt');
	git('mv', 'old-name.txt', 'new-name.txt');
	// After staging: more changes on disk only.
	write(
		'both.txt',
		lines(20).replace('line 3\n', 'line three\n').replace('line 18\n', 'x\n')
	);
	write('unstaged.txt', lines(10) + 'appended\n');
	rmSync(join(dir, 'gone.txt'));
	write('image.bin', Buffer.alloc(100, 7));
	return repo;
}

/** Each file's hunk lines from git's patch. */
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
	if (files.at(-1)?.at(-1) === '') files.at(-1)!.pop();
	return files;
}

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

const DIFF = ['diff', '--no-color', '-M', '-C'];

describe('compareWorking', () => {
	// [what, gitdiff's from and to, the same `git diff` arguments]
	const cases = [
		['staged', 'HEAD', 'index', ['--cached', 'HEAD']],
		['uncommitted', 'HEAD', 'worktree', ['HEAD']],
		['unstaged', null, 'worktree', []]
	] as const;

	it.each(cases)(
		'%s changes agree with git diff, file by file and line by line',
		async (_, from, to, args) => {
			const {dir, git} = dirtyRepo();
			const repo = await openRepository(dir);
			const result = await repo.compareWorking(from, to);
			expect(result.to).toBe(to);
			expect(result.from).toBe(from ? 'commit' : 'index');
			expect(result.base).toBe(from ? git('rev-parse', 'HEAD').trim() : null);

			const status = git(...DIFF, '--name-status', '-z', ...args)
				.split('\0')
				.filter(Boolean);
			const statuses: string[] = [];
			for (let i = 0; i < status.length;) {
				const two = /^[RC]/.test(status[i]!);
				statuses.push(status.slice(i, i + (two ? 3 : 2)).join(' '));
				i += two ? 3 : 2;
			}
			expect(
				result.files.map((f) =>
					[
						f.status[0]!.toUpperCase() +
							(f.similarity !== undefined ? String(f.similarity) : ''),
						...(f.oldPath !== f.path ? [f.oldPath] : []),
						f.path
					].join(' ')
				)
			).toEqual(statuses);
			expect(ourHunks(result.diff)).toEqual(gitHunks(git(...DIFF, ...args)));
		}
	);

	it('sizes a binary file from the disk on the working tree side', async () => {
		const {dir} = dirtyRepo();
		const repo = await openRepository(dir);
		const {diff} = await repo.compareWorking('HEAD', 'worktree');
		const image = diff.find((f) => f.newPath === 'image.bin')!;
		expect(image.binary).toBe(true);
		expect([image.oldSize, image.newSize]).toEqual([6, 100]);
	});

	it('shows whole files and ignores whitespace, as for commits', async () => {
		const {dir, git} = newRepo();
		writeFileSync(join(dir, 'a.txt'), lines(50));
		git('add', '.');
		git('commit', '-q', '-m', 'base');
		writeFileSync(
			join(dir, 'a.txt'),
			lines(50)
				.replace('line 1\n', 'line one\n')
				.replace('line 40', '  line 40')
		);
		const repo = await openRepository(dir);
		const whole = await repo.compareWorking('HEAD', 'worktree', {
			wholeFiles: true
		});
		expect(whole.diff[0]!.hunks).toHaveLength(1);
		expect(whole.diff[0]!.hunks[0]!.lines).toHaveLength(52);
		const ignoring = await repo.compareWorking('HEAD', 'worktree', {
			ignoreWhitespace: true
		});
		expect(ourHunks(ignoring.diff)).toEqual(
			gitHunks(git(...DIFF, '-w', 'HEAD'))
		);
	});

	it('ignores diff settings in the repository config', async () => {
		const {dir, git} = dirtyRepo();
		const expected = gitHunks(git(...DIFF, 'HEAD'));
		mkdirSync(join(dir, 'sub'));
		for (const [key, value] of [
			['diff.context', '0'],
			['diff.interHunkContext', '10'],
			['diff.noprefix', 'true'],
			['diff.mnemonicPrefix', 'true'],
			['diff.relative', 'true'],
			['diff.algorithm', 'patience'],
			['diff.suppressBlankEmpty', 'true'],
			['diff.submodule', 'log'],
			['diff.external', 'false'],
			['color.diff', 'always']
		] as const) {
			git('config', key, value);
		}
		// From a subdirectory, where diff.relative would cut every path down to that directory.
		const repo = await openRepository(join(dir, 'sub'));
		const result = await repo.compareWorking('HEAD', 'worktree');
		expect(ourHunks(result.diff)).toEqual(expected);
		expect(result.files.map((f) => f.path)).toContain('both.txt');
		expect(result.diff.map((f) => f.newPath)).toContain('both.txt');
	});

	it('compares any revision, and from its merge base with HEAD', async () => {
		const {dir, git} = newRepo();
		const write = (text: string) => writeFileSync(join(dir, 'a.txt'), text);
		write(lines(10));
		git('add', '.');
		git('commit', '-q', '-m', 'base');
		git('switch', '-q', '-c', 'topic');
		write(lines(10).replace('line 2\n', 'topic\n'));
		git('commit', '-q', '-am', 'topic');
		git('switch', '-q', 'main');
		write(lines(10).replace('line 9\n', 'main\n'));
		git('commit', '-q', '-am', 'main');
		git('switch', '-q', 'topic');
		write(lines(10).replace('line 2\n', 'topic\n') + 'local\n');

		const repo = await openRepository(dir);
		const direct = await repo.compareWorking('main', 'worktree');
		expect(direct.base).toBe(git('rev-parse', 'main').trim());
		expect(ourHunks(direct.diff)).toEqual(gitHunks(git(...DIFF, 'main')));

		const fromBase = await repo.compareWorking('main', 'worktree', {
			mergeBase: true
		});
		expect(fromBase.base).toBe(git('merge-base', 'main', 'HEAD').trim());
		const base = fromBase.base!;
		expect(ourHunks(fromBase.diff)).toEqual(gitHunks(git(...DIFF, base)));
		expect(
			fromBase.diff[0]!.hunks[0]!.lines.some((l) => l.content === 'main')
		).toBe(false);
	});

	it('reports unrelated histories when comparing from the merge base', async () => {
		const {dir, git} = newRepo();
		writeFileSync(join(dir, 'a.txt'), 'a\n');
		git('add', '.');
		git('commit', '-q', '-m', 'one');
		git('switch', '-q', '--orphan', 'other');
		git('commit', '-q', '--allow-empty', '-m', 'two');
		const repo = await openRepository(dir);
		await expect(
			repo.compareWorking('main', 'worktree', {mergeBase: true})
		).rejects.toBeInstanceOf(NoMergeBaseError);
	});

	it('compares from an empty tree before the first commit', async () => {
		const {dir, git} = newRepo();
		writeFileSync(join(dir, 'first.txt'), 'hello\n');
		git('add', '.');
		const repo = await openRepository(dir);
		expect(await repo.workingStatus()).toEqual({staged: 1, uncommitted: 1});
		const staged = await repo.compareWorking('HEAD', 'index');
		expect(staged.base).toBeNull();
		expect(staged.from).toBe('commit');
		expect(staged.files.map((f) => [f.status, f.path])).toEqual([
			['added', 'first.txt']
		]);
		const unstaged = await repo.compareWorking(null, 'worktree');
		expect(unstaged.files).toEqual([]);
	});

	it('has no working tree in a bare repository', async () => {
		const {dir} = newRepo('--bare');
		const repo = await openRepository(dir);
		expect(await repo.workingStatus()).toBeNull();
		await expect(
			repo.compareWorking('HEAD', 'worktree')
		).rejects.toBeInstanceOf(NoWorkTreeError);
	});

	it('treats a revision that looks like an option as a revision', async () => {
		const {dir} = dirtyRepo();
		const repo = await openRepository(dir);
		await expect(
			repo.compareWorking('--output=/tmp/x', 'worktree')
		).rejects.toThrow('Unknown revision: --output=/tmp/x');
	});
});

describe('workingStatus', () => {
	it('counts staged and uncommitted files, as git diff lists them', async () => {
		const {dir, git} = dirtyRepo();
		const repo = await openRepository(dir);
		const count = (...args: string[]) =>
			git('diff', '-M', '-C', '--name-only', '-z', ...args)
				.split('\0')
				.filter(Boolean).length;
		expect(await repo.workingStatus()).toEqual({
			staged: count('--cached', 'HEAD'),
			uncommitted: count('HEAD')
		});
		expect(await repo.workingStatus(['both.txt'])).toEqual({
			staged: 1,
			uncommitted: 1
		});
	});

	it('is clean in a clean repository', async () => {
		const {dir, git} = newRepo();
		writeFileSync(join(dir, 'a.txt'), 'a\n');
		git('add', '.');
		git('commit', '-q', '-m', 'one');
		const repo = await openRepository(dir);
		expect(await repo.workingStatus()).toEqual({staged: 0, uncommitted: 0});
	});

	it('does not list a file that was only touched, and never writes the index', async () => {
		const {dir, git} = newRepo();
		writeFileSync(join(dir, 'a.txt'), 'a\n');
		git('add', '.');
		git('commit', '-q', '-m', 'one');
		const future = new Date(Date.now() + 3_600_000);
		utimesSync(join(dir, 'a.txt'), future, future);
		const index = join(dir, '.git', 'index');
		const before = readFileSync(index);
		const mtime = statSync(index).mtimeMs;

		const repo = await openRepository(dir);
		expect(await repo.workingStatus()).toEqual({staged: 0, uncommitted: 0});
		const result = await repo.compareWorking('HEAD', 'worktree');
		expect(result.files).toEqual([]);
		expect(readFileSync(index).equals(before)).toBe(true);
		expect(statSync(index).mtimeMs).toBe(mtime);
	});
});

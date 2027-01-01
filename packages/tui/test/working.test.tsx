// Staged and uncommitted changes in the commit list. Each test builds its own repository, because
// these tests change the index and the working tree.

import {execFileSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openRepository} from '@gitdiff/core';
import {render} from 'ink-testing-library';
import {afterAll, afterEach, describe, expect, it} from 'vitest';
import {App} from '../src/App.js';
import {INDEX, showsWorking, WORKTREE, workingRequest} from '../src/working.js';

const scratch = mkdtempSync(join(tmpdir(), 'gitdiff-tui-working-'));
afterAll(() => rmSync(scratch, {recursive: true, force: true}));

const SGR = new RegExp(String.raw`\x1b\[[0-9;]*m`, 'g');
const NOW = 1_704_067_200 + 3 * 86_400;

let count = 0;
/** A repository with two commits, then a staged edit and an unstaged one in other files. */
function makeRepo(dirty = true) {
	const dir = join(scratch, `repo-${count++}`);
	mkdirSync(dir);
	const git = (...args: string[]) =>
		execFileSync('git', args, {
			cwd: dir,
			env: {
				...process.env,
				GIT_CONFIG_NOSYSTEM: '1',
				GIT_CONFIG_GLOBAL: '/dev/null',
				GIT_AUTHOR_NAME: 'Ana',
				GIT_AUTHOR_EMAIL: 'ana@example.com',
				GIT_COMMITTER_NAME: 'Ana',
				GIT_COMMITTER_EMAIL: 'ana@example.com',
				GIT_AUTHOR_DATE: '2024-01-01T00:00:00Z',
				GIT_COMMITTER_DATE: '2024-01-01T00:00:00Z'
			}
		})
			.toString('utf8')
			.trim();
	const write = (path: string, text: string) =>
		writeFileSync(join(dir, path), text);
	git('init', '-q', '-b', 'main');
	write('history.txt', 'first\n');
	write('staged.txt', 'one\n');
	write('local.txt', 'one\n');
	git('add', '.');
	git('commit', '-q', '-m', 'First commit');
	write('history.txt', 'first\nsecond\n');
	git('commit', '-q', '-am', 'Second commit');
	if (dirty) {
		write('staged.txt', 'one\nstaged line\n');
		git('add', 'staged.txt');
		write('local.txt', 'one\nlocal line\n');
	}
	return {dir, git, write};
}

let cleanup: (() => void) | null = null;
afterEach(() => {
	cleanup?.();
	cleanup = null;
});

async function start(dir: string) {
	const repo = await openRepository(dir);
	const app = render(
		<App
			repo={repo}
			size={{columns: 100, rows: 40}}
			now={NOW}
			detailDelay={0}
		/>
	);
	cleanup = app.unmount;
	const screen = () => (app.lastFrame() ?? '').replace(SGR, '');
	const waitFor = async (
		predicate: (text: string) => boolean,
		what: string
	) => {
		for (let i = 0; i < 200; i++) {
			if (predicate(screen())) return screen();
			await new Promise((r) => setTimeout(r, 10));
		}
		throw new Error(`Timed out waiting for ${what}. Screen:\n${screen()}`);
	};
	const press = async (...input: string[]) => {
		for (const key of input) {
			app.stdin.write(key);
			await new Promise((r) => setTimeout(r, 20));
		}
	};
	return {screen, waitFor, press};
}

describe('working rows', () => {
	it('lists uncommitted and staged changes above HEAD, starting on them', async () => {
		const {dir} = makeRepo();
		const {waitFor} = await start(dir);
		const text = await waitFor(
			(s) =>
				s.includes('HEAD to the working tree') && s.includes('+local line'),
			'the uncommitted changes'
		);
		const lines = text.split('\n');
		const row = (what: string) => lines.findIndex((l) => l.includes(what));
		expect(row('Uncommitted changes  2 files')).toBeLessThan(
			row('Staged changes  1 file')
		);
		expect(row('Staged changes  1 file')).toBeLessThan(row('Second commit'));
		// Everything since HEAD: the staged file and the one changed on disk only.
		expect(text).toContain('2 files changed  +2 -0');
		expect(text).toContain('+staged line');
		expect(text).toContain('1/4');
		expect(text).toContain('Untracked files are not included.');
	});

	it('shows only the staged changes on the staged row, then commits below', async () => {
		const {dir} = makeRepo();
		const {waitFor, press} = await start(dir);
		await waitFor((s) => s.includes('+local line'), 'the first row');
		await press('j');
		const staged = await waitFor(
			(s) => s.includes('HEAD to the index'),
			'the staged changes'
		);
		expect(staged).toContain('+staged line');
		expect(staged).not.toContain('+local line');
		expect(staged).toContain('2/4');
		await press('j');
		await waitFor(
			(s) => s.includes('3/4') && s.includes('+second'),
			'HEAD itself'
		);
	});

	it('compares any commit with the working tree, or from the index with m', async () => {
		const {dir, git} = makeRepo();
		const {waitFor, press} = await start(dir);
		await waitFor((s) => s.includes('+local line'), 'the first row');
		// The first commit, then m, then back up to the uncommitted row.
		await press('G');
		await waitFor((s) => s.includes('4/4'), 'the first commit');
		await press('m', 'g');
		const text = await waitFor(
			(s) => s.includes('Comparing with the working tree'),
			'the comparison'
		);
		expect(text).toContain(
			`From       ${git('rev-parse', '--short=7', 'HEAD~1')} First commit`
		);
		expect(text).toContain('3 files changed  +3 -0');
		expect(text).toContain('comparing');

		// From the staged row to the uncommitted one: what is not staged yet.
		await press('m', 'j', 'm', 'k');
		const unstaged = await waitFor(
			(s) => s.includes('From       The index'),
			'the unstaged changes'
		);
		expect(unstaged).toContain('+local line');
		expect(unstaged).not.toContain('+staged line');
	});

	it('swaps a comparison from the working tree to a commit', async () => {
		const {dir} = makeRepo();
		const {waitFor, press} = await start(dir);
		await waitFor((s) => s.includes('+local line'), 'the first row');
		await press('m', 'j', 'j');
		const text = await waitFor(
			(s) => s.includes('Shown from the older side'),
			'the swapped comparison'
		);
		expect(text).toContain('Second commit');
		expect(text).toContain('+local line');
	});

	it('shows no rows in a clean repository, and finds new changes at the top', async () => {
		const {dir, write} = makeRepo(false);
		const {waitFor, press, screen} = await start(dir);
		await waitFor((s) => s.includes('1/2') && s.includes('+second'), 'HEAD');
		expect(screen()).not.toContain('Uncommitted changes');
		write('local.txt', 'one\nedited later\n');
		await press('j', 'g');
		await waitFor(
			(s) => s.includes('Uncommitted changes  1 file') && s.includes('1/3'),
			'the new row, selected'
		);
		await waitFor((s) => s.includes('+edited later'), 'its diff');
	});
});

describe('showsWorking', () => {
	it('shows the rows when HEAD is listed and nothing filters by commit', () => {
		expect(showsWorking({})).toBe(true);
		expect(showsWorking({all: true})).toBe(true);
		expect(showsWorking({revisions: ['HEAD']})).toBe(true);
		expect(showsWorking({paths: ['src']})).toBe(true);
		expect(showsWorking({revisions: ['main']})).toBe(false);
		expect(showsWorking({revisions: ['main..topic']})).toBe(false);
		expect(showsWorking({author: 'ana'})).toBe(false);
		expect(showsWorking({grep: 'fix'})).toBe(false);
		expect(showsWorking({since: '1 week ago'})).toBe(false);
	});
});

describe('workingRequest', () => {
	const hash = 'a'.repeat(40);
	it('compares a commit to the index or the working tree', () => {
		expect(workingRequest(hash, WORKTREE, true)).toEqual({
			from: hash,
			to: 'worktree',
			mergeBase: true,
			swapped: false
		});
		expect(workingRequest(hash, INDEX, false)).toMatchObject({
			from: hash,
			to: 'index'
		});
	});

	it('compares the index to the working tree, never from its merge base', () => {
		expect(workingRequest(INDEX, WORKTREE, true)).toEqual({
			from: null,
			to: 'worktree',
			mergeBase: false,
			swapped: false
		});
	});

	it('swaps sides given newest first', () => {
		expect(workingRequest(WORKTREE, hash, false)).toMatchObject({
			from: hash,
			to: 'worktree',
			swapped: true
		});
		expect(workingRequest(WORKTREE, INDEX, false)).toMatchObject({
			from: null,
			to: 'worktree',
			swapped: true
		});
	});

	it('has nothing to compare for one row with itself, or two commits', () => {
		expect(workingRequest(INDEX, INDEX, false)).toBeNull();
		expect(workingRequest(hash, 'b'.repeat(40), false)).toBeNull();
	});
});

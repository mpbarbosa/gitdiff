import {execFileSync} from 'node:child_process';
import {existsSync, mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterAll, describe, expect, inject, it} from 'vitest';
import {buildFixtures, FIXTURE_NAMES, type FixtureName} from './build.js';

const fixtures = inject('fixtures');

function git(name: FixtureName, ...args: string[]): string {
	return execFileSync('git', args, {
		cwd: fixtures[name],
		env: {
			...process.env,
			GIT_CONFIG_NOSYSTEM: '1',
			GIT_CONFIG_GLOBAL: '/dev/null'
		}
	})
		.toString('utf8')
		.trimEnd();
}

function gitBytes(name: FixtureName, ...args: string[]): Buffer {
	return execFileSync('git', args, {cwd: fixtures[name]});
}

/** Every ref and what it points at, plus HEAD. Equal snapshots mean identical histories. */
function snapshot(dir: string): string {
	const run = (...args: string[]) =>
		execFileSync('git', args, {cwd: dir}).toString('utf8').trim();
	const refs = run('for-each-ref', '--format=%(objectname) %(refname)');
	let head = '(unborn)';
	try {
		head = run('rev-parse', '--verify', '--quiet', 'HEAD^{commit}');
	} catch {
		// No commits yet.
	}
	return `${head}\n${refs}`;
}

describe('fixture builder', () => {
	const scratch = mkdtempSync(join(tmpdir(), 'gitdiff-fixtures-repro-'));
	afterAll(() => rmSync(scratch, {recursive: true, force: true}));

	it('builds every fixture', () => {
		for (const name of FIXTURE_NAMES) {
			expect(existsSync(join(fixtures[name], '.git')), name).toBe(true);
		}
	});

	it('is reproducible: a second build has the same hashes', () => {
		const again = buildFixtures(scratch);
		for (const name of FIXTURE_NAMES) {
			// `shallow` records its origin's path, which differs, but its own hashes must not.
			if (name === 'empty') {
				expect(snapshot(again[name])).toBe('(unborn)\n');
				continue;
			}
			const pick = (s: string) =>
				s.split('\n').filter((l) => !l.includes('refs/remotes/'));
			expect(pick(snapshot(again[name])), name).toEqual(
				pick(snapshot(fixtures[name]))
			);
		}
	});
});

describe('fixture contents', () => {
	it('empty: no commits, unborn main', () => {
		expect(git('empty', 'rev-list', '--all')).toBe('');
		expect(git('empty', 'symbolic-ref', 'HEAD')).toBe('refs/heads/main');
	});

	it('linear: empty commit, long subject, wide characters, tags off HEAD', () => {
		const subjects = git('linear', 'log', '--format=%s').split('\n');
		expect(subjects).toHaveLength(5);
		expect(subjects).toContain('Empty commit');
		expect(subjects.some((s) => s.length > 300)).toBe(true);
		expect(subjects[0]).toContain('👩‍💻');
		expect(git('linear', 'log', '-1', '--format=%an')).toBe('José 山田 🚀');
		expect(git('linear', '-c', 'core.quotePath=false', 'ls-files')).toContain(
			'文档/说明.md'
		);

		const empty = git('linear', 'log', '--format=%H', '--grep=^Empty commit$');
		expect(git('linear', 'diff-tree', '--no-commit-id', '-r', empty)).toBe('');

		const head = git('linear', 'rev-parse', 'HEAD');
		expect(git('linear', 'rev-parse', 'v0.1^{commit}')).not.toBe(head);
		expect(git('linear', 'cat-file', '-t', 'v0.1')).toBe('commit');
		expect(git('linear', 'cat-file', '-t', 'v0.2')).toBe('tag');
	});

	it('merges: a two-parent merge and a four-parent octopus', () => {
		const parentCounts = git('merges', 'log', '--merges', '--format=%P')
			.split('\n')
			.map((p) => p.split(' ').length);
		expect(parentCounts).toEqual([4, 2]);
	});

	it('renames: exact and fuzzy renames, binary changes, a mode change, a deletion', () => {
		const status = git('renames', 'log', '-M', '--format=', '--name-status');
		expect(status).toMatch(/^R100\tdocs\/guide\.md\tdocs\/handbook\.md$/m);
		expect(status).toMatch(/^R0\d\d\tsrc\/old-name\.ts\tsrc\/new-name\.ts$/m);
		expect(status).toMatch(/^D\tassets\/logo\.png$/m);
		expect(git('renames', 'log', '--format=', '--numstat')).toMatch(
			/^-\t-\tassets\/logo\.png$/m
		);
		expect(git('renames', 'log', '--format=', '--summary')).toContain(
			'mode change 100644 => 100755 script.sh'
		);
	});

	it('encoding: a declared Latin-1 message and a message with invalid UTF-8', () => {
		const latin1 = git('encoding', 'log', '--format=%H', '--grep=^Latin-1');
		expect(git('encoding', 'cat-file', 'commit', latin1)).toMatch(
			/^encoding ISO-8859-1$/m
		);
		// git re-encodes declared encodings to UTF-8 on output.
		expect(git('encoding', 'log', '-1', '--format=%s', latin1)).toBe(
			'Latin-1 subject: café com açúcar'
		);
		const raw = gitBytes('encoding', 'log', '-1', '--format=%s', 'HEAD');
		expect([...raw.subarray(15, 18)]).toEqual([0xff, 0xfe, 0xc3]);
	});

	it('hostile: escape sequences in subject, body and author; refs that look like options', () => {
		const out = git('hostile', 'log', '-1', '--format=%an%n%B', 'main');
		expect(out).toContain('\x1b]0;pwned title\x07');
		expect(out).toContain('\x1b]52;c;');
		expect(out.split('\n')[0]).toBe('Eve \x1b[31mRed\x1b[0m');
		const refs = git('hostile', 'for-each-ref', '--format=%(refname)');
		expect(refs).toContain('refs/tags/--output=pwned');
		expect(refs).toContain('refs/heads/-x');
	});

	it('detached: HEAD is detached behind main', () => {
		expect(() => git('detached', 'symbolic-ref', '--quiet', 'HEAD')).toThrow();
		expect(git('detached', 'log', '-1', '--format=%s')).toBe('Two');
		expect(git('detached', 'log', '-1', '--format=%s', 'main')).toBe('Three');
	});

	it('shallow: a depth-2 clone of linear', () => {
		expect(git('shallow', 'rev-parse', '--is-shallow-repository')).toBe('true');
		expect(git('shallow', 'rev-list', '--count', 'HEAD')).toBe('2');
		expect(git('shallow', 'rev-parse', 'HEAD')).toBe(
			git('linear', 'rev-parse', 'HEAD')
		);
	});
});

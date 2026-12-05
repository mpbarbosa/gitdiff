import {execFileSync} from 'node:child_process';
import {
	chmodSync,
	existsSync,
	mkdtempSync,
	rmSync,
	writeFileSync
} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterAll, describe, expect, inject, it} from 'vitest';
import {
	EmptyRepositoryError,
	GitNotFoundError,
	GitTooOldError,
	InvalidHashError,
	NotARepositoryError,
	openRepository,
	refsByCommit,
	sanitizeForTerminal,
	UnknownRevisionError,
	type Commit,
	type Repository
} from '../src/index.js';
import {
	FIXTURE_NAMES,
	type FixtureName
} from '../../../scripts/fixtures/build.js';

const fixtures = inject('fixtures');
const scratch = mkdtempSync(join(tmpdir(), 'gitdiff-core-test-'));
afterAll(() => rmSync(scratch, {recursive: true, force: true}));

function git(name: FixtureName, ...args: string[]): string {
	return execFileSync('git', args, {cwd: fixtures[name]})
		.toString('utf8')
		.replace(/\n$/, '');
}

async function collect(repo: Repository, options = {}): Promise<Commit[]> {
	const commits: Commit[] = [];
	for await (const commit of repo.listCommits(options)) commits.push(commit);
	return commits;
}

const open = (name: FixtureName) => openRepository(fixtures[name]);
const subject = (name: FixtureName, text: string) =>
	git(name, 'log', '--format=%H', `--grep=^${text}`);

describe('openRepository', () => {
	it('opens a repository from a subdirectory', async () => {
		const repo = await openRepository(join(fixtures.linear, 'src'));
		expect(repo.gitDir).toBe(join(fixtures.linear, '.git'));
		expect(repo.bare).toBe(false);
	});

	it('rejects a directory that is not a repository', async () => {
		await expect(openRepository(scratch)).rejects.toBeInstanceOf(
			NotARepositoryError
		);
	});

	it('rejects a path that does not exist', async () => {
		await expect(openRepository(join(scratch, 'missing'))).rejects.toThrow(
			/no such directory/
		);
	});

	it('reports a missing git executable', async () => {
		await expect(
			openRepository(fixtures.linear, {git: join(scratch, 'no-such-git')})
		).rejects.toBeInstanceOf(GitNotFoundError);
	});

	it('reports a git that is too old', async () => {
		const fake = join(scratch, 'old-git');
		writeFileSync(fake, '#!/bin/sh\necho "git version 2.20.1"\n');
		chmodSync(fake, 0o755);
		const error = await openRepository(fixtures.linear, {git: fake}).catch(
			(e: unknown) => e
		);
		expect(error).toBeInstanceOf(GitTooOldError);
		expect((error as GitTooOldError).version).toBe('2.20.1');
	});
});

describe('listCommits', () => {
	it.each(FIXTURE_NAMES.filter((n) => n !== 'empty'))(
		'%s: matches git log field by field',
		async (name) => {
			const commits = await collect(await open(name));
			const field = (format: string) =>
				git(name, 'log', `--format=${format}`).split('\n');
			expect(commits.map((c) => c.hash)).toEqual(field('%H'));
			expect(commits.map((c) => c.parents.join(' '))).toEqual(field('%P'));
			expect(commits.map((c) => c.author.name)).toEqual(field('%an'));
			expect(commits.map((c) => c.author.email)).toEqual(field('%ae'));
			expect(commits.map((c) => String(c.author.time))).toEqual(field('%at'));
			expect(commits.map((c) => c.committer.name)).toEqual(field('%cn'));
			expect(commits.map((c) => String(c.committer.time))).toEqual(
				field('%ct')
			);
			// Subjects of non-UTF-8 messages differ by design (U+FFFD); checked separately below.
			if (name !== 'encoding')
				expect(commits.map((c) => c.subject)).toEqual(field('%s'));
		}
	);

	it('pages with skip and limit', async () => {
		const repo = await open('linear');
		const all = await collect(repo);
		expect(await collect(repo, {skip: 1, limit: 2})).toEqual(all.slice(1, 3));
		expect(await collect(repo, {limit: 0})).toEqual([]);
		expect(await collect(repo, {skip: 99})).toEqual([]);
		await expect(collect(repo, {limit: -1})).rejects.toThrow(RangeError);
	});

	it('stops git when the caller stops reading', async () => {
		const repo = await open('linear');
		let seen = 0;
		for await (const commit of repo.listCommits()) {
			expect(commit.hash).toMatch(/^[0-9a-f]{40}$/);
			if (++seen === 2) break;
		}
		expect(seen).toBe(2);
	});

	it('starts from a given ref', async () => {
		const commits = await collect(await open('linear'), {revisions: ['v0.2']});
		expect(commits.map((c) => c.subject)).toEqual([
			'Add main entry point',
			'Initial commit'
		]);
	});

	it('decodes messages: declared Latin-1 is converted, invalid UTF-8 becomes U+FFFD', async () => {
		const subjects = (await collect(await open('encoding'))).map(
			(c) => c.subject
		);
		expect(subjects).toEqual([
			'Invalid UTF-8: ���',
			'Latin-1 subject: café com açúcar',
			'UTF-8 baseline: café'
		]);
	});

	it('lists only what a shallow clone has', async () => {
		const commits = await collect(await open('shallow'));
		expect(commits).toHaveLength(2);
		expect(commits[1]!.parents).toEqual([]);
	});

	it('reports an empty repository', async () => {
		await expect(collect(await open('empty'))).rejects.toBeInstanceOf(
			EmptyRepositoryError
		);
	});

	it('reports an unknown ref', async () => {
		const error = await collect(await open('linear'), {
			revisions: ['no-such-branch']
		}).catch((e) => e);
		expect(error).toBeInstanceOf(UnknownRevisionError);
		expect(error.revision).toBe('no-such-branch');
	});

	it('treats refs that look like options as refs, never as options', async () => {
		const repo = await open('hostile');
		const head = git('hostile', 'rev-parse', 'main');
		const viaTag = await collect(repo, {revisions: ['--output=pwned']});
		expect(viaTag[0]!.hash).toBe(head);
		expect(existsSync(join(fixtures.hostile, 'pwned'))).toBe(false);
		expect((await collect(repo, {revisions: ['-x']}))[0]!.hash).toBe(head);
	});
});

describe('listRefs', () => {
	it('lists branches and tags, peeling annotated tags to their commit', async () => {
		const {head, refs} = await (await open('linear')).listRefs();
		const headHash = git('linear', 'rev-parse', 'HEAD');
		expect(head).toEqual({
			type: 'branch',
			ref: 'refs/heads/main',
			commit: headHash
		});
		const byName = new Map(refs.map((r) => [r.name, r]));
		expect(byName.get('refs/heads/main')).toMatchObject({
			kind: 'branch',
			shortName: 'main'
		});

		const lightweight = byName.get('refs/tags/v0.1')!;
		expect(lightweight.target).toBe(lightweight.commit);
		const annotated = byName.get('refs/tags/v0.2')!;
		expect(annotated.kind).toBe('tag');
		expect(annotated.commit).toBe(git('linear', 'rev-parse', 'v0.2^{commit}'));
		expect(annotated.target).not.toBe(annotated.commit);

		expect(
			refsByCommit(refs)
				.get(headHash)
				?.map((r) => r.shortName)
		).toEqual(['main']);
	});

	it('reports a detached HEAD', async () => {
		const {head} = await (await open('detached')).listRefs();
		expect(head).toEqual({
			type: 'detached',
			commit: git('detached', 'rev-parse', 'HEAD')
		});
	});

	it('reports an unborn branch in an empty repository', async () => {
		expect(await (await open('empty')).listRefs()).toEqual({
			head: {type: 'unborn', ref: 'refs/heads/main'},
			refs: []
		});
	});

	it('lists remote-tracking refs and symbolic refs', async () => {
		const {refs} = await (await open('shallow')).listRefs();
		const originHead = refs.find((r) => r.name === 'refs/remotes/origin/HEAD');
		expect(originHead).toMatchObject({
			kind: 'remote',
			shortName: 'origin/HEAD'
		});
		expect(originHead?.symref).toBe('refs/remotes/origin/main');
	});

	it('returns hostile ref names untouched, for the UI to sanitize', async () => {
		const {refs} = await (await open('hostile')).listRefs();
		expect(refs.map((r) => r.shortName)).toEqual(
			expect.arrayContaining(['-x', '--output=pwned'])
		);
	});
});

describe('getCommit', () => {
	it('returns the full message, subject and body', async () => {
		const details = await (
			await open('linear')
		).getCommit(subject('linear', 'Add main'));
		expect(details.subject).toBe('Add main entry point');
		expect(details.body).toBe('The body has\nseveral lines.\n');
		expect(details.message).toBe(
			'Add main entry point\n\nThe body has\nseveral lines.\n'
		);
		expect(details.files).toMatchObject([
			{status: 'added', path: 'src/main.ts', additions: 1, deletions: 0}
		]);
	});

	it('lists renames with similarity, binaries, mode changes and deletions', async () => {
		const repo = await open('renames');
		const files = async (text: string) =>
			(await repo.getCommit(subject('renames', text))).files;

		expect(await files('Rename guide')).toEqual([
			{
				status: 'renamed',
				path: 'docs/handbook.md',
				oldPath: 'docs/guide.md',
				similarity: 100,
				oldMode: '100644',
				newMode: '100644',
				additions: 0,
				deletions: 0,
				binary: false
			}
		]);
		expect(await files('Rename and edit')).toMatchObject([
			{
				status: 'renamed',
				oldPath: 'src/old-name.ts',
				path: 'src/new-name.ts',
				additions: 1,
				deletions: 1
			}
		]);
		expect(await files('Replace binary')).toMatchObject([
			{
				status: 'modified',
				path: 'assets/logo.png',
				binary: true,
				additions: null,
				deletions: null
			}
		]);
		expect(await files('Make script')).toMatchObject([
			{
				status: 'modified',
				path: 'script.sh',
				oldMode: '100644',
				newMode: '100755'
			}
		]);
		expect(await files('Delete binary')).toMatchObject([
			{
				status: 'deleted',
				path: 'assets/logo.png',
				newMode: '000000',
				binary: true
			}
		]);
	});

	it('lists everything a root commit adds', async () => {
		const root = git('renames', 'rev-list', '--max-parents=0', 'HEAD');
		const {files} = await (await open('renames')).getCommit(root);
		expect(files.map((f) => [f.status, f.path])).toEqual([
			['added', 'assets/logo.png'],
			['added', 'docs/guide.md'],
			['added', 'script.sh'],
			['added', 'src/old-name.ts']
		]);
	});

	it('diffs a merge against its first parent', async () => {
		const repo = await open('merges');
		const octopus = await repo.getCommit(git('merges', 'rev-parse', 'HEAD'));
		expect(octopus.parents).toHaveLength(4);
		expect(octopus.files.map((f) => f.path)).toEqual([
			'octo-a.txt',
			'octo-b.txt',
			'octo-c.txt'
		]);
	});

	it('still diffs against the real parent after listing rewritten parents', async () => {
		const repo = await open('tangled');
		const listed = await collect(repo, {
			paths: ['a.txt'],
			rewriteParents: true
		});
		const a5 = listed.find((c) => c.subject === 'A5')!;
		// Rewritten: the merges between A4 and A5 do not touch a.txt, so A4 is listed as the parent.
		expect(a5.parents).toEqual([subject('tangled', 'A4')]);
		// The diff is still against the real parent, so the merged files do not show up in it.
		const diff = await repo.getDiff(a5.hash);
		expect(diff.map((f) => f.newPath)).toEqual(['a.txt']);
	});

	it('returns no files for an empty commit', async () => {
		const details = await (
			await open('linear')
		).getCommit(subject('linear', 'Empty commit'));
		expect(details.files).toEqual([]);
	});

	it('keeps paths with wide characters intact', async () => {
		const {files} = await (
			await open('linear')
		).getCommit(git('linear', 'rev-parse', 'HEAD'));
		expect(files.map((f) => f.path)).toEqual(['emoji-🎉.txt', '文档/说明.md']);
	});

	it('returns hostile text raw; sanitizing it removes every escape character', async () => {
		const details = await (
			await open('hostile')
		).getCommit(git('hostile', 'rev-parse', 'main'));
		expect(details.author.name).toBe('Eve \x1b[31mRed\x1b[0m');
		expect(details.message).toContain('\x1b]52;c;');
		for (const text of [
			details.author.name,
			details.subject,
			details.message
		]) {
			expect(sanitizeForTerminal(text, {newlines: true})).not.toMatch(
				// eslint-disable-next-line no-control-regex -- the test looks for control characters
				/[\x00-\x09\x0b-\x1f\x7f]/
			);
		}
	});

	it('rejects anything but a full hash, and reports unknown hashes', async () => {
		const repo = await open('linear');
		await expect(repo.getCommit('HEAD')).rejects.toBeInstanceOf(
			InvalidHashError
		);
		await expect(repo.getCommit('--output=x')).rejects.toBeInstanceOf(
			InvalidHashError
		);
		await expect(repo.getCommit('a'.repeat(40))).rejects.toBeInstanceOf(
			UnknownRevisionError
		);
	});
});

describe('getDiff', () => {
	it.each(FIXTURE_NAMES.filter((n) => n !== 'empty'))(
		'%s: hunks add up to the numstat counts for every commit',
		async (name) => {
			const repo = await open(name);
			for (const commit of await collect(repo)) {
				const [details, diff] = await Promise.all([
					repo.getCommit(commit.hash),
					repo.getDiff(commit.hash)
				]);
				expect(diff.map((f) => f.newPath ?? f.oldPath)).toEqual(
					details.files.map((f) => f.path)
				);
				diff.forEach((file, i) => {
					const lines = file.hunks.flatMap((h) => h.lines);
					const change = details.files[i]!;
					expect(file.binary).toBe(change.binary);
					expect(file.status).toBe(change.status);
					if (change.binary) return;
					expect(lines.filter((l) => l.type === 'add')).toHaveLength(
						change.additions!
					);
					expect(lines.filter((l) => l.type === 'delete')).toHaveLength(
						change.deletions!
					);
				});
			}
		}
	);

	it('parses a rename with edits into one file with its hunk', async () => {
		const repo = await open('renames');
		const [file] = await repo.getDiff(subject('renames', 'Rename and edit'));
		expect(file).toMatchObject({
			status: 'renamed',
			oldPath: 'src/old-name.ts',
			newPath: 'src/new-name.ts',
			similarity: 92
		});
		expect(file!.hunks[0]!.lines.filter((l) => l.type !== 'context')).toEqual([
			{type: 'delete', content: 'old line 20', oldLine: 20, newLine: null},
			{type: 'add', content: 'changed last line', oldLine: null, newLine: 20}
		]);
	});

	it('limits the diff to the given paths', async () => {
		const repo = await open('renames');
		const root = git('renames', 'rev-list', '--max-parents=0', 'HEAD');
		const diff = await repo.getDiff(root, {paths: ['script.sh']});
		expect(diff.map((f) => f.newPath)).toEqual(['script.sh']);
		expect(diff[0]!.hunks[0]!.lines.map((l) => l.content)).toEqual([
			'#!/bin/sh',
			'echo hi'
		]);
	});

	it('treats paths literally, not as pathspec magic', async () => {
		const repo = await open('renames');
		const root = git('renames', 'rev-list', '--max-parents=0', 'HEAD');
		expect(await repo.getDiff(root, {paths: [':(glob)**']})).toEqual([]);
	});

	it('keeps escape sequences in file content raw, for the UI to sanitize', async () => {
		const repo = await open('hostile');
		const [file] = await repo.getDiff(git('hostile', 'rev-parse', 'main'));
		expect(file!.hunks[0]!.lines.map((l) => l.content)).toContain(
			'\x1b[31mred file content\x1b[0m'
		);
	});
});

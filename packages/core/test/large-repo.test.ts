// Opt-in check against a real, large repository:
//   GITDIFF_LARGE_REPO=/path/to/repo npm test
// Skipped when the variable is not set, so CI and normal runs stay fast and offline.

import {execFileSync} from 'node:child_process';
import {describe, expect, it} from 'vitest';
import {openRepository, type Commit} from '../src/index.js';
import {expectGitGraph} from './graph-check.js';

const path = process.env.GITDIFF_LARGE_REPO;
const COMMITS = 1000;
const DIFFED = 200;
const GRAPHED = 20_000;

describe.skipIf(!path)(`large repository (${path})`, () => {
	const field = (format: string) =>
		execFileSync(
			'git',
			['log', `--max-count=${COMMITS}`, `--format=${format}`],
			{
				cwd: path,
				maxBuffer: 64 * 1024 * 1024
			}
		)
			.toString('utf8')
			.replace(/\n$/, '')
			.split('\n');

	it(`parses the first ${COMMITS} commits exactly as git log prints them`, async () => {
		const repo = await openRepository(path);
		const commits: Commit[] = [];
		for await (const commit of repo.listCommits({limit: COMMITS}))
			commits.push(commit);

		expect(commits).toHaveLength(Math.min(COMMITS, field('%H').length));
		expect(commits.map((c) => c.hash)).toEqual(field('%H'));
		expect(commits.map((c) => c.parents.join(' '))).toEqual(field('%P'));
		expect(commits.map((c) => c.author.name)).toEqual(field('%an'));
		expect(commits.map((c) => c.author.email)).toEqual(field('%ae'));
		expect(commits.map((c) => String(c.author.time))).toEqual(field('%at'));
		expect(commits.map((c) => c.committer.email)).toEqual(field('%ce'));
		expect(commits.map((c) => c.subject)).toEqual(field('%s'));
	}, 60_000);

	it(`diffs of the first ${DIFFED} commits add up to git's numstat`, async () => {
		const repo = await openRepository(path);
		for await (const commit of repo.listCommits({limit: DIFFED})) {
			const [details, diff] = await Promise.all([
				repo.getCommit(commit.hash),
				repo.getDiff(commit.hash)
			]);
			expect(diff.length, commit.hash).toBe(details.files.length);
			diff.forEach((file, i) => {
				const change = details.files[i]!;
				expect(file.newPath ?? file.oldPath, commit.hash).toBe(change.path);
				if (change.binary) return;
				const lines = file.hunks.flatMap((h) => h.lines);
				expect(lines.filter((l) => l.type === 'add').length, change.path).toBe(
					change.additions
				);
				expect(
					lines.filter((l) => l.type === 'delete').length,
					change.path
				).toBe(change.deletions);
			});
		}
	}, 120_000);

	it(`draws the graph of the first ${GRAPHED} commits of all refs as git log --graph does`, async () => {
		await expectGitGraph(path!, {all: true}, ['--all'], GRAPHED);
	}, 120_000);

	it('draws the first-parent graph as git log --graph --first-parent does', async () => {
		await expectGitGraph(
			path!,
			{firstParent: true},
			['--first-parent'],
			GRAPHED
		);
	}, 120_000);
});

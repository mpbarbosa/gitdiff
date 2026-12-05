// Checks a laid-out graph against `git log --graph` on any repository. Shared by the fixture tests
// and the opt-in large-repository test.

import {execFileSync} from 'node:child_process';
import {expect} from 'vitest';
import {
	DOWN,
	GraphLayout,
	layoutGraph,
	openRepository,
	readEdges,
	type Commit,
	type LogQuery
} from '../src/index.js';

const HASH = /[0-9a-f]{40}/g;

/** What `git log --graph` shows: each commit in order with its parents (rewritten, as it draws them). */
function gitGraph(
	dir: string,
	args: string[]
): {hash: string; parents: string[]}[] {
	const out = execFileSync(
		'git',
		['log', '--graph', '--format=%x00%H %P', ...args],
		{cwd: dir, env: {...process.env, LC_ALL: 'C'}, maxBuffer: 1 << 30}
	).toString('utf8');
	return out
		.split('\n')
		.filter((line) => line.includes('\0'))
		.map((line) => {
			const [hash, ...parents] = line.split('\0')[1]!.match(HASH) ?? [];
			return {hash: hash!, parents};
		});
}

/** The edges git draws: to parents it lists, and only first parents with --first-parent. */
function gitEdges(
	graph: {hash: string; parents: string[]}[],
	firstParent: boolean
): string[] {
	const shown = new Set(graph.map((c) => c.hash));
	return graph
		.flatMap(({hash, parents}) =>
			(firstParent ? parents.slice(0, 1) : parents)
				.filter((p) => shown.has(p))
				.map((p) => `${hash} ${p}`)
		)
		.sort();
}

async function list(
	dir: string,
	query: LogQuery,
	limit?: number
): Promise<Commit[]> {
	const repo = await openRepository(dir);
	const commits: Commit[] = [];
	for await (const commit of repo.listCommits({
		order: 'topo',
		...query,
		...(limit === undefined ? {} : {limit}),
		rewriteParents: true
	})) {
		commits.push(commit);
	}
	return commits;
}

/** Lays out the commits as they stream in, then again with the shown set if any lane is left open. */
function layOut(commits: Commit[], firstParent: boolean) {
	const layout = new GraphLayout({firstParent});
	let rows = commits.map((c) => layout.push(c.hash, c.parents));
	if (layout.openLanes) {
		const shown = new Set(commits.map((c) => c.hash));
		rows = layoutGraph(commits, {firstParent, isShown: (h) => shown.has(h)});
	}
	return rows;
}

/**
 * Lists `query` in topological order, lays it out, and requires what `git log --graph` with
 * `gitArgs` shows: the same commits in the same order and the same edges, with no line left
 * running off the bottom.
 */
export async function expectGitGraph(
	dir: string,
	query: LogQuery,
	gitArgs: string[],
	limit?: number
): Promise<void> {
	const max = limit === undefined ? [] : [`--max-count=${limit}`];
	const expected = gitGraph(dir, [...max, ...gitArgs]);
	const commits = await list(dir, query, limit);
	const hashes = commits.map((c) => c.hash);
	expect(hashes).toEqual(expected.map((c) => c.hash));

	const firstParent = Boolean(query.firstParent);
	const rows = layOut(commits, firstParent);
	const edges = readEdges(rows, hashes)
		.map(([child, parent]) => `${child} ${parent}`)
		.sort();
	expect(edges).toEqual(gitEdges(expected, firstParent));
	const last = rows.at(-1);
	expect(last ? [...last.cells].some((c) => c & DOWN) : false).toBe(false);
}

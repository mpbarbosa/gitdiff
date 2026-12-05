// The graph is checked against `git log --graph` itself: the same commits in the same order, and
// the same parent edges. Edges are read back out of the laid-out rows by following each line, so
// the check also proves every row can be read only one way.

import {describe, expect, inject, it} from 'vitest';
import {
	CROSS,
	DOWN,
	layoutGraph,
	LEFT,
	NODE,
	readEdges,
	RIGHT,
	UP,
	type LogQuery
} from '../src/index.js';
import type {FixtureName} from '../../../scripts/fixtures/build.js';
import {expectGitGraph} from './graph-check.js';

const fixtures = inject('fixtures');

const cases: [
	what: string,
	fixture: FixtureName,
	query: LogQuery,
	git: string[]
][] = [
	['linear history', 'linear', {}, []],
	['merges and an octopus', 'merges', {}, []],
	['all refs, with a remote branch', 'merges', {all: true}, ['--all']],
	[
		'all refs without remotes',
		'merges',
		{all: true, hideRemotes: true},
		['--exclude=refs/remotes/*', '--all']
	],
	['first parents only', 'merges', {firstParent: true}, ['--first-parent']],
	['renames', 'renames', {}, []],
	['encodings', 'encoding', {}, []],
	['hostile names', 'hostile', {all: true}, ['--all']],
	['detached HEAD, all refs', 'detached', {all: true}, ['--all']],
	['a shallow clone', 'shallow', {}, []],
	['criss-cross merges and two roots', 'tangled', {}, []],
	['tangled, all refs', 'tangled', {all: true}, ['--all']],
	['tangled, date order', 'tangled', {order: 'date'}, ['--date-order']],
	[
		'tangled, first parents',
		'tangled',
		{firstParent: true},
		['--first-parent']
	],
	[
		'a path, with parents rewritten',
		'tangled',
		{paths: ['a.txt']},
		['--', 'a.txt']
	],
	['a path through a merge', 'tangled', {paths: ['x.txt']}, ['--', 'x.txt']],
	['a range', 'tangled', {revisions: ['x..main']}, ['x..main']],
	['an exclusion', 'tangled', {revisions: ['main', '^old']}, ['main', '^old']],
	[
		'a date cut-off',
		'tangled',
		{since: '2024-01-01 00:09:00 +0000'},
		['--since=2024-01-01 00:09:00 +0000']
	]
];

describe('the graph matches git log --graph', () => {
	it.each(cases)('%s', async (_what, fixture, query, git) => {
		await expectGitGraph(fixtures[fixture], query, git);
	});
});

describe('GraphLayout', () => {
	const draw = (rows: ReturnType<typeof layoutGraph>) =>
		rows.map((row) =>
			[...row.cells]
				.map((c) =>
					c & NODE
						? 'o'
						: c & CROSS
							? '|'
							: c === (UP | DOWN)
								? '|'
								: c === 0
									? ' '
									: c & (LEFT | RIGHT)
										? '+'
										: '?'
				)
				.join('')
				.trimEnd()
		);

	it('keeps lanes in place and joins branches where they fork', () => {
		const rows = layoutGraph([
			{hash: 'm', parents: ['a', 'b']},
			{hash: 'b', parents: ['c']},
			{hash: 'a', parents: ['c']},
			{hash: 'c', parents: []}
		]);
		expect(draw(rows)).toEqual(['o+', '|o', 'o|', 'o+']);
		expect(rows.map((r) => r.column)).toEqual([0, 1, 0, 0]);
		// The fork point ends the second lane with a corner from above.
		expect(rows[3]!.cells[1]).toBe(UP | LEFT);
	});

	it('marks a lane that passes behind a horizontal line as crossing', () => {
		// p is in column 0 and merges s, which gets column 2: its line passes q's lane in column 1.
		const hashes = ['t', 'u', 'p', 'q', 'r', 's'];
		const rows = layoutGraph([
			{hash: 't', parents: ['p']},
			{hash: 'u', parents: ['q']},
			{hash: 'p', parents: ['r', 's']},
			{hash: 'q', parents: []},
			{hash: 'r', parents: []},
			{hash: 's', parents: []}
		]);
		expect(rows[2]!.cells[1]).toBe(UP | DOWN | LEFT | RIGHT | CROSS);
		expect(rows[2]!.cells[2]).toBe(DOWN | LEFT);
		expect(readEdges(rows, hashes)).toEqual([
			['t', 'p'],
			['u', 'q'],
			['p', 'r'],
			['p', 's']
		]);
	});

	it('gives a first parent its child’s colour and a new branch the next one', () => {
		const rows = layoutGraph([
			{hash: 'm', parents: ['a', 'b']},
			{hash: 'b', parents: ['c']},
			{hash: 'a', parents: ['c']},
			{hash: 'c', parents: []}
		]);
		expect(rows[0]!.colors[0]).toBe(0);
		expect(rows[0]!.colors[1]).toBe(1);
		expect(rows[1]!.colors[1]).toBe(1);
		expect(rows[2]!.colors[0]).toBe(0);
	});

	it('drops edges to parents that are not shown', () => {
		const rows = layoutGraph(
			[
				{hash: 'a', parents: ['b', 'gone']},
				{hash: 'b', parents: ['gone']}
			],
			{isShown: (h) => h !== 'gone'}
		);
		expect(readEdges(rows, ['a', 'b'])).toEqual([['a', 'b']]);
		expect(rows[1]!.cells[0]! & DOWN).toBe(0);
	});
});

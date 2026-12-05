// Every filter is checked the same way: list commits with a query, run the equivalent `git log`
// on the same fixture, and require the same hashes in the same order.

import {execFileSync} from 'node:child_process';
import {describe, expect, inject, it} from 'vitest';
import {
	InvalidQueryError,
	logArgs,
	openRepository,
	UnknownRevisionError,
	type LogQuery
} from '../src/index.js';
import type {FixtureName} from '../../../scripts/fixtures/build.js';

const fixtures = inject('fixtures');

function gitLog(name: FixtureName, args: string[]): string[] {
	const out = execFileSync('git', ['log', '--format=%H', ...args], {
		cwd: fixtures[name],
		env: {...process.env, LC_ALL: 'C'}
	}).toString('utf8');
	return out.split('\n').filter(Boolean);
}

async function list(name: FixtureName, query: LogQuery): Promise<string[]> {
	const repo = await openRepository(fixtures[name]);
	const hashes: string[] = [];
	for await (const commit of repo.listCommits(query)) hashes.push(commit.hash);
	return hashes;
}

// Fixture commits are one minute apart from 2024-01-01 00:00 UTC.
const at = (minute: number) =>
	`2024-01-01 00:${String(minute).padStart(2, '0')}:00 +0000`;

const cases: [
	what: string,
	fixture: FixtureName,
	query: LogQuery,
	git: string[],
	count: number
][] = [
	['author', 'linear', {author: 'José'}, ['--author=José'], 1],
	[
		'author by email',
		'linear',
		{author: 'ana@example'},
		['--author=ana@example'],
		4
	],
	[
		'author, ignoring case',
		'linear',
		{author: 'ANA LIMA', ignoreCase: true},
		['--author=ANA LIMA', '-i'],
		4
	],
	['message', 'linear', {grep: 'commit$'}, ['--grep=commit$'], 2],
	['since', 'linear', {since: at(2)}, [`--since=${at(2)}`], 3],
	['until', 'linear', {until: at(1)}, [`--until=${at(1)}`], 2],
	[
		'date range',
		'linear',
		{since: at(1), until: at(3)},
		[`--since=${at(1)}`, `--until=${at(3)}`],
		3
	],
	['-S string', 'linear', {pickaxe: 'hello'}, ['-Shello'], 1],
	[
		'-G regex',
		'linear',
		{pickaxeRegex: 'console\\.log'},
		['-Gconsole\\.log'],
		2
	],
	['path', 'linear', {paths: ['src/main.ts']}, ['--', 'src/main.ts'], 2],
	[
		'directory with wide characters',
		'linear',
		{paths: ['文档']},
		['--', '文档'],
		1
	],
	[
		'binary path',
		'renames',
		{paths: ['assets/logo.png']},
		['--', 'assets/logo.png'],
		3
	],
	[
		'path without --follow stops at the rename',
		'renames',
		{paths: ['src/new-name.ts']},
		['--', 'src/new-name.ts'],
		1
	],
	[
		'--follow across a rename',
		'renames',
		{paths: ['src/new-name.ts'], follow: true},
		['--follow', '--', 'src/new-name.ts'],
		2
	],
	['a branch', 'merges', {revisions: ['feature']}, ['feature'], 3],
	[
		'several revisions',
		'merges',
		{revisions: ['octo-a', 'octo-b']},
		['octo-a', 'octo-b'],
		7
	],
	[
		'an exclusion',
		'merges',
		{revisions: ['main', '^feature']},
		['main', '^feature'],
		6
	],
	['a range', 'merges', {revisions: ['feature..main']}, ['feature..main'], 6],
	[
		'a symmetric range',
		'merges',
		{revisions: ['feature...octo-a']},
		['feature...octo-a'],
		3
	],
	[
		'a path through merges',
		'merges',
		{paths: ['feature.txt']},
		['--', 'feature.txt'],
		2
	],
	['all refs', 'detached', {all: true}, ['--all'], 3],
	[
		'all refs and a filter',
		'merges',
		{all: true, grep: '^Add'},
		['--all', '--grep=^Add'],
		3
	],
	['first parents only', 'tangled', {firstParent: true}, ['--first-parent'], 9],
	['topological order', 'tangled', {order: 'topo'}, ['--topo-order'], 15],
	[
		'date order',
		'tangled',
		{order: 'date', all: true},
		['--date-order', '--all'],
		15
	],
	[
		'all refs without remote branches',
		'merges',
		{all: true, hideRemotes: true},
		['--exclude=refs/remotes/*', '--all'],
		9
	],
	[
		'combined filters',
		'renames',
		{author: 'Ana', since: at(1), paths: ['src']},
		['--author=Ana', `--since=${at(1)}`, '--', 'src'],
		1
	]
];

describe('listCommits filters match git log', () => {
	it.each(cases)('%s', async (_what, fixture, query, git, count) => {
		const expected = gitLog(fixture, git);
		expect(expected).toHaveLength(count);
		expect(await list(fixture, query)).toEqual(expected);
	});

	it('lists nothing, without an error, for all refs of an empty repository', async () => {
		expect(await list('empty', {all: true})).toEqual([]);
	});
});

describe('listCommits query errors', () => {
	it('reports an invalid regular expression', async () => {
		const error = await list('linear', {grep: '['}).catch((e: unknown) => e);
		expect(error).toBeInstanceOf(InvalidQueryError);
		expect((error as Error).message).toMatch(/regular expression.*\[/i);
	});

	it('reports --follow without exactly one path', async () => {
		await expect(list('linear', {follow: true})).rejects.toBeInstanceOf(
			InvalidQueryError
		);
		await expect(
			list('linear', {follow: true, paths: ['a', 'b']})
		).rejects.toBeInstanceOf(InvalidQueryError);
	});

	it('names the unknown revision inside a range', async () => {
		const error = await list('merges', {
			revisions: ['main', 'nope..main']
		}).catch((e) => e);
		expect(error).toBeInstanceOf(UnknownRevisionError);
		expect(error.revision).toBe('nope..main');
	});
});

describe('logArgs', () => {
	it('keeps each value attached to its option, so values cannot become options', () => {
		const {options} = logArgs({
			author: '--output=x',
			grep: '-p',
			pickaxe: '--all'
		});
		expect(options).toEqual(['--author=--output=x', '--grep=-p', '-S--all']);
	});

	it('treats empty strings as unset and defaults to HEAD', () => {
		expect(logArgs({author: '', paths: ['', 'src'], revisions: ['']})).toEqual({
			options: [],
			revisions: ['HEAD'],
			paths: ['src']
		});
		expect(logArgs({all: true}).revisions).toEqual([]);
	});
});

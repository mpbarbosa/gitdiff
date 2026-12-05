import type {Commit, Head, Ref} from '@gitdiff/core';
import type {Key} from 'ink';
import {describe, expect, it} from 'vitest';
import {editLine} from '../src/input.js';
import {
	describeQuery,
	refChoices,
	withoutFilters,
	withRevisions
} from '../src/query.js';
import {findMatch} from '../src/search.js';

const noKey = {} as Key;
const key = (k: Partial<Key>) => k as Key;

describe('editLine', () => {
	const edit = (value: string, submit = false) => ({value, submit});

	it('appends typed text and strips control characters from pastes', () => {
		expect(editLine('ab', 'c', noKey)).toEqual(edit('abc'));
		expect(editLine('', 'two\nlines\x1b', noKey)).toEqual(edit('twolines'));
	});

	it('deletes a whole grapheme and clears with Ctrl+U', () => {
		expect(editLine('a👩‍💻', '', key({backspace: true}))).toEqual(edit('a'));
		expect(editLine('abc', 'u', key({ctrl: true}))).toEqual(edit(''));
	});

	it('submits on Enter, and on text that arrived together with its Enter', () => {
		expect(editLine('a', '\r', key({return: true}))).toEqual(edit('a', true));
		expect(editLine('v', '0.2\r', noKey)).toEqual(edit('v0.2', true));
		expect(editLine('v', 'a\rb', noKey)).toEqual(edit('vab'));
	});

	it('ignores navigation keys', () => {
		expect(editLine('a', '', key({upArrow: true}))).toBeNull();
		expect(editLine('a', '', key({tab: true}))).toBeNull();
	});
});

const commit = (
	subject: string,
	author = 'Ana',
	hash = 'a'.repeat(40)
): Commit => ({
	hash,
	parents: [],
	author: {name: author, email: `${author.toLowerCase()}@x`, time: 0},
	committer: {name: author, email: '', time: 0},
	subject
});

describe('findMatch', () => {
	const commits = [
		commit('fix: a'),
		commit('feat: b'),
		commit('fix: c'),
		commit('docs', 'Bo')
	];
	const none = () => [];

	it('finds the next match after the selection and wraps around', () => {
		expect(findMatch(commits, none, 'fix', 0, 1)).toBe(2);
		expect(findMatch(commits, none, 'fix', 2, 1)).toBe(0);
		expect(findMatch(commits, none, 'fix', 0, -1)).toBe(2);
	});

	it('matches author, hash prefix and ref names, ignoring case', () => {
		expect(findMatch(commits, none, 'BO', 0, 1)).toBe(3);
		expect(findMatch(commits, none, 'aaaaaaa', 0, 1)).toBe(1);
		const refs = [{shortName: 'release-1'} as Ref];
		expect(
			findMatch([commit('x'), commit('y')], () => refs, 'RELEASE', 0, 1)
		).toBe(1);
	});

	it('returns -1 when nothing matches', () => {
		expect(findMatch(commits, none, 'zzz', 0, 1)).toBe(-1);
	});
});

describe('describeQuery', () => {
	it('summarises revisions and filters', () => {
		expect(describeQuery({})).toBe('HEAD');
		expect(
			describeQuery({
				revisions: ['refs/heads/main'],
				author: 'ana',
				paths: ['src/'],
				follow: false
			})
		).toBe('main · author:ana · -- src/');
		expect(describeQuery({all: true, grep: 'fix', ignoreCase: true})).toBe(
			'all refs · grep:fix · ignore case'
		);
	});

	it('keeps filters when the revisions change, and revisions when filters are cleared', () => {
		const query = {revisions: ['main'], author: 'ana', paths: ['src']};
		expect(withRevisions(query, {all: true})).toEqual({
			author: 'ana',
			paths: ['src'],
			all: true
		});
		expect(withoutFilters(query)).toEqual({revisions: ['main']});
	});

	it('names view settings, and keeps them when filters are cleared', () => {
		const query = {
			all: true,
			author: 'ana',
			order: 'date',
			firstParent: true,
			hideRemotes: true
		} as const;
		expect(describeQuery(query)).toBe(
			'all refs · author:ana · first parents · date order · no remotes'
		);
		expect(describeQuery({order: 'topo'})).toBe('HEAD');
		expect(withoutFilters(query)).toEqual({
			all: true,
			order: 'date',
			firstParent: true,
			hideRemotes: true
		});
	});
});

describe('refChoices', () => {
	const ref = (
		name: string,
		kind: Ref['kind'],
		extra: Partial<Ref> = {}
	): Ref => ({
		name,
		shortName: name.replace(/^refs\/(heads|tags|remotes)\//, ''),
		kind,
		target: 'c',
		commit: 'c',
		...extra
	});
	const head: Head = {type: 'branch', ref: 'refs/heads/main', commit: 'c'};

	it('offers HEAD and all refs first, then branches, tags and remotes by name', () => {
		const choices = refChoices(
			[
				ref('refs/remotes/origin/main', 'remote'),
				ref('refs/remotes/origin/HEAD', 'remote', {
					symref: 'refs/remotes/origin/main'
				}),
				ref('refs/tags/v1', 'tag'),
				ref('refs/heads/topic', 'branch'),
				ref('refs/heads/main', 'branch')
			],
			head
		);
		expect(choices.map((c) => c.label)).toEqual([
			'HEAD',
			'All refs',
			'main',
			'topic',
			'v1',
			'origin/main'
		]);
		expect(choices[0]!.detail).toBe('current branch, main');
		expect(choices[4]!.choice).toEqual({revisions: ['refs/tags/v1']});
	});
});

import type {Commit, Head, Ref} from '@gitdiff/core';
import {describe, expect, it} from 'vitest';
import {badges, commitRow} from '../src/rows.js';
import {layoutRow} from '../src/text.js';

const ref = (name: string, kind: Ref['kind']): Ref => ({
	name,
	shortName: name.replace(/^refs\/(heads|tags|remotes)\//, ''),
	kind,
	target: 'c',
	commit: 'c'
});
const head: Head = {type: 'branch', ref: 'refs/heads/topic', commit: 'c'};

describe('badges', () => {
	it("puts HEAD's branch first, then branches, tags and remotes", () => {
		const refs = [
			ref('refs/remotes/origin/main', 'remote'),
			ref('refs/tags/v1', 'tag'),
			ref('refs/heads/main', 'branch'),
			ref('refs/heads/topic', 'branch')
		];
		const text = badges('c', refs, head, Infinity)
			.map((s) => s.text)
			.join('');
		expect(text).toBe('[HEAD → topic] [main] <v1> [origin/main] ');
	});

	it('keeps the first badges and counts the rest when space runs out', () => {
		const refs = [
			ref('refs/heads/main', 'branch'),
			ref('refs/heads/topic', 'branch')
		];
		const text = badges('c', refs, head, 16)
			.map((s) => s.text)
			.join('');
		expect(text).toBe('[HEAD → topic] +1 ');
	});
});

describe('commitRow', () => {
	it('leaves a space after a truncated author', () => {
		const commit: Commit = {
			hash: 'a'.repeat(40),
			parents: [],
			author: {name: 'A very long author name indeed', email: '', time: 0},
			committer: {name: '', email: '', time: 0},
			subject: 'Subject'
		};
		const text = layoutRow(commitRow(commit, [], null, 80, 0), 80)
			.map((s) => s.text)
			.join('');
		expect(text).toMatch(/^aaaaaaa now {2}A very long… Subject\s*$/);
	});
});

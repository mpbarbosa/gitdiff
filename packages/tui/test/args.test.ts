import {describe, expect, it} from 'vitest';
import {parseArgs} from '../src/args.js';

describe('parseArgs', () => {
	it('defaults to HEAD in the current directory', () => {
		expect(parseArgs([])).toEqual({kind: 'view', path: '.', query: {}});
	});

	it('reads the example from the roadmap', () => {
		expect(parseArgs(['--author=ana', 'main', '--', 'src/'])).toEqual({
			kind: 'view',
			path: '.',
			query: {author: 'ana', revisions: ['main'], paths: ['src/']}
		});
	});

	it('takes values attached or as the next argument, like git', () => {
		const attached = parseArgs([
			'--since=2024-01-01',
			'--grep=fix',
			'-Sneedle',
			'-G^x',
			'-C../repo'
		]);
		const separate = parseArgs([
			'--since',
			'2024-01-01',
			'--grep',
			'fix',
			'-S',
			'needle',
			'-G',
			'^x',
			'-C',
			'../repo'
		]);
		const expected = {
			kind: 'view',
			path: '../repo',
			query: {
				since: '2024-01-01',
				grep: 'fix',
				pickaxe: 'needle',
				pickaxeRegex: '^x'
			}
		};
		expect(attached).toEqual(expected);
		expect(separate).toEqual(expected);
	});

	it('accepts git aliases and flags', () => {
		expect(parseArgs(['--after=a', '--before=b', '-i', '--all'])).toMatchObject(
			{
				query: {since: 'a', until: 'b', ignoreCase: true, all: true}
			}
		);
	});

	it('reads the graph options', () => {
		expect(parseArgs(['--first-parent', '--date-order'])).toEqual({
			kind: 'view',
			path: '.',
			query: {firstParent: true, order: 'date'}
		});
		expect(parseArgs(['--topo-order'])).toMatchObject({
			query: {order: 'topo'}
		});
		expect(parseArgs(['--ascii'])).toMatchObject({ascii: true});
		expect(parseArgs([])).not.toHaveProperty('ascii');
	});

	it('reads several revisions, ranges and exclusions', () => {
		expect(parseArgs(['main', '^old', 'a..b'])).toMatchObject({
			query: {revisions: ['main', '^old', 'a..b']}
		});
	});

	it('treats everything after --end-of-options as revisions, and after -- as paths', () => {
		expect(parseArgs(['--end-of-options', '-x', '--', '--all'])).toMatchObject({
			query: {revisions: ['-x'], paths: ['--all']}
		});
	});

	it('requires exactly one path for --follow', () => {
		expect(parseArgs(['--follow', '--', 'a'])).toMatchObject({
			query: {follow: true, paths: ['a']}
		});
		expect(parseArgs(['--follow'])).toMatchObject({kind: 'error'});
	});

	it('reads help and version', () => {
		expect(parseArgs(['-h'])).toEqual({kind: 'help'});
		expect(parseArgs(['--version'])).toEqual({kind: 'version'});
	});

	it('rejects unknown options and options missing their value', () => {
		expect(parseArgs(['--oneline'])).toEqual({
			kind: 'error',
			message: 'Unknown option: --oneline'
		});
		expect(parseArgs(['--author'])).toEqual({
			kind: 'error',
			message: '--author needs a value'
		});
		expect(parseArgs(['-C'])).toMatchObject({kind: 'error'});
	});

	it('compares two revisions, listing the commits between them', () => {
		expect(parseArgs(['--compare', 'main..topic', '--', 'src/'])).toEqual({
			kind: 'view',
			path: '.',
			query: {revisions: ['main..topic'], paths: ['src/']},
			compare: {from: 'main', to: 'topic', mergeBase: false}
		});
		expect(parseArgs(['--compare=v1...'])).toMatchObject({
			query: {revisions: ['v1...']},
			compare: {from: 'v1', to: 'HEAD', mergeBase: true}
		});
	});

	it('wants a range for --compare, and no other revisions', () => {
		expect(parseArgs(['--compare=main'])).toEqual({
			kind: 'error',
			message: '--compare needs A..B or A...B'
		});
		expect(parseArgs(['--compare=a..b', 'c'])).toEqual({
			kind: 'error',
			message: '--compare cannot be combined with other revisions'
		});
	});
});

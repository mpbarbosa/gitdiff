import {describe, expect, it} from 'vitest';
import {parseArgs} from '../src/args.js';

describe('parseArgs', () => {
	it('defaults to the current directory', () => {
		expect(parseArgs([])).toEqual({kind: 'view', path: '.'});
		expect(parseArgs(['../repo'])).toEqual({kind: 'view', path: '../repo'});
	});

	it('reads help and version', () => {
		expect(parseArgs(['-h'])).toEqual({kind: 'help'});
		expect(parseArgs(['--version'])).toEqual({kind: 'version'});
	});

	it('rejects unknown options and extra arguments', () => {
		expect(parseArgs(['--author=x'])).toMatchObject({kind: 'error'});
		expect(parseArgs(['a', 'b'])).toMatchObject({kind: 'error'});
	});

	it('takes a path that starts with a dash after --', () => {
		expect(parseArgs(['--', '-repo'])).toEqual({kind: 'view', path: '-repo'});
	});
});

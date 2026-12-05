import {readFileSync} from 'node:fs';
import type {Key} from 'ink';
import {describe, expect, it, vi} from 'vitest';
import {
	BINDINGS,
	bindingFor,
	lookup,
	parseKey,
	worksIn,
	type Binding,
	type KeyContext,
	type Pane
} from '../src/keys.js';

const README = new URL('../../../README.md', import.meta.url);

/** Ink's description of a key press, with nothing held or pressed but `pressed`. */
function key(pressed: Partial<Key> = {}): Key {
	return {
		upArrow: false,
		downArrow: false,
		leftArrow: false,
		rightArrow: false,
		pageDown: false,
		pageUp: false,
		home: false,
		end: false,
		return: false,
		escape: false,
		ctrl: false,
		shift: false,
		tab: false,
		backspace: false,
		delete: false,
		meta: false,
		super: false,
		hyper: false,
		capsLock: false,
		numLock: false,
		...pressed
	};
}

/** The cells of the README's key table, one array per row. */
function readmeKeyTable(): string[][] {
	const lines = readFileSync(README, 'utf8').split('\n');
	const header = lines.findIndex(
		(line) => line.startsWith('| Key') && line.includes('In the commit list')
	);
	expect(header, 'the key table in README.md').toBeGreaterThan(-1);
	const rows = [];
	// Skip the header and the |---| line under it.
	for (const line of lines.slice(header + 2)) {
		if (!line.startsWith('|')) break;
		rows.push(
			line
				.slice(1, -1)
				.split('|')
				.map((cell) => cell.trim())
		);
	}
	return rows;
}

/** The README row a binding should have. */
function readmeRow(binding: Binding): string[] {
	return [
		binding.keys.map((k) => `\`${k}\``).join(' / '),
		binding.list ?? '',
		binding.detail ?? ''
	];
}

describe('key bindings', () => {
	it('match the key table in README.md, row for row', () => {
		expect(readmeKeyTable()).toEqual(BINDINGS.map(readmeRow));
	});

	it('give each key at most one action per pane', () => {
		for (const pane of ['list', 'detail'] as Pane[]) {
			const names = BINDINGS.filter((b) => worksIn(b, pane)).flatMap(
				(b) => b.keys
			);
			const repeated = names.filter((n, i) => names.indexOf(n) !== i);
			expect(repeated, `keys bound twice in the ${pane} pane`).toEqual([]);
		}
	});

	it('have help text and work in at least one pane', () => {
		for (const binding of BINDINGS) {
			expect(binding.help, binding.keys.join()).not.toBe('');
			expect(
				worksIn(binding, 'list') || worksIn(binding, 'detail'),
				binding.keys.join()
			).toBe(true);
		}
	});

	it('rejects a key name it cannot match', () => {
		expect(() => parseKey('PageDown')).toThrow(/Unknown key name/);
		expect(() => parseKey('Ctrl+')).toThrow(/Unknown key name/);
	});

	it('finds the binding for a key press', () => {
		const keysOf = (input: string, pressed: Partial<Key>, pane: Pane) =>
			bindingFor(input, key(pressed), pane)?.keys;
		expect(keysOf('j', {}, 'list')).toContain('j');
		expect(keysOf('', {downArrow: true}, 'detail')).toContain('↓');
		expect(keysOf(' ', {}, 'detail')).toContain('Space');
		expect(keysOf('f', {}, 'list')).toEqual(['f']);
		expect(keysOf('', {return: true}, 'list')).toEqual(['Enter']);
		// Keys that do nothing in a pane.
		expect(keysOf('', {return: true}, 'detail')).toBeUndefined();
		expect(keysOf('n', {}, 'detail')).toBeUndefined();
		expect(keysOf('x', {}, 'list')).toBeUndefined();
	});

	it('quits on q from the list, and on Esc only goes back from the detail pane', () => {
		const press = (input: string, pressed: Partial<Key>, focus: Pane) => {
			const ctx = {input, focus, exit: vi.fn(), setFocus: vi.fn()};
			bindingFor(input, key(pressed), focus)?.run(ctx as unknown as KeyContext);
			return {
				exited: ctx.exit.mock.calls.length,
				focus: ctx.setFocus.mock.calls
			};
		};
		expect(press('q', {}, 'list')).toEqual({exited: 1, focus: []});
		expect(press('', {escape: true}, 'list')).toEqual({exited: 0, focus: []});
		expect(press('q', {}, 'detail')).toEqual({exited: 0, focus: [['list']]});
		expect(press('', {escape: true}, 'detail')).toEqual({
			exited: 0,
			focus: [['list']]
		});
	});

	it('prefers a Ctrl binding to the plain letter, and falls back to it', () => {
		const keysOf = (input: string) =>
			bindingFor(input, key({ctrl: true}), 'detail')?.keys;
		// Ink reports Ctrl+F as "f" with ctrl set.
		expect(keysOf('f')).toContain('Ctrl+F');
		expect(keysOf('b')).toContain('Ctrl+B');
		expect(keysOf('k')).toContain('k');
	});

	it('prefers a Ctrl binding even when the plain letter comes first', () => {
		const plain = {keys: ['f'], help: 'f', list: 'f', run: () => {}};
		const ctrl = {keys: ['Ctrl+F'], help: 'C-f', list: 'C-f', run: () => {}};
		const find = lookup([plain, ctrl]);
		expect(find('f', key({ctrl: true}), 'list')).toBe(ctrl);
		expect(find('f', key(), 'list')).toBe(plain);
	});
});

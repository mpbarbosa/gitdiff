import {execFileSync} from 'node:child_process';
import {openRepository} from '@gitdiff/core';
import {render} from 'ink-testing-library';
import stringWidth from 'string-width';
import {afterEach, describe, expect, inject, it} from 'vitest';
import {App, type AppProps} from '../src/App.js';
import type {FixtureName} from '../../../scripts/fixtures/build.js';

const fixtures = inject('fixtures');
// Fixture commits are a minute apart from 2024-01-01; a fixed clock keeps relative dates stable.
const NOW = 1_704_067_200 + 3 * 86_400;
const SGR = new RegExp(String.raw`\x1b\[[0-9;]*m`, 'g');

const keys = {
	down: '\x1b[B',
	enter: '\r',
	tab: '\t',
	pageDown: '\x1b[6~'
};

let cleanup: (() => void) | null = null;
afterEach(() => {
	cleanup?.();
	cleanup = null;
});

async function start(name: FixtureName, props: Partial<AppProps> = {}) {
	const repo = await openRepository(fixtures[name]);
	const size = props.size ?? {columns: 100, rows: 30};
	const app = render(
		<App repo={repo} size={size} now={NOW} detailDelay={0} {...props} />
	);
	cleanup = app.unmount;
	/** The current screen without colour codes, as lines. */
	const screen = () => (app.lastFrame() ?? '').replace(SGR, '');
	const waitFor = async (
		predicate: (text: string) => boolean,
		what: string
	) => {
		for (let i = 0; i < 200; i++) {
			if (predicate(screen())) return screen();
			await new Promise((r) => setTimeout(r, 10));
		}
		throw new Error(`Timed out waiting for ${what}. Screen:\n${screen()}`);
	};
	const press = async (...input: string[]) => {
		for (const key of input) {
			app.stdin.write(key);
			await new Promise((r) => setTimeout(r, 20));
		}
	};
	return {app, screen, waitFor, press, size};
}

const git = (name: FixtureName, ...args: string[]) =>
	execFileSync('git', args, {cwd: fixtures[name]}).toString('utf8').trim();

describe('App', () => {
	it('lists commits with hash, date, author, ref badges and subject', async () => {
		const {waitFor} = await start('linear');
		const text = await waitFor(
			(s) => s.includes('Initial commit'),
			'the commit list'
		);
		const head = git('linear', 'rev-parse', '--short=7', 'HEAD');
		expect(text).toContain(head);
		expect(text).toContain('José 山田 🚀');
		expect(text).toContain('[HEAD → main]');
		expect(text).toContain('<v0.1>');
		expect(text).toContain('3 days ago');
	});

	it('shows the selected commit in the detail pane', async () => {
		const {waitFor} = await start('linear');
		const text = await waitFor(
			(s) => s.includes('files changed'),
			'the detail pane'
		);
		expect(text).toContain(`commit ${git('linear', 'rev-parse', 'HEAD')}`);
		expect(text).toContain('2 files changed  +2 -0');
		expect(text).toContain(' A +1 -0  文档/说明.md');
		expect(text).toContain('+party');
	});

	it('moves the selection and follows it in the detail pane', async () => {
		const {waitFor, press} = await start('linear');
		await waitFor((s) => s.includes('files changed'), 'the first commit');
		await press('j', keys.down);
		const text = await waitFor(
			(s) => s.includes('3/5') && s.includes('0 files changed'),
			'the third commit'
		);
		expect(text).toContain('    Empty commit');
	});

	it('opens a commit with Enter, scrolls its diff, and goes back with q', async () => {
		const {waitFor, press, screen} = await start('renames', {
			size: {columns: 80, rows: 14}
		});
		await press('G');
		await waitFor((s) => s.includes('6/6'), 'the root commit');
		await waitFor((s) => s.includes('4 files changed'), 'its details');
		await press(keys.enter);
		await waitFor((s) => s.includes('q back'), 'detail focus');
		expect(screen()).toMatch(/line 1\/\d+/);
		await press(keys.pageDown);
		await waitFor((s) => /line (?!1\/)\d+\/\d+/.test(s), 'the pane to scroll');
		await press('G');
		await waitFor((s) => s.includes('+old line 20'), 'the end of the diff');
		await press('q');
		await waitFor((s) => s.includes('Enter open'), 'list focus');
	});

	it('switches focus with Tab and shows help with ?', async () => {
		const {waitFor, press} = await start('linear');
		await waitFor((s) => s.includes('Enter open'), 'the list');
		await press(keys.tab);
		await waitFor((s) => s.includes('q back'), 'detail focus');
		await press('?');
		await waitFor((s) => s.includes('gitdiff keys'), 'the help screen');
		await press('x');
		await waitFor((s) => s.includes('q back'), 'help to close');
	});

	it('loads more commits as the selection nears the end, and all of them for G', async () => {
		const {waitFor, press} = await start('merges', {
			pages: {first: 2, next: 2}
		});
		await waitFor((s) => /\d\/\d\+/.test(s), 'a partial first page');
		await press('G');
		const total = git('merges', 'rev-list', '--count', 'HEAD');
		const text = await waitFor(
			(s) => new RegExp(`\\b${total}/${total}$`, 'm').test(s),
			'the whole history'
		);
		expect(text).toContain('Base');
	});

	it.each([80, 140])(
		'keeps every line within %i columns, wide characters included',
		async (columns) => {
			const {waitFor} = await start('linear', {size: {columns, rows: 30}});
			const text = await waitFor(
				(s) => s.includes('files changed'),
				'the screen'
			);
			for (const line of text.split('\n'))
				expect(stringWidth(line)).toBeLessThanOrEqual(columns);
			expect(text).toContain('Long subject xxx');
			expect(text).toContain('…');
		}
	);

	it('draws hostile text harmlessly', async () => {
		const {waitFor} = await start('hostile');
		const text = await waitFor(
			(s) => s.includes('1 file changed'),
			'the hostile commit'
		);
		expect(text).not.toContain('\x1b');
		expect(text).not.toContain('\x07');
		expect(text).toContain(`Eve ${String.fromCodePoint(0x241b)}[31mRed`);
		expect(text).toContain('[-x]');
		expect(text).toContain('<--output=pwned>');
	});

	it('explains an empty repository', async () => {
		const {waitFor} = await start('empty');
		await waitFor(
			(s) => s.includes('This repository has no commits yet.'),
			'the message'
		);
	});

	it('marks a detached HEAD', async () => {
		const {waitFor} = await start('detached');
		// Only HEAD's history is listed, so "Three" on main is not shown.
		const text = await waitFor((s) => s.includes('[HEAD]'), 'the HEAD badge');
		expect(text).toContain('[HEAD] Two');
		expect(text).not.toContain('Three');
	});
});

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
		// Refs load separately from commits, so wait for both.
		const text = await waitFor(
			(s) => s.includes('Initial commit') && s.includes('[HEAD → main]'),
			'the commit list with its badges'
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
			(s) => new RegExp(`\\b${total}/${total}(?![+\\d])`).test(s),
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

describe('App: choosing and filtering commits', () => {
	const down = (n: number) => Array<string>(n).fill(keys.down);

	it('starts from the query given on the command line', async () => {
		const {waitFor} = await start('linear', {initialQuery: {author: 'José'}});
		const text = await waitFor((s) => s.includes('1/1'), 'the filtered list');
		expect(text).toContain('HEAD · author:José');
		expect(text).not.toContain('Initial commit');
	});

	it('shows a tag picked in the ref picker, narrowing by typing', async () => {
		const {waitFor, press} = await start('linear');
		await waitFor((s) => s.includes('Initial commit'), 'the list');
		await press('r');
		await waitFor((s) => s.includes('v0.1  tag'), 'the picker with its refs');
		await press('v0.2');
		await waitFor(
			(s) => s.includes('v0.2  tag') && !s.includes('v0.1'),
			'the picker to narrow'
		);
		await press(keys.enter);
		const text = await waitFor(
			(s) => s.includes('v0.2  1/2 '),
			'the tag history'
		);
		expect(text).toContain('Initial commit');
		expect(text).not.toContain('Empty commit');
	});

	it('says the refs are still loading rather than that none match', async () => {
		const real = await openRepository(fixtures.linear);
		const repo: AppProps['repo'] = {
			listCommits: (options) => real.listCommits(options),
			getCommit: (hash) => real.getCommit(hash),
			getDiff: (hash, path) => real.getDiff(hash, path),
			compare: (from, to, options) => real.compare(from, to, options),
			workingStatus: (paths) => real.workingStatus(paths),
			compareWorking: (from, to, options) =>
				real.compareWorking(from, to, options),
			listRefs: () => new Promise<never>(() => undefined)
		};
		const {waitFor, press} = await start('linear', {repo});
		await waitFor((s) => s.includes('Initial commit'), 'the list');
		await press('r', 'v0.2');
		const text = await waitFor(
			(s) => s.includes('Loading refs…'),
			'the loading message'
		);
		expect(text).not.toContain('No ref matches.');
	});

	it('keeps an Enter that arrives in the same chunk as the text before it', async () => {
		const {waitFor, press} = await start('linear');
		await waitFor((s) => s.includes('Initial commit'), 'the list');
		await press('r');
		await waitFor((s) => s.includes('v0.1  tag'), 'the picker with its refs');
		await press('v0.2\r');
		await waitFor((s) => s.includes('v0.2  1/2 '), 'the tag history');
		await press('/');
		await waitFor((s) => s.includes('/▏'), 'the search prompt');
		await press('Initial\r');
		await waitFor((s) => s.includes('2/2'), 'the match selected');
	});

	it('shows all refs, including commits HEAD cannot reach', async () => {
		const {waitFor, press} = await start('detached');
		await waitFor((s) => s.includes('[HEAD] Two'), 'the list');
		await press('r', keys.down, keys.enter);
		const text = await waitFor((s) => s.includes('Three'), 'all refs');
		expect(text).toContain('all refs');
	});

	it('applies filters from the form, and clears them with F', async () => {
		const {waitFor, press} = await start('linear');
		await waitFor((s) => s.includes('1/5'), 'the list');
		await press('f');
		await waitFor((s) => s.includes('Filter commits'), 'the form');
		await press('José', keys.enter);
		await waitFor(
			(s) => s.includes('1/1') && s.includes('author:José'),
			'the filtered list'
		);
		await press('F');
		await waitFor(
			(s) => s.includes('1/5') && !s.includes('author:'),
			'the full list'
		);
	});

	it('filters by path from the form', async () => {
		const {waitFor, press} = await start('renames');
		await waitFor((s) => s.includes('1/6'), 'the list');
		await press('f', ...down(4), 'assets/logo.png', keys.enter);
		await waitFor(
			(s) => s.includes('1/3') && s.includes('-- assets/logo.png'),
			'the path history'
		);
	});

	it('follows a file across its rename', async () => {
		const {waitFor, press} = await start('renames');
		await waitFor((s) => s.includes('1/6'), 'the list');
		// Path, then down to "Follow renames" and toggle it.
		await press(
			'f',
			...down(4),
			'src/new-name.ts',
			...down(4),
			' ',
			keys.enter
		);
		const text = await waitFor(
			(s) => s.includes('1/2 '),
			'the followed history'
		);
		expect(text).toContain('follow -- src/new-name.ts');
		expect(text).toContain('Add files');
	});

	it('refuses to follow renames without a path', async () => {
		const {waitFor, press} = await start('linear');
		await waitFor((s) => s.includes('1/5'), 'the list');
		await press('f', ...down(8), ' ', keys.enter);
		await waitFor(
			(s) => s.includes('Following renames needs exactly one path.'),
			'the problem'
		);
	});

	it('says when nothing matches, and how to get back', async () => {
		const {waitFor} = await start('linear', {initialQuery: {author: 'nobody'}});
		await waitFor(
			(s) => s.includes('No commits match these filters.'),
			'the message'
		);
	});

	it('reports an invalid regular expression', async () => {
		const {waitFor} = await start('linear', {initialQuery: {grep: '['}});
		await waitFor((s) => /Invalid regular expression/i.test(s), 'the error');
	});

	it('searches the loaded commits with / and moves between matches with n and N', async () => {
		const {waitFor, press} = await start('linear');
		await waitFor((s) => s.includes('1/5'), 'the list');
		await press('/', 'commit', keys.enter);
		await waitFor((s) => s.includes('3/5'), 'the first match (Empty commit)');
		await press('n');
		await waitFor((s) => s.includes('5/5'), 'the next match (Initial commit)');
		await press('n');
		await waitFor((s) => s.includes('3/5'), 'wrapping around');
		await press('N');
		await waitFor((s) => s.includes('5/5'), 'the previous match');
		await press('/', 'zzz', keys.enter);
		await waitFor(
			(s) => s.includes('Not found in the 5 loaded commits: zzz'),
			'the notice'
		);
	});
});

describe('App: the commit graph', () => {
	/** The list rows: everything above the divider under the commit list. */
	const listOf = (screen: string) => screen.split('\n──')[0]!.split('\n');
	const rowOf = (screen: string, subject: string) =>
		listOf(screen).find((line) => line.includes(subject)) ?? '';

	it('draws merges, branches and where they fork', async () => {
		const {waitFor} = await start('merges');
		const text = await waitFor(
			(s) => s.includes('Base') && s.includes('[HEAD → main]'),
			'the merges history'
		);
		expect(rowOf(text, 'Octopus merge')).toContain('●─┬─┬─╮ [HEAD → main]');
		expect(rowOf(text, 'Add octo-c')).toContain('│ │ │ ●');
		expect(rowOf(text, "Merge branch 'feature'")).toContain('●─┼─┴─╯');
		expect(rowOf(text, 'Feature: second')).toContain('│ ●');
		expect(rowOf(text, 'Base')).toContain('●─╯');
	});

	it('draws with ASCII when asked to', async () => {
		const {waitFor} = await start('merges', {charset: 'ascii'});
		const text = await waitFor((s) => s.includes('Base'), 'the history');
		expect(rowOf(text, 'Octopus merge')).toContain('*-.-.-.');
		expect(rowOf(text, 'Base')).toContain("*-'");
		expect(listOf(text).join('\n')).not.toMatch(/[●│─╮╯]/);
	});

	it('shows first parents only with p, and every parent again', async () => {
		const {waitFor, press} = await start('merges');
		await waitFor((s) => s.includes('Base'), 'the history');
		await press('p');
		let text = await waitFor(
			(s) => s.includes('Base') && !s.includes('Add octo-a'),
			'the first-parent history'
		);
		expect(text).toContain('Showing first parents only');
		expect(rowOf(text, 'Octopus merge')).not.toContain('┬');
		expect(listOf(text).filter((line) => line.includes('●'))).toHaveLength(4);
		await press('p');
		text = await waitFor((s) => s.includes('Add octo-a'), 'every parent');
		expect(text).toContain('Showing every parent');
	});

	it('switches to date order with o', async () => {
		const {waitFor, press} = await start('merges');
		let text = await waitFor((s) => s.includes('Base'), 'the history');
		const order = (screen: string) =>
			['Feature: second', 'Main moves on'].map((subject) =>
				listOf(screen).findIndex((line) => line.includes(subject))
			);
		// Topological order keeps the feature branch together, before main's own commit.
		const [feature, main] = order(text);
		expect(feature).toBeLessThan(main!);
		await press('o');
		text = await waitFor(
			(s) => s.includes('Date order') && s.includes('Base'),
			'the history in date order'
		);
		const [feature2, main2] = order(text);
		expect(main2).toBeLessThan(feature2!);
	});

	it('hides remote branches and their commits with R', async () => {
		const {waitFor, press} = await start('merges', {
			initialQuery: {all: true}
		});
		await waitFor((s) => s.includes('[origin/review]'), 'the remote branch');
		await press('R');
		await waitFor(
			(s) =>
				s.includes('Hiding remote branches') &&
				s.includes('Octopus merge') &&
				!s.includes('Review: tidy'),
			'the history without remotes'
		);
		// The status bar names the setting once the notice gives way.
		await press('j');
		const text = await waitFor(
			(s) => s.includes('no remotes'),
			'the status bar'
		);
		expect(text).not.toContain('[origin/review]');
	});

	it('keeps view settings when filters are applied from the form', async () => {
		const {waitFor, press} = await start('merges', {
			initialQuery: {firstParent: true, order: 'date'}
		});
		await waitFor((s) => s.includes('first parents · date order'), 'the view');
		await press('f');
		await waitFor((s) => s.includes('Filter commits'), 'the form');
		await press('Ana', keys.enter);
		await waitFor(
			(s) => s.includes('author:Ana · first parents · date order'),
			'the filter added to the same view'
		);
	});

	it('draws no graph for filters that skip the commits in between', async () => {
		const {waitFor} = await start('merges', {
			initialQuery: {grep: '^Add'}
		});
		const text = await waitFor((s) => s.includes('Add octo-a'), 'the matches');
		expect(listOf(text).join('\n')).not.toMatch(/[●│]/);
	});

	it('leaves no line hanging below a range', async () => {
		const {waitFor} = await start('tangled', {
			initialQuery: {revisions: ['x..main']}
		});
		// Lines to parents outside the range are only dropped once the whole range is listed.
		const text = await waitFor(
			(s) => s.includes(' A4') && /1\/9(?![+\d])/.test(s),
			'the whole range'
		);
		const rows = listOf(text).filter((line) => line.includes('●'));
		// A4's parent and Y2's parents are outside the range: no line leads to them.
		expect(rows.at(-1)).toContain('A4');
		expect(rows.at(-1)).not.toMatch(/[│╮╭]/);
		expect(rowOf(text, 'Y2: merge X1')).not.toMatch(/[╮┬]/);
	});
});

describe('App diffs', () => {
	const tall = {columns: 100, rows: 90};

	/** Opens "Edit words, whitespace and a binary", the second commit on main. */
	async function openEdits(props: Partial<AppProps> = {}) {
		const app = await start('diffs', {size: tall, ...props});
		await app.waitFor((s) => s.includes('Rename the config'), 'the list');
		await app.press('j');
		await app.waitFor((s) => s.includes('src/app.ts'), 'the diff');
		return app;
	}

	it('ignores whitespace changes on w, and shows them again', async () => {
		const {waitFor, press} = await openEdits();
		await waitFor((s) => s.includes('-    return target.upper()'), 'build.py');
		await press('w');
		await waitFor(
			(s) => s.includes('Ignoring whitespace changes'),
			'the notice'
		);
		const text = await waitFor(
			(s) => s.includes('src/app.ts') && !s.includes('tools/build.py'),
			'the commit without build.py, whose only change was whitespace'
		);
		// The rest of the commit is still there.
		expect(text).toContain('+    throw new Error(`no paths under ${root}`);');
		await press('j', 'k');
		await waitFor((s) => s.includes('ignoring whitespace'), 'the status');
		await press('w');
		await waitFor(
			(s) => s.includes('-    return target.upper()'),
			'build.py again'
		);
	});

	it('collapses a large diff until e', async () => {
		const {waitFor, press} = await openEdits();
		await waitFor(
			(s) =>
				s.includes(
					'Large diff collapsed: 1,200 changed lines. Press e to expand.'
				),
			'the collapsed note'
		);
		await press('e');
		await waitFor(
			(s) => s.includes('-row line 1') && !s.includes('Large diff collapsed'),
			'big.txt in full'
		);
	});

	it('summarises the binary file by size', async () => {
		const {waitFor} = await openEdits();
		await waitFor(
			(s) => s.includes('Binary file: 1000 B → 1.5 KiB (+500 B)'),
			'the binary summary'
		);
	});

	it('shows whole files on a, the old file beside the new one', async () => {
		const {waitFor, press} = await openEdits({size: {columns: 170, rows: 200}});
		// Only the changes: three lines around them, so src/app.ts starts at line 2.
		const changes = await waitFor(
			(s) => s.includes('@@ -2,13 +2,14 @@'),
			'the changes in src/app.ts'
		);
		const firstLine = /^ *1 +import \{join\}.*│ *1 +import \{join\}/m;
		expect(changes).not.toMatch(firstLine);
		await press('a');
		await waitFor((s) => s.includes('Showing whole files'), 'the notice');
		const whole = await waitFor(
			(s) => s.includes('@@ -1,14 +1,15 @@'),
			'the whole of src/app.ts'
		);
		// Line 1 of the old file beside line 1 of the new, and the changes still paired.
		expect(whole).toMatch(firstLine);
		expect(whole).toMatch(/\d+ -.*Hello.*│ *\d+ \+.*Hi/);
		await press('j', 'k');
		await waitFor((s) => s.includes('whole files'), 'the status');
		await press('a');
		await waitFor((s) => s.includes('@@ -2,13 +2,14 @@'), 'only the changes');
	});

	it('jumps to the next and previous change on ] and [', async () => {
		const {waitFor, press, screen} = await openEdits({
			size: {columns: 100, rows: 30}
		});
		/** The detail pane: the rows under the divider, without the status bar. */
		const detail = () => {
			const lines = screen().split('\n');
			const divider = lines.findIndex((l) => l.startsWith('── '));
			return lines.slice(divider + 1, -1);
		};
		await press(']');
		const first = await waitFor(
			(s) => /Change 1 of \d+/.test(s),
			'the first change'
		);
		const total = Number(/Change 1 of (\d+)/.exec(first)![1]);
		expect(total).toBeGreaterThan(3);
		// The change sits three rows down, under the lines before it. The first is big.txt,
		// collapsed, so its header is where the change is.
		expect(detail()[3]).toMatch(/^━━ big\.txt/);
		const seen = [detail()[3]];
		let step = 1;
		while (true) {
			await press(']');
			const s = await waitFor(
				(t) =>
					t.includes(`Change ${step + 1} of ${total}`) ||
					t.includes('No more changes below'),
				`change ${step + 1}`
			);
			if (s.includes('No more changes below')) break;
			step++;
			const row = detail()[3]!;
			expect(row, `change ${step}`).toMatch(/^([-+]|━━ )/);
			seen.push(row);
		}
		// Changes on the last screen cannot reach the top; every other one was visited in order.
		expect(step).toBeGreaterThan(1);
		expect(new Set(seen).size).toBe(seen.length);
		await press('[');
		await waitFor(
			(s) => s.includes(`Change ${step - 1} of ${total}`),
			'the change before'
		);
		await press('g', '[');
		await waitFor((s) => s.includes('No more changes above'), 'the top');
	});

	it('shows diffs side by side when wide enough, and unified on s', async () => {
		const {waitFor, press} = await openEdits({size: {columns: 170, rows: 90}});
		await waitFor((s) => /\d+ -.*Hello.*│ *\d+ \+.*Hi/.test(s), 'side by side');
		await press('s');
		await waitFor((s) => s.includes('Unified diff'), 'the notice');
		await waitFor((s) => /^\+.*Hi, /m.test(s), 'the unified diff');
	});

	it('explains why it stays unified when the terminal is narrow', async () => {
		const {waitFor, press} = await openEdits();
		await press('s', 's');
		await waitFor(
			(s) => s.includes('Side by side needs 160 columns; showing unified'),
			'the notice'
		);
	});

	it('compares two commits with m, from the merge base with .', async () => {
		const {waitFor, press} = await start('diffs', {size: tall});
		await waitFor((s) => s.includes('Rename the config'), 'the list');
		const head = git('diffs', 'rev-parse', '--short=7', 'HEAD');
		const root = git('diffs', 'rev-parse', '--short=7', 'HEAD~2');
		await press('m');
		await waitFor((s) => s.includes('Comparing from'), 'the notice');
		await press('j', 'j');
		let text = await waitFor(
			(s) =>
				s.includes('Comparing two commits') && s.includes(`To         ${root}`),
			'the comparison'
		);
		expect(text).toContain(`From       ${head} Rename the config`);
		expect(text).toContain(`comparing ${head}..${root}`);
		// From HEAD back to the root, settings.json goes back to config.json.
		expect(text).toContain('settings.json → config.json');
		await press('.');
		text = await waitFor(
			(s) => s.includes('From base'),
			'the merge-base comparison'
		);
		// The root is an ancestor of HEAD, so it is the merge base and nothing changed since.
		expect(text).toContain('No differences.');
		await press('m');
		await waitFor((s) => s.includes('Back to single commits'), 'the notice');
		await waitFor(
			(s) => !s.includes('Comparing two commits'),
			'a single commit'
		);
	});

	it('starts on a comparison of two refs', async () => {
		const {waitFor} = await start('diffs', {
			size: tall,
			// As --compare main...topic asks: the list shows the commits on either side.
			initialQuery: {revisions: ['main...topic']},
			initialCompare: {from: 'main', to: 'topic', mergeBase: true}
		});
		const text = await waitFor(
			(s) =>
				s.includes('Comparing two commits') && s.includes('target.lower()'),
			'the comparison'
		);
		expect(text).toContain('Topic: lower case');
		expect(text).toContain('comparing main...topic');
		expect(text).not.toContain('settings.json');
	});
});

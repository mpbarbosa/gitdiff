import type {LogQuery} from '@gitdiff/core';
import {hasFilters} from '@gitdiff/core';
import type {Key} from 'ink';
import type {Compare} from './App.js';
import {SPLIT_MIN_WIDTH} from './diffview.js';
import {withoutFilters} from './query.js';
import {clamp} from './scroll.js';

/**
 * Every key of the main view, in one table: the help screen and the README's key
 * table are both checked against it (`test/keys.test.ts`), so adding a key means
 * adding an entry here and a row to the README.
 *
 * Dialogs (ref picker, filter form, search line, help screen) read the keyboard
 * themselves while they are open and are not in this table.
 */

export type Pane = 'list' | 'detail';
/** Views that take over the keyboard from the panes. */
export type Dialog = 'help' | 'refs' | 'filters' | 'search';

/** What a key handler may read and change in `App`. Built afresh for every key. */
export interface KeyContext {
	/** The key pressed, for bindings with several keys. */
	input: string;
	focus: Pane;
	setFocus(focus: Pane): void;
	open(dialog: Dialog): void;
	/** A one-off message in the status bar. */
	notify(text: string): void;
	exit(): void;

	query: LogQuery;
	/** Lists a different set of commits, starting again from the top. */
	changeQuery(next: LogQuery): void;

	// The commit list.
	/** The selected entry: a commit's hash, or the id of a staged or uncommitted row. */
	selectedId: string | null;
	/** A side of a comparison, as the status bar names it. */
	nameOf(id: string): string;
	selected: number;
	setSelected(index: number): void;
	/** Entries listed so far, and whether that is the whole history. */
	listLength: number;
	allLoaded: boolean;
	/** Asks for the last commit: loads the whole history, then selects it. */
	selectLast(): void;
	listHeight: number;

	// The detail pane.
	detailOffset: number;
	lastDetailOffset: number;
	setDetailOffset(offset: number): void;
	detailHeight: number;
	/** Detail rows where a change starts. */
	changes: readonly number[];

	// How diffs are shown.
	columns: number;
	ignoreWhitespace: boolean;
	setIgnoreWhitespace(value: boolean): void;
	preferSplit: boolean;
	setPreferSplit(value: boolean): void;
	wholeFiles: boolean;
	setWholeFiles(value: boolean): void;
	expanded: boolean;
	setExpanded(value: boolean): void;
	compare: Compare | null;
	setCompare(compare: Compare | null): void;

	/** The last search, for n and N. */
	searchTerm: string;
	findNext(term: string, direction: 1 | -1): void;
}

export interface Binding {
	/**
	 * Key names, as the help screen and README show them. They are also what is
	 * matched: a single character, `Space`, `Ctrl+<letter>`, or one of
	 * {@link NAMED_KEYS}.
	 */
	keys: readonly string[];
	/** One line for the help screen. */
	help: string;
	/**
	 * What the key does in each pane, as the README's table says it; "Same" when it
	 * does in the detail pane what it does in the list. A pane left out is one where
	 * the key does nothing.
	 */
	list?: string;
	detail?: string;
	run(ctx: KeyContext): void;
}

/** Key names that are not a character, and the Ink flag each one reads. */
export const NAMED_KEYS = {
	'↓': 'downArrow',
	'↑': 'upArrow',
	PgDn: 'pageDown',
	PgUp: 'pageUp',
	Home: 'home',
	End: 'end',
	Enter: 'return',
	Tab: 'tab',
	Esc: 'escape'
} as const satisfies Record<string, keyof Key>;

/** Rows kept above a change jumped to with ] or [, so the lines before it show. */
const CHANGE_MARGIN = 3;

type Move = number | 'top' | 'bottom';

function move(ctx: KeyContext, step: Move | 'page' | '-page') {
	const page = Math.max(
		1,
		(ctx.focus === 'list' ? ctx.listHeight : ctx.detailHeight) - 1
	);
	const by: Move = step === 'page' ? page : step === '-page' ? -page : step;
	if (ctx.focus === 'list') {
		const last = Math.max(0, ctx.listLength - 1);
		if (by === 'top') ctx.setSelected(0);
		else if (by === 'bottom') {
			if (ctx.allLoaded) ctx.setSelected(last);
			else ctx.selectLast();
		} else ctx.setSelected(clamp(ctx.selected + by, 0, last));
	} else {
		const end = ctx.lastDetailOffset;
		if (by === 'top') ctx.setDetailOffset(0);
		else if (by === 'bottom') ctx.setDetailOffset(end);
		else ctx.setDetailOffset(clamp(ctx.detailOffset + by, 0, end));
	}
}

function jumpToChange(ctx: KeyContext) {
	const {changes, lastDetailOffset} = ctx;
	const forward = ctx.input === ']';
	if (!changes.length) return ctx.notify('No changes to jump to');
	const offset = clamp(ctx.detailOffset, 0, lastDetailOffset);
	const top = (row: number) => clamp(row - CHANGE_MARGIN, 0, lastDetailOffset);
	const index = forward
		? changes.findIndex((row) => top(row) > offset)
		: changes.findLastIndex((row) => top(row) < offset);
	if (index === -1) {
		return ctx.notify(
			forward ? 'No more changes below' : 'No more changes above'
		);
	}
	ctx.setFocus('detail');
	ctx.setDetailOffset(top(changes[index]!));
	ctx.notify(`Change ${index + 1} of ${changes.length}`);
}

export const BINDINGS: readonly Binding[] = [
	{
		keys: ['j', '↓'],
		help: 'Next commit, or scroll down',
		list: 'Next commit',
		detail: 'Scroll down a line',
		run: (ctx) => move(ctx, 1)
	},
	{
		keys: ['k', '↑'],
		help: 'Previous commit, or scroll up',
		list: 'Previous commit',
		detail: 'Scroll up a line',
		run: (ctx) => move(ctx, -1)
	},
	{
		keys: ['PgDn', 'Ctrl+F', 'Space'],
		help: 'Page down',
		list: 'Page down',
		detail: 'Same',
		run: (ctx) => move(ctx, 'page')
	},
	{
		keys: ['PgUp', 'Ctrl+B'],
		help: 'Page up',
		list: 'Page up',
		detail: 'Same',
		run: (ctx) => move(ctx, '-page')
	},
	{
		keys: ['g', 'Home'],
		help: 'First commit, or top of the diff',
		list: 'First commit',
		detail: 'Top',
		run: (ctx) => move(ctx, 'top')
	},
	{
		keys: ['G', 'End'],
		help: 'Last commit (loads the whole history), or end of the diff',
		list: 'Last commit (loads all history)',
		detail: 'Bottom',
		run: (ctx) => move(ctx, 'bottom')
	},
	{
		keys: ['Enter'],
		help: 'Open the selected commit in the detail pane',
		list: 'Move into the detail pane',
		run: (ctx) => {
			if (ctx.selectedId) ctx.setFocus('detail');
		}
	},
	{
		keys: ['/'],
		help: 'Search the loaded commits (subject, author, hash, refs)',
		list: 'Search loaded commits',
		detail: 'Search',
		run: (ctx) => ctx.open('search')
	},
	{
		keys: ['n', 'N'],
		help: 'Next or previous search match',
		list: 'Next or previous match',
		run: (ctx) => {
			if (ctx.searchTerm)
				ctx.findNext(ctx.searchTerm, ctx.input === 'n' ? 1 : -1);
			else ctx.notify('No search yet: press / to search');
		}
	},
	{
		keys: ['r'],
		help: 'Choose what to show: HEAD, all refs, a branch, tag or remote',
		list: 'Pick a ref, or all refs',
		detail: 'Pick a ref',
		run: (ctx) => ctx.open('refs')
	},
	{
		keys: ['f'],
		help: 'Filter by author, date, message, path or content',
		list: 'Edit filters',
		detail: 'Same',
		run: (ctx) => ctx.open('filters')
	},
	{
		keys: ['F'],
		help: 'Clear all filters',
		list: 'Clear filters',
		detail: 'Same',
		run: ({query, changeQuery}) => {
			if (hasFilters(query) || query.ignoreCase || query.follow) {
				changeQuery(withoutFilters(query));
			}
		}
	},
	{
		keys: ['p'],
		help: 'First parents only, or every parent again',
		list: 'First parents only, or all',
		detail: 'Same',
		run: ({query, changeQuery, notify}) => {
			changeQuery({...query, firstParent: !query.firstParent});
			notify(
				query.firstParent
					? 'Showing every parent'
					: 'Showing first parents only'
			);
		}
	},
	{
		keys: ['o'],
		help: 'Switch between topological and date order',
		list: 'Topological or date order',
		detail: 'Same',
		run: ({query, changeQuery, notify}) => {
			const order = query.order === 'date' ? 'topo' : 'date';
			changeQuery({...query, order});
			notify(
				order === 'date'
					? 'Date order: commits by commit date'
					: 'Topological order: each branch kept together'
			);
		}
	},
	{
		keys: ['R'],
		help: 'Hide or show remote branches',
		list: 'Hide or show remote branches',
		detail: 'Same',
		run: ({query, changeQuery, notify}) => {
			changeQuery({...query, hideRemotes: !query.hideRemotes});
			notify(
				query.hideRemotes ? 'Showing remote branches' : 'Hiding remote branches'
			);
		}
	},
	{
		keys: ['w'],
		help: 'Ignore or show whitespace changes in diffs',
		list: 'Ignore or show whitespace',
		detail: 'Same',
		run: ({ignoreWhitespace, setIgnoreWhitespace, notify}) => {
			setIgnoreWhitespace(!ignoreWhitespace);
			notify(
				ignoreWhitespace
					? 'Showing whitespace changes'
					: 'Ignoring whitespace changes'
			);
		}
	},
	{
		keys: ['s'],
		help: `Side-by-side diffs (${SPLIT_MIN_WIDTH} columns or wider) or unified`,
		list: 'Side by side or unified',
		detail: 'Same',
		run: ({preferSplit, setPreferSplit, columns, notify}) => {
			setPreferSplit(!preferSplit);
			if (!preferSplit && columns < SPLIT_MIN_WIDTH) {
				return notify(
					`Side by side needs ${SPLIT_MIN_WIDTH} columns; showing unified`
				);
			}
			notify(preferSplit ? 'Unified diff' : 'Side by side');
		}
	},
	{
		keys: [']', '['],
		help: 'Next or previous change in the diff',
		list: 'Next or previous change',
		detail: 'Same',
		run: jumpToChange
	},
	{
		keys: ['a'],
		help: 'Whole files (every line, changes aligned) or only the changes',
		list: 'Whole files or only changes',
		detail: 'Same',
		run: ({wholeFiles, setWholeFiles, notify}) => {
			setWholeFiles(!wholeFiles);
			notify(
				wholeFiles
					? 'Showing only the changes'
					: 'Showing whole files: every line before and after'
			);
		}
	},
	{
		keys: ['e'],
		help: 'Expand or collapse large diffs',
		list: 'Expand or collapse large diffs',
		detail: 'Same',
		run: ({expanded, setExpanded, notify}) => {
			setExpanded(!expanded);
			notify(expanded ? 'Collapsing large diffs' : 'Expanding large diffs');
		}
	},
	{
		keys: ['m'],
		help: 'Compare the selected commit (or local changes) with the next one you select; m again to stop',
		list: 'Compare from this commit; stop',
		detail: 'Same',
		run: ({
			compare,
			setCompare,
			selectedId,
			nameOf,
			setDetailOffset,
			notify
		}) => {
			setDetailOffset(0);
			if (compare) {
				setCompare(null);
				return notify('Back to single commits');
			}
			if (!selectedId) return;
			setCompare({from: selectedId, to: null, mergeBase: false});
			notify(`Comparing from ${nameOf(selectedId)}: select another commit`);
		}
	},
	{
		keys: ['.'],
		help: 'While comparing: from the merge base (A...B) or directly (A..B)',
		list: 'Compare from the merge base',
		detail: 'Same',
		run: ({compare, setCompare, notify}) => {
			if (!compare) return;
			setCompare({...compare, mergeBase: !compare.mergeBase});
			notify(
				compare.mergeBase
					? 'Comparing directly (A..B)'
					: 'Comparing from the merge base (A...B)'
			);
		}
	},
	{
		keys: ['Tab'],
		help: 'Switch between the commit list and the detail pane',
		list: 'Switch pane',
		detail: 'Same',
		run: (ctx) => ctx.setFocus(ctx.focus === 'list' ? 'detail' : 'list')
	},
	{
		keys: ['q', 'Esc'],
		help: 'Back to the commit list; q quits from the list',
		list: 'Quit (`q` only)',
		detail: 'Back to the list',
		run: (ctx) => {
			if (ctx.focus === 'detail') ctx.setFocus('list');
			else if (ctx.input === 'q') ctx.exit();
		}
	},
	{
		// Ink quits on Ctrl+C before the key reaches the app; this entry documents it.
		keys: ['Ctrl+C'],
		help: 'Quit',
		list: 'Quit',
		detail: 'Same',
		run: (ctx) => ctx.exit()
	},
	{
		keys: ['?'],
		help: 'Show or hide this help',
		list: 'Help',
		detail: 'Same',
		run: (ctx) => ctx.open('help')
	}
];

type Matcher = (input: string, key: Key) => boolean;

/** Reads a key name. Throws on one it does not know, so a typo fails at import. */
export function parseKey(name: string): {ctrl: boolean; match: Matcher} {
	const named = (NAMED_KEYS as Record<string, keyof Key>)[name];
	if (named) return {ctrl: false, match: (_, key) => Boolean(key[named])};
	if (name === 'Space') return {ctrl: false, match: (input) => input === ' '};
	const ctrl = /^Ctrl\+([A-Z])$/.exec(name);
	if (ctrl) {
		const letter = ctrl[1]!.toLowerCase();
		return {ctrl: true, match: (input, key) => key.ctrl && input === letter};
	}
	if ([...name].length === 1) {
		// Modifiers are not checked: Ink reports Ctrl+K as "k" with ctrl set, and it
		// has always moved up like k. Ctrl+<letter> bindings are tried first.
		return {ctrl: false, match: (input) => input === name};
	}
	throw new Error(`Unknown key name: ${JSON.stringify(name)}`);
}

/** Whether a binding does anything in a pane. */
export function worksIn(binding: Binding, pane: Pane): boolean {
	return binding[pane] !== undefined;
}

export type Lookup = (
	input: string,
	key: Key,
	pane: Pane
) => Binding | undefined;

/**
 * Finds the binding for a key pressed in a pane, in table order, except that
 * Ctrl+<letter> bindings win over the plain letter: Ctrl+F pages down even with
 * `f` listed first. Reads every key name now, so an unknown one throws at once.
 */
export function lookup(bindings: readonly Binding[]): Lookup {
	const parsed = bindings.map((binding) => ({
		binding,
		keys: binding.keys.map(parseKey)
	}));
	return (input, key, pane) => {
		const usable = parsed.filter(({binding}) => worksIn(binding, pane));
		const find = (ctrlOnly: boolean) =>
			usable.find(({keys}) =>
				keys.some((k) => (!ctrlOnly || k.ctrl) && k.match(input, key))
			)?.binding;
		return (key.ctrl ? find(true) : undefined) ?? find(false);
	};
}

/** The binding for a key pressed in a pane of the main view, if any. */
export const bindingFor: Lookup = lookup(BINDINGS);

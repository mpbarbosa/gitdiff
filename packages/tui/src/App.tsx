import {
	EmptyRepositoryError,
	GitError,
	hasFilters,
	type LogQuery
} from '@gitdiff/core';
import chalk from 'chalk';
import {Box, useApp, useInput, useWindowSize} from 'ink';
import {useEffect, useMemo, useRef, useState} from 'react';
import {HelpScreen, RowView, RowWindow} from './components.js';
import {FilterForm, RefPicker} from './dialogs.js';
import {
	isChangeStart,
	SPLIT_MIN_WIDTH,
	type ColorMode,
	type DiffView
} from './diffview.js';
import {bindingFor, type Dialog, type KeyContext, type Pane} from './keys.js';
import {graphSegments, usedColumns, type Charset} from './graph.js';
import {editLine} from './input.js';
import {describeQuery, withRevisions} from './query.js';
import {findMatch} from './search.js';
import {shortHash} from './format.js';
import {
	DEFAULT_PAGES,
	useCommitDetails,
	useCommitLog,
	useComparison,
	useRefs,
	type PageSizes,
	type RepositoryApi
} from './hooks.js';
import {commitRow, comparisonRows, detailRows, workingRows} from './rows.js';
import {clamp, follow, maxOffset} from './scroll.js';
import type {Row} from './text.js';
import {
	isWorking,
	rowRequest,
	SHORT_NAME,
	TITLE,
	useWorkingComparison,
	useWorkingEntries,
	workingRequest,
	workingRow,
	type WorkingEntry
} from './working.js';

export interface AppProps {
	repo: RepositoryApi;
	/** Terminal size; defaults to the real one. Tests pass a fixed size. */
	size?: {columns: number; rows: number};
	/** Seconds since the epoch, for relative dates. Defaults to the clock. */
	now?: number;
	pages?: PageSizes;
	/** Delay before loading the selected commit's details, in ms. */
	detailDelay?: number;
	/** What to list at start, from the command line. Default: HEAD, unfiltered. */
	initialQuery?: LogQuery;
	/** Characters for the graph. Default: box drawing. */
	charset?: Charset;
	/** How diffs are coloured. Default: from the colours the terminal supports. */
	colors?: ColorMode;
	/** Compare two revisions from the start, as `--compare A..B` asks. */
	initialCompare?: Compare;
}

/**
 * Two revisions compared in the detail pane. A null `to` follows the selected commit. Either side
 * may be a working row's id (WORKTREE or INDEX from working.ts).
 */
export interface Compare {
	from: string;
	to: string | null;
	/** From the merge base, as in `A...B`. */
	mergeBase: boolean;
}

/** What has the keyboard besides the two panes. */
type Mode = 'none' | Dialog;

/** The graph gets about a tenth of the width, within these bounds, in columns of two cells. */
const GRAPH_MIN_COLUMNS = 3;
const GRAPH_MAX_COLUMNS = 12;

/** Smallest terminal the layout works in. */
const MIN_ROWS = 8;
const MIN_COLUMNS = 30;

function message(text: string, color?: string): Row[] {
	return [[{text, ...(color ? {color} : {})}]];
}

function describeError(error: unknown): string {
	if (error instanceof EmptyRepositoryError)
		return 'This repository has no commits yet.';
	if (error instanceof GitError) return error.message;
	return `Unexpected error: ${error instanceof Error ? error.message : String(error)}`;
}

export function App({
	repo,
	size,
	now,
	pages = DEFAULT_PAGES,
	detailDelay,
	initialQuery = {},
	charset = 'unicode',
	colors = chalk.level >= 2 ? 'full' : 'basic',
	initialCompare
}: AppProps) {
	const {exit} = useApp();
	const windowSize = useWindowSize();
	const {columns, rows: height} = size ?? windowSize;
	const clock = now ?? Math.floor(Date.now() / 1000);

	// Topological order, as `git log --graph` uses: each branch's commits stay together.
	const [query, setQuery] = useState<LogQuery>({
		order: 'topo',
		...initialQuery
	});
	const log = useCommitLog(repo, query, pages);
	const refs = useRefs(repo);
	const [selected, setSelected] = useState(0);
	const [focus, setFocus] = useState<Pane>('list');
	const [mode, setMode] = useState<Mode>('none');
	const [searchInput, setSearchInput] = useState('');
	const [searchTerm, setSearchTerm] = useState('');
	/** A one-off message in the status bar, cleared by the next key. */
	const [notice, setNotice] = useState('');
	const [detailOffset, setDetailOffset] = useState(0);
	const [ignoreWhitespace, setIgnoreWhitespace] = useState(false);
	const [preferSplit, setPreferSplit] = useState(true);
	const [expanded, setExpanded] = useState(false);
	const [wholeFiles, setWholeFiles] = useState(false);
	const [compare, setCompare] = useState<Compare | null>(
		initialCompare ?? null
	);
	const [wantEnd, setWantEnd] = useState(false);
	/** Bumped to read the index and the working tree again. */
	const [generation, setGeneration] = useState(0);
	const listOffset = useRef(0);

	// Layout: commit list, a divider, the detail pane, and a status bar.
	const listHeight = clamp(
		Math.floor((height - 2) * 0.4),
		3,
		Math.max(3, height - 5)
	);
	const detailHeight = Math.max(1, height - 2 - listHeight);

	// Staged and uncommitted changes, as rows above the commits: list entries 0 to extra - 1.
	const working = useWorkingEntries(repo, query, generation);
	const extra = working.length;
	const total = extra + log.count;
	const workingEntry = working[selected] ?? null;
	const commit =
		selected >= extra ? (log.commits[selected - extra] ?? null) : null;
	/** The selected entry: a commit hash or a working row's id. */
	const selectedId = workingEntry?.id ?? commit?.hash ?? null;

	const diffOptions = {ignoreWhitespace, wholeFiles};
	const compareTo = compare ? (compare.to ?? selectedId) : null;
	const workingReq = compare
		? compareTo
			? workingRequest(compare.from, compareTo, compare.mergeBase)
			: null
		: workingEntry
			? rowRequest(workingEntry.id)
			: null;
	const comparesCommits =
		compare !== null &&
		compareTo !== null &&
		!isWorking(compare.from) &&
		!isWorking(compareTo);
	const detail = useCommitDetails(
		repo,
		compare || workingEntry ? null : (commit?.hash ?? null),
		detailDelay,
		diffOptions
	);
	const comparison = useComparison(
		repo,
		compare?.from ?? '',
		comparesCommits ? compareTo : null,
		detailDelay,
		{
			...diffOptions,
			mergeBase: compare?.mergeBase ?? false
		}
	);
	const workingComparison = useWorkingComparison(
		repo,
		workingReq,
		generation,
		detailDelay,
		diffOptions
	);
	const workingKey = workingReq && JSON.stringify(workingReq);
	const split = preferSplit && columns >= SPLIT_MIN_WIDTH;
	const view: DiffView = useMemo(
		() => ({width: columns, split, colors, expanded}),
		[columns, split, colors, expanded]
	);
	const commitByHash = (hash: string) =>
		log.commits.find((c) => c.hash === hash) ?? null;

	const detailContent = useMemo((): Row[] => {
		if (workingReq) {
			if (workingComparison.status === 'loading') {
				return message(compare ? 'Comparing…' : 'Loading…');
			}
			if (workingComparison.status === 'error')
				return message(describeError(workingComparison.error), 'red');
			const result = workingComparison.comparison;
			return workingRows(
				result,
				result.base ? commitByHash(result.base) : null,
				{
					comparing: Boolean(compare),
					swapped: workingReq.swapped,
					mergeBase: workingReq.mergeBase
				},
				view
			);
		}
		if (compare) {
			if (!compareTo) return [];
			if (!comparesCommits) {
				return message(
					'Select a commit, or the other row of local changes, to compare with.',
					'gray'
				);
			}
			if (comparison.status === 'loading') return message('Comparing…');
			if (comparison.status === 'error')
				return message(describeError(comparison.error), 'red');
			const {base, target} = comparison.comparison;
			return comparisonRows(
				comparison.comparison,
				commitByHash(base),
				commitByHash(target),
				compare.mergeBase,
				view
			);
		}
		if (!commit) return [];
		if (detail.status === 'loading') return message('Loading…');
		if (detail.status === 'error')
			return message(describeError(detail.error), 'red');
		return detailRows(
			detail.details,
			detail.diff,
			refs.byCommit.get(commit.hash) ?? [],
			refs.head,
			clock,
			view
		);
		// commitByHash reads log.commits, which grows in place; log.count stands for it.
	}, [
		commit,
		detail,
		refs,
		clock,
		view,
		compare,
		compareTo,
		comparison,
		comparesCommits,
		workingKey,
		workingComparison,
		log.count
	]);

	// Load ahead of the selection, and everything when the user asked for the last commit.
	useEffect(() => {
		if (log.done || log.loading) return;
		if (wantEnd || selected - extra >= log.count - listHeight * 2)
			log.loadMore();
	}, [log, selected, extra, listHeight, wantEnd]);

	useEffect(() => {
		if (wantEnd && log.done) {
			setSelected(Math.max(0, extra + log.count - 1));
			setWantEnd(false);
		}
	}, [wantEnd, log.done, log.count, extra]);

	// A new commit starts at the top of its details.
	useEffect(() => setDetailOffset(0), [selectedId]);

	// The files change without telling us. Read them again whenever the selection settles at the
	// top of the list, where the working rows are or would appear.
	const queryKey = JSON.stringify(query);
	useEffect(() => {
		// Only a new selection or a new list reads them again, not every render.
		if (selected <= extra) setGeneration((g) => g + 1);
	}, [selectedId, queryKey]);

	// When working rows appear or go, keep the same entry selected. The exception is the top row:
	// new rows above it are what the user went to the top to see.
	const lastWorking = useRef<WorkingEntry[]>(working);
	useEffect(() => {
		const before = lastWorking.current;
		lastWorking.current = working;
		if (before.length === working.length) return;
		setSelected((s) => {
			if (s === 0 && before.length === 0) return 0;
			if (s >= before.length) return s + working.length - before.length;
			const same = working.findIndex((e) => e.id === before[s]!.id);
			return same === -1 ? Math.min(s, working.length) : same;
		});
	}, [working]);

	const lastDetailOffset = maxOffset(detailContent.length, detailHeight);
	/** Detail rows where a change starts, for ] and [. */
	const changes = useMemo(
		() => detailContent.flatMap((row, i) => (isChangeStart(row) ? [i] : [])),
		[detailContent]
	);

	const refsOf = (hash: string) => refs.byCommit.get(hash) ?? [];
	/** A side of a comparison, as the status bar names it. */
	const revision = (r: string) =>
		isWorking(r)
			? SHORT_NAME[r]
			: /^[0-9a-f]{40,64}$/.test(r)
				? shortHash(r)
				: r;

	/** Lists a different set of commits, starting again from the top. */
	const changeQuery = (next: LogQuery) => {
		setQuery(next);
		setSelected(0);
		setFocus('list');
		setWantEnd(false);
		setMode('none');
	};

	const jumpToMatch = (term: string, from: number, direction: 1 | -1) => {
		// From a working row, search from the top of the commits.
		const start = from >= extra ? from - extra : direction === 1 ? -1 : 0;
		const found = findMatch(log.commits, refsOf, term, start, direction);
		if (found === -1) {
			setNotice(`Not found in the ${log.count} loaded commits: ${term}`);
		} else {
			setSelected(found + extra);
			setFocus('list');
		}
	};

	useInput(
		(input, key) => {
			setNotice('');
			if (mode === 'help') {
				setMode('none');
				return;
			}
			if (mode === 'search') {
				if (key.escape) return setMode('none');
				const edited = editLine(searchInput, input, key);
				if (!edited) return;
				setSearchInput(edited.value);
				if (edited.submit) {
					setMode('none');
					setSearchTerm(edited.value);
					if (edited.value) jumpToMatch(edited.value, selected, 1);
				}
				return;
			}
			const ctx: KeyContext = {
				input,
				focus,
				setFocus,
				open: (dialog) => {
					if (dialog === 'search') setSearchInput('');
					setMode(dialog);
				},
				notify: setNotice,
				exit,
				query,
				changeQuery,
				selectedId,
				nameOf: revision,
				selected,
				setSelected,
				listLength: total,
				allLoaded: log.done,
				selectLast: () => setWantEnd(true),
				listHeight,
				detailOffset,
				lastDetailOffset,
				setDetailOffset,
				detailHeight,
				changes,
				columns,
				ignoreWhitespace,
				setIgnoreWhitespace,
				preferSplit,
				setPreferSplit,
				wholeFiles,
				setWholeFiles,
				expanded,
				setExpanded,
				compare,
				setCompare,
				searchTerm,
				findNext: (term, direction) => jumpToMatch(term, selected, direction)
			};
			bindingFor(input, key, focus)?.run(ctx);
		},
		// The dialogs read the keyboard themselves while they are open.
		{isActive: mode !== 'refs' && mode !== 'filters'}
	);

	if (height < MIN_ROWS || columns < MIN_COLUMNS) {
		return <RowView row={[{text: 'Terminal too small'}]} width={columns} />;
	}
	if (mode === 'help') return <HelpScreen width={columns} height={height} />;
	if (mode === 'refs') {
		return (
			<RefPicker
				refs={refs.refs}
				head={refs.head}
				loading={!refs.loaded}
				width={columns}
				height={height}
				onCancel={() => setMode('none')}
				onSelect={(choice) => changeQuery(withRevisions(query, choice))}
			/>
		);
	}
	if (mode === 'filters') {
		return (
			<FilterForm
				query={query}
				width={columns}
				height={height}
				onCancel={() => setMode('none')}
				onApply={changeQuery}
			/>
		);
	}

	// The commit list.
	listOffset.current = follow(
		clamp(listOffset.current, 0, maxOffset(total, listHeight)),
		selected,
		listHeight
	);
	let listRows: Row[];
	if (log.count === 0) {
		const emptyRows = log.error
			? message(describeError(log.error), 'red')
			: log.done
				? hasFilters(query)
					? [
							[{text: 'No commits match these filters.'}],
							[
								{
									text: 'Press f to change them, or F to clear them.',
									dimColor: true
								}
							]
						]
					: message('No commits.', 'gray')
				: message('Loading commits…', 'gray');
		// Before the first commit, staged files still show above the message.
		listRows = [
			...working.map((entry) =>
				workingRow(entry, columns, extra ? 1 : 0, charset)
			),
			...emptyRows
		];
	} else {
		listRows = [];
		const first = listOffset.current;
		const last = Math.min(first + listHeight, total);
		// One graph width for the rows on screen, so the subjects line up.
		const graphCap = clamp(
			Math.floor(columns / 10),
			GRAPH_MIN_COLUMNS,
			GRAPH_MAX_COLUMNS
		);
		let graphColumns = first < extra ? 1 : 0;
		for (let i = Math.max(first, extra); i < last && log.graph; i++) {
			const row = log.graph[i - extra];
			if (row) graphColumns = Math.max(graphColumns, usedColumns(row));
		}
		graphColumns = Math.min(graphColumns, graphCap);
		for (let i = first; i < last; i++) {
			if (i < extra) {
				listRows[i] = workingRow(working[i]!, columns, graphColumns, charset);
				continue;
			}
			const c = log.commits[i - extra]!;
			const row = log.graph?.[i - extra];
			const commitRefs = refs.byCommit.get(c.hash) ?? [];
			listRows[i] = commitRow(
				c,
				query.hideRemotes
					? commitRefs.filter((r) => r.kind !== 'remote')
					: commitRefs,
				refs.head,
				columns,
				clock,
				row ? graphSegments(row, graphColumns, charset) : []
			);
		}
	}
	const listFocused = focus === 'list';

	// Divider: names the commit shown below and shows which pane has focus.
	const divider: Row = [
		{
			text: '── ',
			dimColor: listFocused,
			...(listFocused ? {} : {color: 'cyan'})
		},
		...(workingEntry
			? [{text: TITLE[workingEntry.id], color: 'magenta', bold: true}]
			: commit
				? [
						{text: shortHash(commit.hash), color: 'yellow'},
						{text: ' '},
						{text: commit.subject, bold: true}
					]
				: []),
		{
			text: ' ' + '─'.repeat(columns),
			dimColor: listFocused,
			...(listFocused ? {} : {color: 'cyan'})
		}
	];

	// Status bar.
	const position = selectedId
		? `${selected + 1}/${total}${log.done ? '' : '+'}`
		: '';
	const loading = wantEnd
		? '  loading history…'
		: log.error && log.count
			? '  (history incomplete)'
			: '';
	const hints = listFocused
		? '/ search  r refs  f filter  Enter open  ? help  q quit'
		: 'j/k scroll  ]/[ next/prev change  q back  ? help';
	const detailPosition =
		!listFocused && detailContent.length > detailHeight
			? `  line ${detailOffset + 1}/${detailContent.length}`
			: '';
	const diffState = [
		compare &&
			`comparing ${revision(compare.from)}${compare.mergeBase ? '...' : '..'}${
				compareTo ? revision(compareTo) : '?'
			}`,
		ignoreWhitespace && 'ignoring whitespace',
		wholeFiles && 'whole files'
	]
		.filter(Boolean)
		.join(', ');
	const status: Row =
		mode === 'search'
			? [
					{text: '/', color: 'cyan'},
					{text: searchInput},
					{text: '▏', color: 'cyan'}
				]
			: notice
				? [{text: notice, color: 'yellow'}]
				: [
						{text: describeQuery(query), color: 'yellow'},
						...(diffState
							? [{text: `  ${diffState}`, color: 'magenta' as const}]
							: []),
						{text: '  '},
						{text: `${position}${detailPosition}${loading}`, color: 'cyan'},
						{text: '  '},
						{text: hints, dimColor: true}
					];

	return (
		<Box flexDirection="column" width={columns} height={height}>
			<RowWindow
				rows={listRows}
				offset={total ? listOffset.current : 0}
				height={listHeight}
				width={columns}
				styleOf={(i) =>
					total && i === selected
						? listFocused
							? {inverse: true}
							: {backgroundColor: 'gray'}
						: undefined
				}
			/>
			<RowView row={divider} width={columns} />
			<RowWindow
				rows={detailContent}
				offset={clamp(detailOffset, 0, lastDetailOffset)}
				height={detailHeight}
				width={columns}
			/>
			<RowView row={status} width={columns} />
		</Box>
	);
}

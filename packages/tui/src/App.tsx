import {
	EmptyRepositoryError,
	GitError,
	hasFilters,
	type LogQuery
} from '@gitdiff/core';
import chalk from 'chalk';
import {Box, useApp, useInput, useWindowSize, type Key} from 'ink';
import {useEffect, useMemo, useRef, useState} from 'react';
import {HelpScreen, RowView, RowWindow} from './components.js';
import {FilterForm, RefPicker} from './dialogs.js';
import {
	isChangeStart,
	SPLIT_MIN_WIDTH,
	type ColorMode,
	type DiffView
} from './diffview.js';
import {graphSegments, usedColumns, type Charset} from './graph.js';
import {editLine} from './input.js';
import {describeQuery, withoutFilters, withRevisions} from './query.js';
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
import {commitRow, comparisonRows, detailRows} from './rows.js';
import {clamp, follow, maxOffset} from './scroll.js';
import type {Row} from './text.js';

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

/** Two revisions compared in the detail pane. A null `to` follows the selected commit. */
export interface Compare {
	from: string;
	to: string | null;
	/** From the merge base, as in `A...B`. */
	mergeBase: boolean;
}

type Focus = 'list' | 'detail';
/** What has the keyboard besides the two panes. */
type Mode = 'none' | 'help' | 'refs' | 'filters' | 'search';

/** The graph gets about a tenth of the width, within these bounds, in columns of two cells. */
const GRAPH_MIN_COLUMNS = 3;
const GRAPH_MAX_COLUMNS = 12;

/** Rows kept above a change jumped to with ] or [, so the lines before it show. */
const CHANGE_MARGIN = 3;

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

/** Which movement a key asks for, if any. */
function movement(
	input: string,
	key: Key,
	page: number
): number | 'top' | 'bottom' | null {
	if (input === 'j' || key.downArrow) return 1;
	if (input === 'k' || key.upArrow) return -1;
	if (key.pageDown || (key.ctrl && input === 'f') || input === ' ') return page;
	if (key.pageUp || (key.ctrl && input === 'b')) return -page;
	if (input === 'g' || key.home) return 'top';
	if (input === 'G' || key.end) return 'bottom';
	return null;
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
	const [focus, setFocus] = useState<Focus>('list');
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
	const listOffset = useRef(0);

	// Layout: commit list, a divider, the detail pane, and a status bar.
	const listHeight = clamp(
		Math.floor((height - 2) * 0.4),
		3,
		Math.max(3, height - 5)
	);
	const detailHeight = Math.max(1, height - 2 - listHeight);

	const commit = log.commits[selected] ?? null;
	const diffOptions = {ignoreWhitespace, wholeFiles};
	const compareTo = compare ? (compare.to ?? commit?.hash ?? null) : null;
	const detail = useCommitDetails(
		repo,
		compare ? null : (commit?.hash ?? null),
		detailDelay,
		diffOptions
	);
	const comparison = useComparison(
		repo,
		compare?.from ?? '',
		compareTo,
		detailDelay,
		{
			...diffOptions,
			mergeBase: compare?.mergeBase ?? false
		}
	);
	const split = preferSplit && columns >= SPLIT_MIN_WIDTH;
	const view: DiffView = useMemo(
		() => ({width: columns, split, colors, expanded}),
		[columns, split, colors, expanded]
	);
	const commitByHash = (hash: string) =>
		log.commits.find((c) => c.hash === hash) ?? null;

	const detailContent = useMemo((): Row[] => {
		if (compare) {
			if (!compareTo) return [];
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
		log.count
	]);

	// Load ahead of the selection, and everything when the user asked for the last commit.
	useEffect(() => {
		if (log.done || log.loading) return;
		if (wantEnd || selected >= log.count - listHeight * 2) log.loadMore();
	}, [log, selected, listHeight, wantEnd]);

	useEffect(() => {
		if (wantEnd && log.done) {
			setSelected(Math.max(0, log.count - 1));
			setWantEnd(false);
		}
	}, [wantEnd, log.done, log.count]);

	// A new commit starts at the top of its details.
	useEffect(() => setDetailOffset(0), [commit?.hash]);

	const lastDetailOffset = maxOffset(detailContent.length, detailHeight);
	/** Detail rows where a change starts, for ] and [. */
	const changes = useMemo(
		() => detailContent.flatMap((row, i) => (isChangeStart(row) ? [i] : [])),
		[detailContent]
	);

	const refsOf = (hash: string) => refs.byCommit.get(hash) ?? [];

	/** Lists a different set of commits, starting again from the top. */
	const changeQuery = (next: LogQuery) => {
		setQuery(next);
		setSelected(0);
		setFocus('list');
		setWantEnd(false);
		setMode('none');
	};

	const jumpToMatch = (term: string, from: number, direction: 1 | -1) => {
		const found = findMatch(log.commits, refsOf, term, from, direction);
		if (found === -1) {
			setNotice(`Not found in the ${log.count} loaded commits: ${term}`);
		} else {
			setSelected(found);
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
			if (input === '?') return setMode('help');
			if (input === 'r') return setMode('refs');
			if (input === 'f') return setMode('filters');
			if (input === 'F') {
				if (hasFilters(query) || query.ignoreCase || query.follow) {
					changeQuery(withoutFilters(query));
				}
				return;
			}
			if (input === '/') {
				setSearchInput('');
				return setMode('search');
			}
			if (input === 'p') {
				changeQuery({...query, firstParent: !query.firstParent});
				return setNotice(
					query.firstParent
						? 'Showing every parent'
						: 'Showing first parents only'
				);
			}
			if (input === 'o') {
				const order = query.order === 'date' ? 'topo' : 'date';
				changeQuery({...query, order});
				return setNotice(
					order === 'date'
						? 'Date order: commits by commit date'
						: 'Topological order: each branch kept together'
				);
			}
			if (input === 'w') {
				setIgnoreWhitespace(!ignoreWhitespace);
				return setNotice(
					ignoreWhitespace
						? 'Showing whitespace changes'
						: 'Ignoring whitespace changes'
				);
			}
			if (input === 's') {
				setPreferSplit(!preferSplit);
				if (!preferSplit && columns < SPLIT_MIN_WIDTH) {
					return setNotice(
						`Side by side needs ${SPLIT_MIN_WIDTH} columns; showing unified`
					);
				}
				return setNotice(preferSplit ? 'Unified diff' : 'Side by side');
			}
			if (input === ']' || input === '[') {
				if (!changes.length) return setNotice('No changes to jump to');
				const offset = clamp(detailOffset, 0, lastDetailOffset);
				const top = (row: number) =>
					clamp(row - CHANGE_MARGIN, 0, lastDetailOffset);
				const index =
					input === ']'
						? changes.findIndex((row) => top(row) > offset)
						: changes.findLastIndex((row) => top(row) < offset);
				if (index === -1) {
					return setNotice(
						input === ']' ? 'No more changes below' : 'No more changes above'
					);
				}
				setFocus('detail');
				setDetailOffset(top(changes[index]!));
				return setNotice(`Change ${index + 1} of ${changes.length}`);
			}
			if (input === 'a') {
				setWholeFiles(!wholeFiles);
				return setNotice(
					wholeFiles
						? 'Showing only the changes'
						: 'Showing whole files: every line before and after'
				);
			}
			if (input === 'e') {
				setExpanded(!expanded);
				return setNotice(
					expanded ? 'Collapsing large diffs' : 'Expanding large diffs'
				);
			}
			if (input === 'm') {
				setDetailOffset(0);
				if (compare) {
					setCompare(null);
					return setNotice('Back to single commits');
				}
				if (!commit) return;
				setCompare({from: commit.hash, to: null, mergeBase: false});
				return setNotice(
					`Comparing from ${shortHash(commit.hash)}: select another commit`
				);
			}
			if (input === '.' && compare) {
				setCompare({...compare, mergeBase: !compare.mergeBase});
				return setNotice(
					compare.mergeBase
						? 'Comparing directly (A..B)'
						: 'Comparing from the merge base (A...B)'
				);
			}
			if (input === 'R') {
				changeQuery({...query, hideRemotes: !query.hideRemotes});
				return setNotice(
					query.hideRemotes
						? 'Showing remote branches'
						: 'Hiding remote branches'
				);
			}
			if ((input === 'n' || input === 'N') && focus === 'list') {
				if (searchTerm)
					jumpToMatch(searchTerm, selected, input === 'n' ? 1 : -1);
				else setNotice('No search yet: press / to search');
				return;
			}
			if (input === 'q' || key.escape) {
				if (focus === 'detail') setFocus('list');
				else if (input === 'q') exit();
				return;
			}
			if (key.tab) {
				setFocus(focus === 'list' ? 'detail' : 'list');
				return;
			}
			if (key.return && focus === 'list' && commit) {
				setFocus('detail');
				return;
			}

			const move = movement(
				input,
				key,
				Math.max(1, (focus === 'list' ? listHeight : detailHeight) - 1)
			);
			if (move === null) return;
			if (focus === 'list') {
				const last = Math.max(0, log.count - 1);
				if (move === 'top') setSelected(0);
				else if (move === 'bottom') {
					if (log.done) setSelected(last);
					else setWantEnd(true);
				} else setSelected(clamp(selected + move, 0, last));
			} else {
				if (move === 'top') setDetailOffset(0);
				else if (move === 'bottom') setDetailOffset(lastDetailOffset);
				else setDetailOffset(clamp(detailOffset + move, 0, lastDetailOffset));
			}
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
		clamp(listOffset.current, 0, maxOffset(log.count, listHeight)),
		selected,
		listHeight
	);
	let listRows: Row[];
	if (log.count === 0) {
		listRows = log.error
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
	} else {
		listRows = [];
		const first = listOffset.current;
		const last = Math.min(first + listHeight, log.count);
		// One graph width for the rows on screen, so the subjects line up.
		const graphCap = clamp(
			Math.floor(columns / 10),
			GRAPH_MIN_COLUMNS,
			GRAPH_MAX_COLUMNS
		);
		let graphColumns = 0;
		for (let i = first; i < last && log.graph; i++) {
			const row = log.graph[i];
			if (row) graphColumns = Math.max(graphColumns, usedColumns(row));
		}
		graphColumns = Math.min(graphColumns, graphCap);
		for (let i = first; i < last; i++) {
			const c = log.commits[i]!;
			const row = log.graph?.[i];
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
		...(commit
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
	const position = commit
		? `${selected + 1}/${log.count}${log.done ? '' : '+'}`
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
	const revision = (r: string) =>
		/^[0-9a-f]{40,64}$/.test(r) ? shortHash(r) : r;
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
				offset={log.count ? listOffset.current : 0}
				height={listHeight}
				width={columns}
				styleOf={(i) =>
					log.count && i === selected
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

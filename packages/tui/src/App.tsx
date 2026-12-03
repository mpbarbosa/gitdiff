import {EmptyRepositoryError, GitError} from '@gitdiff/core';
import {Box, useApp, useInput, useWindowSize, type Key} from 'ink';
import {useEffect, useMemo, useRef, useState} from 'react';
import {HelpScreen, RowView, RowWindow} from './components.js';
import {shortHash} from './format.js';
import {
	DEFAULT_PAGES,
	useCommitDetails,
	useCommitLog,
	useRefs,
	type PageSizes,
	type RepositoryApi
} from './hooks.js';
import {commitRow, detailRows} from './rows.js';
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
}

type Focus = 'list' | 'detail';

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
	detailDelay
}: AppProps) {
	const {exit} = useApp();
	const windowSize = useWindowSize();
	const {columns, rows: height} = size ?? windowSize;
	const clock = now ?? Math.floor(Date.now() / 1000);

	const log = useCommitLog(repo, pages);
	const refs = useRefs(repo);
	const [selected, setSelected] = useState(0);
	const [focus, setFocus] = useState<Focus>('list');
	const [help, setHelp] = useState(false);
	const [detailOffset, setDetailOffset] = useState(0);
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
	const detail = useCommitDetails(repo, commit?.hash ?? null, detailDelay);

	const detailContent = useMemo((): Row[] => {
		if (!commit) return [];
		if (detail.status === 'loading') return message('Loading…');
		if (detail.status === 'error')
			return message(describeError(detail.error), 'red');
		return detailRows(
			detail.details,
			detail.diff,
			refs.byCommit.get(commit.hash) ?? [],
			refs.head,
			clock
		);
	}, [commit, detail, refs, clock]);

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

	useInput((input, key) => {
		if (help) {
			setHelp(false);
			return;
		}
		if (input === '?') {
			setHelp(true);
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
	});

	if (height < MIN_ROWS || columns < MIN_COLUMNS) {
		return <RowView row={[{text: 'Terminal too small'}]} width={columns} />;
	}
	if (help) return <HelpScreen width={columns} height={height} />;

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
			: message(log.done ? 'No commits.' : 'Loading commits…', 'gray');
	} else {
		listRows = [];
		for (
			let i = listOffset.current;
			i < listOffset.current + listHeight && i < log.count;
			i++
		) {
			const c = log.commits[i]!;
			listRows[i] = commitRow(
				c,
				refs.byCommit.get(c.hash) ?? [],
				refs.head,
				columns,
				clock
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
		? 'j/k move  Enter open  Tab switch  ? help  q quit'
		: 'j/k scroll  Space page  q back  ? help';
	const detailPosition =
		!listFocused && detailContent.length > detailHeight
			? `  line ${detailOffset + 1}/${detailContent.length}`
			: '';
	const status: Row = [
		{text: hints, dimColor: true},
		{text: '  '},
		{text: `${position}${detailPosition}${loading}`, color: 'cyan'}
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

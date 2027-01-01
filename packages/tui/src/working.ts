// Staged and uncommitted changes as rows at the top of the commit list, above HEAD, the way gitk
// shows them. Each row stands for a state of the files that is not a commit, and works like a
// commit wherever the list does: selected, it shows its changes since HEAD; with `m`, it is one
// side of a comparison, so any commit can be compared with the index or the working tree.

import {
	drawsGraph,
	type CompareOptions,
	type LogQuery,
	type WorkingComparison,
	type WorkingSide
} from '@gitdiff/core';
import {useEffect, useRef, useState} from 'react';
import {useDelayedLoad, type RepositoryApi} from './hooks.js';
import type {Charset} from './graph.js';
import {listColumns} from './rows.js';
import type {Row, Segment} from './text.js';

/**
 * Ids that stand in for a commit hash in the list and in a comparison. A NUL can be in neither a
 * hash nor a ref name, so these never meet a real revision.
 */
export const WORKTREE = '\0worktree';
export const INDEX = '\0index';
export type WorkingId = typeof WORKTREE | typeof INDEX;

export function isWorking(id: string | null | undefined): id is WorkingId {
	return id === WORKTREE || id === INDEX;
}

export interface WorkingEntry {
	id: WorkingId;
	/** Files changed since HEAD. */
	files: number;
}

const SIDE: Record<WorkingId, WorkingSide> = {
	[WORKTREE]: 'worktree',
	[INDEX]: 'index'
};

/** Short names, for the status bar. */
export const SHORT_NAME: Record<WorkingId, string> = {
	[WORKTREE]: 'working tree',
	[INDEX]: 'index'
};

/** Names for the list and the detail pane. */
export const TITLE: Record<WorkingId, string> = {
	[WORKTREE]: 'Uncommitted changes',
	[INDEX]: 'Staged changes'
};

/**
 * True when the list shows HEAD's history in a way the rows can sit on top of: HEAD is listed,
 * and no filter picks commits by author, message or content (the rows are not commits, so they
 * would match none of those). With a path filter, only changes to those paths count.
 */
export function showsWorking(query: LogQuery): boolean {
	const revisions = (query.revisions ?? []).filter(Boolean);
	const listsHead =
		Boolean(query.all) || revisions.length === 0 || revisions.includes('HEAD');
	return listsHead && drawsGraph(query) && !query.since && !query.until;
}

/** What to ask core for: `from` null is the index. */
export interface WorkingRequest {
	from: string | null;
	to: WorkingSide;
	mergeBase: boolean;
	/** The sides were given the other way round and are shown swapped. */
	swapped: boolean;
}

/**
 * The comparison between two list entries when at least one is a working row, or null when there
 * is none to make (both sides the same row, or neither a working row). A working row can only be
 * compared *to*: from a commit or, for the working tree, from the index. Given the other way
 * round, the sides are swapped.
 */
export function workingRequest(
	from: string,
	to: string,
	mergeBase: boolean
): WorkingRequest | null {
	if (from === to || !(isWorking(from) || isWorking(to))) return null;
	let swapped = false;
	// The working tree is newest, then the index, then any commit.
	const rank = (id: string) => (id === WORKTREE ? 2 : id === INDEX ? 1 : 0);
	if (rank(from) > rank(to)) {
		[from, to] = [to, from];
		swapped = true;
	}
	return {
		from: from === INDEX ? null : from,
		to: SIDE[to as WorkingId],
		mergeBase: mergeBase && from !== INDEX,
		swapped
	};
}

/** What a working row shows when it is selected: its changes since HEAD. */
export function rowRequest(id: WorkingId): WorkingRequest {
	return {from: 'HEAD', to: SIDE[id], mergeBase: false, swapped: false};
}

export type WorkingComparisonState =
	| {status: 'loading'}
	| {status: 'ready'; comparison: WorkingComparison}
	| {status: 'error'; error: unknown};

/**
 * A comparison with the index or the working tree, loaded like useComparison. The files change
 * under us, so `generation` is part of the key: bump it to read them again.
 */
export function useWorkingComparison(
	repo: RepositoryApi,
	request: WorkingRequest | null,
	generation: number,
	delay = 60,
	options: CompareOptions = {}
): WorkingComparisonState {
	const key =
		request &&
		JSON.stringify([
			request.from,
			request.to,
			request.mergeBase,
			options,
			generation
		]);
	const state = useDelayedLoad(
		key,
		() =>
			repo.compareWorking(request!.from, request!.to, {
				...options,
				mergeBase: request!.mergeBase
			}),
		delay
	);
	return state.status === 'ready'
		? {status: 'ready', comparison: state.value}
		: state;
}

/**
 * The working rows for a query: uncommitted changes, then staged changes, each only when there
 * are some. Read when the query changes and again whenever `generation` does. While a new read is
 * running, the last answer for the same query stays, so the rows do not flicker.
 */
export function useWorkingEntries(
	repo: RepositoryApi,
	query: LogQuery,
	generation: number
): WorkingEntry[] {
	const key = JSON.stringify(query);
	const shown = showsWorking(query);
	const [state, setState] = useState<{key: string; entries: WorkingEntry[]}>({
		key: '',
		entries: []
	});
	const paths = useRef(query.paths ?? []);
	paths.current = query.paths ?? [];

	useEffect(() => {
		if (!shown) return;
		let live = true;
		repo.workingStatus(paths.current).then(
			(status) => {
				if (!live) return;
				const entries: WorkingEntry[] = [];
				if (status?.uncommitted)
					entries.push({id: WORKTREE, files: status.uncommitted});
				if (status?.staged) entries.push({id: INDEX, files: status.staged});
				setState((old) =>
					old.key === key && sameEntries(old.entries, entries)
						? old
						: {key, entries}
				);
			},
			// Without a status the list still works; it only has no working rows.
			() => live && setState({key, entries: []})
		);
		return () => {
			live = false;
		};
	}, [repo, key, shown, generation]);

	return shown && state.key === key ? state.entries : NONE;
}

const NONE: WorkingEntry[] = [];

function sameEntries(a: WorkingEntry[], b: WorkingEntry[]): boolean {
	return (
		a.length === b.length &&
		a.every((e, i) => e.id === b[i]!.id && e.files === b[i]!.files)
	);
}

/** One working row of the commit list, lined up with the commit rows below it. */
export function workingRow(
	entry: WorkingEntry,
	width: number,
	graphColumns: number,
	charset: Charset
): Row {
	// The hash, date and author columns of a commit row, each with the space after it.
	const columns = listColumns(width);
	const before = columns ? columns.date + columns.author + 2 : 0;
	const graph: Segment[] = graphColumns
		? [
				{text: charset === 'ascii' ? 'o' : '○', color: 'magenta', bold: true},
				{text: ' '.repeat(graphColumns * 2 - 1)}
			]
		: [];
	const files = `${entry.files} file${entry.files === 1 ? '' : 's'}`;
	return [
		{
			text: entry.id === WORKTREE ? 'local' : 'staged',
			width: 7,
			color: 'magenta'
		},
		{text: ' '.repeat(1 + before)},
		...graph,
		{text: TITLE[entry.id], color: 'magenta', bold: true},
		{text: `  ${files}`, dimColor: true}
	];
}

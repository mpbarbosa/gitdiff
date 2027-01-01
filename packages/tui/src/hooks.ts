import type {
	Commit,
	CommitDetails,
	Comparison,
	FileDiff,
	LogQuery,
	RefList,
	Repository
} from '@gitdiff/core';
import type {CompareOptions, DiffOptions} from '@gitdiff/core';
import {
	drawsGraph,
	GraphLayout,
	layoutGraph,
	refsByCommit,
	type GraphRow,
	type Ref
} from '@gitdiff/core';
import {useCallback, useEffect, useMemo, useRef, useState} from 'react';

/** The parts of a Repository the UI uses, so tests can substitute their own. */
export type RepositoryApi = Pick<
	Repository,
	| 'listCommits'
	| 'listRefs'
	| 'getCommit'
	| 'getDiff'
	| 'compare'
	| 'workingStatus'
	| 'compareWorking'
>;

export interface CommitLog {
	/** Commits loaded so far. The array grows in place; `count` tells React when it changed. */
	commits: readonly Commit[];
	/** The graph row of each loaded commit, or null when the query is not drawn as a graph. */
	graph: readonly GraphRow[] | null;
	count: number;
	/** True once git has listed every commit. */
	done: boolean;
	loading: boolean;
	error: unknown;
	/** Loads the next page unless one is loading or everything is loaded. */
	loadMore: () => void;
}

export interface PageSizes {
	/** Commits in the first page, kept small so the first screen appears quickly. */
	first: number;
	/** Commits in each later page. */
	next: number;
}

export const DEFAULT_PAGES: PageSizes = {first: 200, next: 2000};

interface LogSession {
	iterator: AsyncGenerator<Commit>;
	commits: Commit[];
	layout: GraphLayout | null;
	graph: GraphRow[] | null;
	firstParent: boolean;
	busy: boolean;
	finished: boolean;
	error: unknown;
}

/**
 * Pulls the commits a query selects from one long-lived `git log`, a page at a time. Between pages
 * git waits on a full pipe, so an unread history costs nothing. A different query starts a new
 * `git log` and stops the old one; so does unmounting.
 */
export function useCommitLog(
	repo: RepositoryApi,
	query: LogQuery = {},
	pages: PageSizes = DEFAULT_PAGES
): CommitLog {
	const key = JSON.stringify(query);
	// Each query gets its own session, so a page still loading for an old query cannot land in
	// the new list. `key` stands in for `query`, whose identity changes on every render.
	const session = useMemo<LogSession>(() => {
		const graph = drawsGraph(query);
		return {
			// Rewritten parents keep a path-filtered graph connected (see listCommits).
			iterator: repo.listCommits({...query, rewriteParents: graph}),
			commits: [],
			layout: graph
				? new GraphLayout({firstParent: Boolean(query.firstParent)})
				: null,
			graph: graph ? [] : null,
			firstParent: Boolean(query.firstParent),
			busy: false,
			finished: false,
			error: null
		};
	}, [repo, key]);
	const [, setVersion] = useState(0);
	const pageSizes = useRef(pages);
	pageSizes.current = pages;

	const loadMore = useCallback(() => {
		if (session.busy || session.finished) return;
		session.busy = true;
		setVersion((v) => v + 1);
		void (async () => {
			const {first, next} = pageSizes.current;
			const size = session.commits.length === 0 ? first : next;
			try {
				for (let i = 0; i < size; i++) {
					const result = await session.iterator.next();
					if (result.done) {
						session.finished = true;
						break;
					}
					const commit = result.value;
					session.commits.push(commit);
					session.graph?.push(
						session.layout!.push(commit.hash, commit.parents)
					);
				}
				if (session.finished && session.layout?.openLanes) {
					// Lines still lead to parents that were never listed (outside a range, before
					// --since): git draws no edge to those, so lay the list out again without them.
					const shown = new Set(session.commits.map((c) => c.hash));
					session.graph = layoutGraph(session.commits, {
						firstParent: session.firstParent,
						isShown: (hash) => shown.has(hash)
					});
				}
			} catch (e) {
				session.error = e;
				session.finished = true;
			}
			session.busy = false;
			setVersion((v) => v + 1);
		})();
	}, [session]);

	useEffect(() => {
		loadMore();
		return () => {
			void session.iterator.return(undefined);
		};
	}, [session, loadMore]);

	return {
		commits: session.commits,
		graph: session.graph,
		count: session.commits.length,
		done: session.finished,
		// Before the first page starts, the list is loading, not empty.
		loading:
			session.busy || (session.commits.length === 0 && !session.finished),
		error: session.error,
		loadMore
	};
}

export interface RefState {
	refs: Ref[];
	byCommit: Map<string, Ref[]>;
	head: RefList['head'] | null;
	/** listRefs has answered, or failed. */
	loaded: boolean;
}

export function useRefs(repo: RepositoryApi): RefState {
	const [state, setState] = useState<RefState>({
		refs: [],
		byCommit: new Map(),
		head: null,
		loaded: false
	});
	useEffect(() => {
		let live = true;
		repo.listRefs().then(
			({head, refs}) =>
				live &&
				setState({refs, byCommit: refsByCommit(refs), head, loaded: true}),
			// Without refs the log still works; badges are simply missing.
			() => live && setState((state) => ({...state, loaded: true}))
		);
		return () => {
			live = false;
		};
	}, [repo]);
	return state;
}

export type DetailState =
	| {status: 'loading'}
	| {status: 'ready'; details: CommitDetails; diff: FileDiff[]}
	| {status: 'error'; error: unknown};

export type ComparisonState =
	| {status: 'loading'}
	| {status: 'ready'; comparison: Comparison}
	| {status: 'error'; error: unknown};

const CACHE_SIZE = 50;

/**
 * Loads something slow, keyed by `key`, `delay` ms after the key settles, so that holding down j
 * does not start a git process per commit. Results are cached by key; null loads nothing.
 */
export function useDelayedLoad<T>(
	key: string | null,
	load: () => Promise<T>,
	delay: number
):
	| {status: 'loading'}
	| {status: 'ready'; value: T}
	| {status: 'error'; error: unknown} {
	type State = {status: 'ready'; value: T} | {status: 'error'; error: unknown};
	const cache = useRef(new Map<string, State>());
	const [, setVersion] = useState(0);
	const loader = useRef(load);
	loader.current = load;

	useEffect(() => {
		if (key === null || cache.current.has(key)) return;
		let live = true;
		const store = (state: State) => {
			const map = cache.current;
			map.set(key, state);
			if (map.size > CACHE_SIZE) map.delete(map.keys().next().value!);
			if (live) setVersion((v) => v + 1);
		};
		// The loader of the render this key came from. Reading loader.current when the timer fires
		// could pick up a newer render's loader, whose options differ, and store its result here.
		const load = loader.current;
		const timer = setTimeout(() => {
			load().then(
				(value) => store({status: 'ready', value}),
				(error: unknown) => store({status: 'error', error})
			);
		}, delay);
		return () => {
			live = false;
			clearTimeout(timer);
		};
	}, [key, delay]);

	return (key !== null && cache.current.get(key)) || {status: 'loading'};
}

/**
 * Details and diff of the selected commit, `delay` ms after the selection settles. Cached by
 * hash and options.
 */
export function useCommitDetails(
	repo: RepositoryApi,
	hash: string | null,
	delay = 60,
	options: DiffOptions = {}
): DetailState {
	const key = hash && `${hash} ${JSON.stringify(options)}`;
	const state = useDelayedLoad(
		key,
		() =>
			Promise.all([
				repo.getCommit(hash!, options),
				repo.getDiff(hash!, options)
			]),
		delay
	);
	if (state.status !== 'ready') return state;
	const [details, diff] = state.value;
	return {status: 'ready', details, diff};
}

/** Two revisions compared, loaded like useCommitDetails. Null `to` loads nothing. */
export function useComparison(
	repo: RepositoryApi,
	from: string,
	to: string | null,
	delay = 60,
	options: CompareOptions = {}
): ComparisonState {
	const key = to && JSON.stringify([from, to, options]);
	const state = useDelayedLoad(
		key,
		() => repo.compare(from, to!, options),
		delay
	);
	return state.status === 'ready'
		? {status: 'ready', comparison: state.value}
		: state;
}

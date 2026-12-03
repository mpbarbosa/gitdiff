import type {
	Commit,
	CommitDetails,
	FileDiff,
	RefList,
	Repository
} from '@gitdiff/core';
import {refsByCommit, type Ref} from '@gitdiff/core';
import {useCallback, useEffect, useRef, useState} from 'react';

/** The parts of a Repository the UI uses, so tests can substitute their own. */
export type RepositoryApi = Pick<
	Repository,
	'listCommits' | 'listRefs' | 'getCommit' | 'getDiff'
>;

export interface CommitLog {
	/** Commits loaded so far. The array grows in place; `count` tells React when it changed. */
	commits: readonly Commit[];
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

/**
 * Pulls commits from one long-lived `git log`, a page at a time. Between pages git waits on a full
 * pipe, so an unread history costs nothing. Unmounting stops git.
 */
export function useCommitLog(
	repo: RepositoryApi,
	pages: PageSizes = DEFAULT_PAGES
): CommitLog {
	const commits = useRef<Commit[]>([]);
	const iterator = useRef<AsyncGenerator<Commit> | null>(null);
	const busy = useRef(false);
	const finished = useRef(false);
	const [state, setState] = useState({
		count: 0,
		done: false,
		loading: true,
		error: null as unknown
	});

	const loadMore = useCallback(() => {
		if (busy.current || finished.current) return;
		busy.current = true;
		setState((s) => (s.loading ? s : {...s, loading: true}));
		void (async () => {
			iterator.current ??= repo.listCommits();
			const size = commits.current.length === 0 ? pages.first : pages.next;
			let error: unknown = null;
			try {
				for (let i = 0; i < size; i++) {
					const next = await iterator.current.next();
					if (next.done) {
						finished.current = true;
						break;
					}
					commits.current.push(next.value);
				}
			} catch (e) {
				error = e;
				finished.current = true;
			}
			busy.current = false;
			setState({
				count: commits.current.length,
				done: finished.current,
				loading: false,
				error
			});
		})();
	}, [repo, pages.first, pages.next]);

	useEffect(() => {
		loadMore();
		return () => {
			void iterator.current?.return(undefined);
		};
	}, [loadMore]);

	return {commits: commits.current, ...state, loadMore};
}

export interface RefState {
	byCommit: Map<string, Ref[]>;
	head: RefList['head'] | null;
}

export function useRefs(repo: RepositoryApi): RefState {
	const [state, setState] = useState<RefState>({
		byCommit: new Map(),
		head: null
	});
	useEffect(() => {
		let live = true;
		repo.listRefs().then(
			({head, refs}) => live && setState({byCommit: refsByCommit(refs), head}),
			// Without refs the log still works; badges are simply missing.
			() => undefined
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

const CACHE_SIZE = 50;

/**
 * Details and diff of the selected commit. Waits `delay` ms after the selection settles so that
 * holding down j does not start a git process per commit. Results are cached by hash.
 */
export function useCommitDetails(
	repo: RepositoryApi,
	hash: string | null,
	delay = 60
): DetailState {
	const cache = useRef(new Map<string, DetailState>());
	const [, setVersion] = useState(0);

	useEffect(() => {
		if (!hash || cache.current.has(hash)) return;
		let live = true;
		const store = (state: DetailState) => {
			const map = cache.current;
			map.set(hash, state);
			if (map.size > CACHE_SIZE) map.delete(map.keys().next().value!);
			if (live) setVersion((v) => v + 1);
		};
		const timer = setTimeout(() => {
			Promise.all([repo.getCommit(hash), repo.getDiff(hash)]).then(
				([details, diff]) => store({status: 'ready', details, diff}),
				(error: unknown) => store({status: 'error', error})
			);
		}, delay);
		return () => {
			live = false;
			clearTimeout(timer);
		};
	}, [repo, hash, delay]);

	return (hash && cache.current.get(hash)) || {status: 'loading'};
}

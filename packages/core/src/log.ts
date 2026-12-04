// What to list: which revisions, and which filters, expressed the way `git log` takes them. Each
// field maps to one git option, so a query lists exactly the commits the same `git log` would.

import {InvalidQueryError} from './errors.js';

export interface LogQuery {
	/**
	 * Revisions as `git log` takes them: branches, tags, hashes, ranges (`a..b`, `a...b`) and
	 * exclusions (`^a`). Default: HEAD, unless `all` is set.
	 */
	revisions?: readonly string[];
	/** Every ref plus HEAD, like `git log --all`. */
	all?: boolean;
	/** `--author`: a regular expression matched against "Name <email>". */
	author?: string;
	/** `--since`: any date git understands, such as "2024-01-31" or "2 weeks ago". */
	since?: string;
	/** `--until`: any date git understands. */
	until?: string;
	/** `--grep`: a regular expression matched against the commit message. */
	grep?: string;
	/** `--regexp-ignore-case`, for `author` and `grep`. */
	ignoreCase?: boolean;
	/** `-S`: commits that change how many times this string occurs. */
	pickaxe?: string;
	/** `-G`: commits whose added or removed lines match this regular expression. */
	pickaxeRegex?: string;
	/** Only commits that touch these paths (`-- <path>...`). */
	paths?: readonly string[];
	/** `--follow`: keep following the single path in `paths` across renames. */
	follow?: boolean;
}

const set = (value: string | undefined): value is string =>
	value !== undefined && value !== '';

/**
 * The `git log` arguments for a query, split so the caller can put options before
 * `--end-of-options` and revisions after it. Empty strings count as unset, so a form can pass its
 * fields as they are. Fails with InvalidQueryError for combinations git would reject.
 */
export function logArgs(query: LogQuery): {
	options: string[];
	revisions: string[];
	paths: string[];
} {
	const paths = (query.paths ?? []).filter(set);
	if (query.follow && paths.length !== 1) {
		throw new InvalidQueryError('Following renames needs exactly one path.');
	}
	const options: string[] = [];
	// Each value is attached to its option in one argument, so it can never be read as an option.
	if (set(query.author)) options.push(`--author=${query.author}`);
	if (set(query.since)) options.push(`--since=${query.since}`);
	if (set(query.until)) options.push(`--until=${query.until}`);
	if (set(query.grep)) options.push(`--grep=${query.grep}`);
	if (query.ignoreCase) options.push('--regexp-ignore-case');
	if (set(query.pickaxe)) options.push(`-S${query.pickaxe}`);
	if (set(query.pickaxeRegex)) options.push(`-G${query.pickaxeRegex}`);
	if (query.follow) options.push('--follow');
	if (query.all) options.push('--all');

	const revisions = (query.revisions ?? []).filter(set);
	if (revisions.length === 0 && !query.all) revisions.push('HEAD');
	return {options, revisions, paths};
}

/** True when the query narrows the history beyond choosing revisions. */
export function hasFilters(query: LogQuery): boolean {
	return (
		[
			query.author,
			query.since,
			query.until,
			query.grep,
			query.pickaxe,
			query.pickaxeRegex
		].some(set) || (query.paths ?? []).some(set)
	);
}

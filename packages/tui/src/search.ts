// `/` search over the commits already loaded.

import type {Commit, Ref} from '@gitdiff/core';

/** Case-insensitive match against the subject, author, hash prefix and ref names. */
export function commitMatches(
	commit: Commit,
	refs: readonly Ref[],
	term: string
): boolean {
	const needle = term.toLowerCase();
	if (!needle) return false;
	return (
		commit.subject.toLowerCase().includes(needle) ||
		commit.author.name.toLowerCase().includes(needle) ||
		commit.author.email.toLowerCase().includes(needle) ||
		commit.hash.startsWith(needle) ||
		refs.some((r) => r.shortName.toLowerCase().includes(needle))
	);
}

/**
 * Index of the next match after `from` in `direction`, wrapping around the loaded commits, or -1.
 * The commit at `from` is checked last, so searching again from a match finds the next one.
 */
export function findMatch(
	commits: readonly Commit[],
	refsOf: (hash: string) => readonly Ref[],
	term: string,
	from: number,
	direction: 1 | -1
): number {
	const total = commits.length;
	for (let step = 1; step <= total; step++) {
		const i = (((from + direction * step) % total) + total) % total;
		const commit = commits[i]!;
		if (commitMatches(commit, refsOf(commit.hash), term)) return i;
	}
	return -1;
}

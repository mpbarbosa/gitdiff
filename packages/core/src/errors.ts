// Every failure the data layer reports on purpose is a GitError subclass, so the UI can show a
// clear message for each case instead of git's stderr.

export class GitError extends Error {
	override name = 'GitError';
}

/** The git executable could not be started. */
export class GitNotFoundError extends GitError {
	override name = 'GitNotFoundError';
	constructor(readonly binary: string) {
		super(`Could not run "${binary}". Is git installed and on your PATH?`);
	}
}

export class GitTooOldError extends GitError {
	override name = 'GitTooOldError';
	constructor(
		readonly version: string,
		readonly minimum: string
	) {
		super(`git ${version} is too old; gitdiff needs git ${minimum} or newer.`);
	}
}

export class NotARepositoryError extends GitError {
	override name = 'NotARepositoryError';
	constructor(
		readonly path: string,
		/** git's own explanation, for example a `safe.directory` ownership refusal. */
		readonly detail = ''
	) {
		super(`Not a git repository: ${path}${detail ? ` (${detail})` : ''}`);
	}
}

/** The repository has no commits at all. */
export class EmptyRepositoryError extends GitError {
	override name = 'EmptyRepositoryError';
	constructor(readonly path: string) {
		super(`The repository has no commits yet: ${path}`);
	}
}

/** A ref, hash or revision expression that does not name a commit in this repository. */
export class UnknownRevisionError extends GitError {
	override name = 'UnknownRevisionError';
	constructor(readonly revision: string) {
		super(`Unknown revision: ${revision}`);
	}
}

/** Filters git cannot use: an invalid regular expression, or options that do not combine. */
export class InvalidQueryError extends GitError {
	override name = 'InvalidQueryError';
}

/** Two commits compared from their merge base (`A...B`) have no common ancestor. */
export class NoMergeBaseError extends GitError {
	override name = 'NoMergeBaseError';
	constructor(
		readonly from: string,
		readonly to: string
	) {
		super(`${from} and ${to} have no common ancestor`);
	}
}

/** Staged and uncommitted changes need a working tree, which a bare repository has none of. */
export class NoWorkTreeError extends GitError {
	override name = 'NoWorkTreeError';
	constructor(readonly path: string) {
		super(`This repository has no working tree: ${path}`);
	}
}

/** A value passed where a full commit hash was required. */
export class InvalidHashError extends GitError {
	override name = 'InvalidHashError';
	constructor(readonly value: string) {
		super(`Not a full commit hash: ${value}`);
	}
}

/** git exited with an error the data layer does not explain more specifically. */
export class GitCommandError extends GitError {
	override name = 'GitCommandError';
	constructor(
		readonly args: readonly string[],
		readonly exitCode: number | null,
		readonly stderr: string
	) {
		super(`git ${args[0] ?? ''} failed (exit ${exitCode}): ${stderr.trim()}`);
	}
}

// Git access, parsing and graph layout. Nothing in this package may import UI code.

export {openRepository, Repository} from './repository.js';
export type {
	DiffOptions,
	ListCommitsOptions,
	OpenOptions
} from './repository.js';
export {hasFilters, logArgs} from './log.js';
export type {LogQuery} from './log.js';
export {refsByCommit} from './refs.js';
export {sanitizeForTerminal} from './sanitize.js';
export type {SanitizeOptions} from './sanitize.js';
export {MIN_GIT_VERSION} from './git.js';
export {
	EmptyRepositoryError,
	GitCommandError,
	GitError,
	GitNotFoundError,
	GitTooOldError,
	InvalidHashError,
	InvalidQueryError,
	NotARepositoryError,
	UnknownRevisionError
} from './errors.js';
export type * from './types.js';

export const VERSION = '0.0.0';

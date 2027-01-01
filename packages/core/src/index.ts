// Git access, parsing and graph layout. Nothing in this package may import UI code.

export {openRepository, Repository} from './repository.js';
export type {
	CompareOptions,
	DiffOptions,
	ListCommitsOptions,
	OpenOptions
} from './repository.js';
export {drawsGraph, hasFilters, logArgs} from './log.js';
export {
	CROSS,
	DOWN,
	GraphLayout,
	layoutGraph,
	LEFT,
	NODE,
	readEdges,
	RIGHT,
	UP
} from './graph.js';
export type {GraphOptions, GraphRow} from './graph.js';
export {diffWords, pairChangedLines, tokenize} from './words.js';
export type {WordDiff, WordSpan} from './words.js';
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
	NoMergeBaseError,
	NotARepositoryError,
	NoWorkTreeError,
	UnknownRevisionError
} from './errors.js';
export type * from './types.js';

export const VERSION = '0.0.0';

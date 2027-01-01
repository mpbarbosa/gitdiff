// Data returned by the git layer. Strings are exactly what git stored, decoded as UTF-8 (invalid
// bytes become U+FFFD). They are NOT safe to print: pass them through sanitizeForTerminal first.

export interface Signature {
	name: string;
	email: string;
	/** Seconds since the Unix epoch. */
	time: number;
}

export interface Commit {
	/** Full hash: 40 hex characters, or 64 in a SHA-256 repository. */
	hash: string;
	/**
	 * Empty for a root commit; two or more for a merge. From `listCommits` with `rewriteParents`
	 * and a path filter, these are the rewritten parents (see there), not the real ones.
	 */
	parents: string[];
	author: Signature;
	committer: Signature;
	/** First paragraph of the message, joined onto one line. */
	subject: string;
}

export type FileStatus =
	| 'added'
	| 'modified'
	| 'deleted'
	| 'renamed'
	| 'copied'
	| 'typechange'
	| 'unmerged'
	| 'unknown';

/** One file in a commit's change list. */
export interface FileChange {
	status: FileStatus;
	/** Path after the change (for a deletion, the path that was deleted). */
	path: string;
	/** Path before the change. Differs from `path` only for renames and copies. */
	oldPath: string;
	/** Similarity percentage for renames and copies. */
	similarity?: number;
	/** Octal file modes; "000000" when the file does not exist on that side. */
	oldMode: string;
	newMode: string;
	/** Lines added and deleted; both null for binary files. */
	additions: number | null;
	deletions: number | null;
	binary: boolean;
}

export interface CommitDetails extends Commit {
	/** The whole message as stored, subject included. */
	message: string;
	/** The message after the subject paragraph. */
	body: string;
	/**
	 * Files changed relative to the first parent (for a root commit, everything it adds). A merge
	 * therefore shows what it brought into the branch it was merged into.
	 */
	files: FileChange[];
}

export type RefKind = 'branch' | 'remote' | 'tag' | 'other';

export interface Ref {
	/** Full name, for example "refs/heads/main". */
	name: string;
	/** Name without its namespace prefix, for example "main" or "origin/main". */
	shortName: string;
	kind: RefKind;
	/** The object the ref points at: a commit, or a tag object for annotated tags. */
	target: string;
	/** The commit the ref resolves to, or null when it points at a tree or blob. */
	commit: string | null;
	/** For symbolic refs such as refs/remotes/origin/HEAD, the ref they point at. */
	symref?: string;
}

export type Head =
	| {type: 'branch'; ref: string; commit: string}
	| {type: 'detached'; commit: string}
	/** On a branch with no commits yet, as in a new repository. */
	| {type: 'unborn'; ref: string};

export interface RefList {
	head: Head;
	refs: Ref[];
}

export type DiffLineType = 'context' | 'add' | 'delete';

export interface DiffLine {
	type: DiffLineType;
	/** The line without its leading marker or line ending. */
	content: string;
	/** Line number in the old file; null for added lines. */
	oldLine: number | null;
	/** Line number in the new file; null for deleted lines. */
	newLine: number | null;
	/** Set when the line is the last in its file and has no trailing newline. */
	noNewlineAtEnd?: true;
}

export interface Hunk {
	/** The whole `@@ ... @@` line. */
	header: string;
	oldStart: number;
	oldLines: number;
	newStart: number;
	newLines: number;
	/** Function or section name git printed after the second `@@`; may be empty. */
	section: string;
	lines: DiffLine[];
}

export interface FileDiff {
	status: FileStatus;
	/** Null when the file did not exist before (added). */
	oldPath: string | null;
	/** Null when the file no longer exists (deleted). */
	newPath: string | null;
	oldMode?: string;
	newMode?: string;
	similarity?: number;
	/** Full object ids of the file before and after; all zeros on a side where it is missing. */
	oldBlob?: string;
	newBlob?: string;
	binary: boolean;
	/** For binary files: size in bytes before and after, null on a side where it is missing. */
	oldSize?: number | null;
	newSize?: number | null;
	hunks: Hunk[];
}

/** Two revisions compared: the commits compared and what changed between them. */
export interface Comparison {
	/** The commit compared from: the first revision, or the merge base with `mergeBase`. */
	base: string;
	/** The commit compared to. */
	target: string;
	files: FileChange[];
	diff: FileDiff[];
}

/** The two states of a repository's files that are not commits. */
export type WorkingSide = 'index' | 'worktree';

/** How many files have changes that are not committed, as `git diff --name-only` counts them. */
export interface WorkingStatus {
	/** Files that differ between HEAD and the index: what `git diff --cached` lists. */
	staged: number;
	/** Files that differ between HEAD and the working tree: what `git diff HEAD` lists. */
	uncommitted: number;
}

/** A commit or the index compared with the index or the working tree. */
export interface WorkingComparison {
	/** What is compared from: a commit, or the index (only when `to` is the working tree). */
	from: 'commit' | 'index';
	/**
	 * The commit compared from (the merge base with `mergeBase`). Null when comparing from the
	 * index, or from HEAD before its first commit, which compares from an empty tree.
	 */
	base: string | null;
	to: WorkingSide;
	files: FileChange[];
	diff: FileDiff[];
}

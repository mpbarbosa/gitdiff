// The public entry point: open a repository, then list commits and refs and read commits and
// diffs. Every method is read-only.

import {stat} from 'node:fs/promises';
import {resolve} from 'node:path';
import {
	CommitStreamParser,
	DETAIL_FORMAT,
	LIST_FORMAT,
	parseCommitDetails
} from './commits.js';
import {parseFileChanges, parseUnifiedDiff} from './diff.js';
import {
	EmptyRepositoryError,
	GitCommandError,
	InvalidQueryError,
	GitError,
	InvalidHashError,
	NoMergeBaseError,
	NotARepositoryError,
	UnknownRevisionError
} from './errors.js';
import {decode, ensureGitVersion, Git} from './git.js';
import {logArgs, type LogQuery} from './log.js';
import {parseRefs, REF_FORMAT} from './refs.js';
import type {
	Commit,
	CommitDetails,
	Comparison,
	FileChange,
	FileDiff,
	Head,
	RefList
} from './types.js';

export interface OpenOptions {
	/** The git executable to run. Default "git". */
	git?: string;
}

export interface ListCommitsOptions extends LogQuery {
	/** Commits to skip from the start. */
	skip?: number;
	/** Most commits to return. Unlimited by default. */
	limit?: number;
	/**
	 * List parents the way `git log --parents` and `--graph` do. With a path filter, each commit's
	 * parents become the nearest listed ancestors that touch the paths, so a graph stays
	 * connected. Without paths it changes nothing.
	 */
	rewriteParents?: boolean;
}

export interface DiffOptions {
	/** Only diff these files. Pass both paths of a rename to keep it paired. */
	paths?: readonly string[];
	/** Ignore changes in whitespace, like `git diff -w`. */
	ignoreWhitespace?: boolean;
	/**
	 * Show every line of each changed text file, not only the changes and three lines around them:
	 * each file then has one hunk holding the whole file before and after. Changes nothing for
	 * files with no changed lines (a pure rename, a mode change) or for binary files.
	 */
	wholeFiles?: boolean;
}

export interface CompareOptions extends DiffOptions {
	/**
	 * Compare from the merge base of the two revisions, like `git diff A...B`: what `to` changed
	 * since it split from `from`. Default: compare the two directly, like `git diff A B`.
	 */
	mergeBase?: boolean;
}

const FULL_HASH = /^[0-9a-f]{40}([0-9a-f]{24})?$/;

function assertHash(hash: string): void {
	if (!FULL_HASH.test(hash)) throw new InvalidHashError(hash);
}

function assertCount(name: string, value: number | undefined): void {
	if (value !== undefined && !(Number.isSafeInteger(value) && value >= 0)) {
		throw new RangeError(
			`${name} must be a non-negative integer, got ${value}`
		);
	}
}

/** Diff options shared by every diff-tree call: no external programs, fixed prefixes. */
const DIFF_TREE = [
	'diff-tree',
	'-r',
	// Renames, and copies from files changed in the same diff, as `git diff -M -C` finds them.
	'-M',
	'-C',
	'--no-color',
	'--no-ext-diff',
	'--no-textconv'
];

/**
 * Context for `wholeFiles`: more lines than any file has. Not INT_MAX: git merges two hunks when
 * the gap between them is up to twice the context, and that sum must still fit in a signed 32-bit
 * int on builds where xdiff's `long` is 32 bits.
 */
const WHOLE_FILE_CONTEXT = 1_000_000_000;

/** The revision and option part of a diff-tree call: `from` null means a root commit. */
function diffArgs(
	from: string | null,
	to: string,
	options: DiffOptions
): string[] {
	// Options must come before --end-of-options; everything after it is a revision.
	return [
		'--no-commit-id',
		...(options.ignoreWhitespace ? ['--ignore-all-space'] : []),
		...(from ? [] : ['--root']),
		'--end-of-options',
		...(from ? [from, to] : [to]),
		'--',
		...(options.paths ?? [])
	];
}

/**
 * Opens the repository containing `path` (default: the current directory). Fails with
 * GitNotFoundError, GitTooOldError or NotARepositoryError.
 */
export async function openRepository(
	path = process.cwd(),
	options: OpenOptions = {}
): Promise<Repository> {
	const absolute = resolve(path);
	const info = await stat(absolute).catch(() => null);
	if (!info?.isDirectory())
		throw new NotARepositoryError(absolute, 'no such directory');

	const git = new Git(absolute, options.git);
	await ensureGitVersion(git);
	const result = await git.tryRun([
		'rev-parse',
		'--absolute-git-dir',
		'--is-bare-repository'
	]);
	if (result.exitCode !== 0) {
		const detail = result.stderr
			.replace(/^fatal: /, '')
			.split('\n')[0]!
			.trim();
		throw new NotARepositoryError(absolute, detail);
	}
	const [gitDir, bare] = decode(result.stdout).trim().split('\n') as [
		string,
		string
	];
	return new Repository(git, gitDir, bare === 'true');
}

export class Repository {
	/** Parent hashes by commit hash. Commits never change, so entries never go stale. */
	private readonly parents = new Map<string, string[]>();

	constructor(
		private readonly git: Git,
		/** Absolute path of the .git directory (or of the repository itself, when bare). */
		readonly gitDir: string,
		readonly bare: boolean
	) {}

	/** The directory git runs in: the one passed to openRepository. */
	get path(): string {
		return this.git.cwd;
	}

	/**
	 * Streams the commits a query selects, newest first, as git produces them: the same commits as
	 * `git log` with the same revisions and filters. Stop early with `break`; git is stopped too.
	 * Fails with EmptyRepositoryError, UnknownRevisionError or InvalidQueryError.
	 */
	async *listCommits(options: ListCommitsOptions = {}): AsyncGenerator<Commit> {
		const {skip, limit} = options;
		assertCount('skip', skip);
		assertCount('limit', limit);
		const {options: filters, revisions, paths} = logArgs(options);
		if (limit === 0) return;
		const args = [
			'log',
			'--no-color',
			// -S and -G read diffs; never let a textconv driver run a program to produce them.
			'--no-textconv',
			'--no-ext-diff',
			LIST_FORMAT,
			...(options.rewriteParents ? ['--parents'] : []),
			...(skip ? [`--skip=${skip}`] : []),
			...(limit !== undefined ? [`--max-count=${limit}`] : []),
			...filters,
			'--end-of-options',
			...revisions,
			'--',
			...paths
		];
		const parser = new CommitStreamParser();
		// Rewritten parents are not the ones to diff against, so they must not reach the cache.
		const realParents = !(options.rewriteParents && paths.length);
		try {
			for await (const chunk of this.git.stream(args)) {
				for (const commit of parser.push(chunk)) {
					if (realParents) this.parents.set(commit.hash, commit.parents);
					yield commit;
				}
			}
		} catch (error) {
			throw await this.explain(error, revisions);
		}
		parser.end();
	}

	/** Every ref, plus where HEAD is. */
	async listRefs(): Promise<RefList> {
		const [refs, symbolic, resolved] = await Promise.all([
			this.git.run(['for-each-ref', REF_FORMAT]),
			this.git.tryRun(['symbolic-ref', '--quiet', 'HEAD']),
			this.git.tryRun(['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'])
		]);
		const ref = symbolic.exitCode === 0 ? decode(symbolic.stdout).trim() : null;
		const commit =
			resolved.exitCode === 0 ? decode(resolved.stdout).trim() : null;
		let head: Head;
		if (ref && commit) head = {type: 'branch', ref, commit};
		else if (ref) head = {type: 'unborn', ref};
		else if (commit) head = {type: 'detached', commit};
		else throw new GitError('HEAD is neither a branch nor a commit');
		return {head, refs: parseRefs(refs)};
	}

	/**
	 * Metadata, full message and changed files of one commit, given its full hash. With
	 * `ignoreWhitespace`, files whose only changes are whitespace are still listed, with no lines
	 * added or deleted, as `git diff -w --numstat` counts them.
	 */
	async getCommit(
		hash: string,
		options: DiffOptions = {}
	): Promise<CommitDetails> {
		assertHash(hash);
		let output: Buffer;
		try {
			output = await this.git.run([
				'log',
				'-1',
				'--no-color',
				DETAIL_FORMAT,
				'--end-of-options',
				hash,
				'--'
			]);
		} catch (error) {
			throw await this.explain(error, [hash]);
		}
		const details = parseCommitDetails(output);
		this.parents.set(hash, details.parents);
		const files = await this.fileChanges(
			details.parents[0] ?? null,
			hash,
			options
		);
		return {...details, files};
	}

	/**
	 * The commit's patch against its first parent (for a root commit, against nothing), parsed into
	 * files, hunks and lines.
	 */
	async getDiff(hash: string, options: DiffOptions = {}): Promise<FileDiff[]> {
		assertHash(hash);
		const parents = await this.parentsOf(hash);
		return this.patch(parents[0] ?? null, hash, options);
	}

	/**
	 * Compares two revisions (branches, tags, hashes, anything `git rev-parse` resolves to a
	 * commit), like `git diff from to`, or `git diff from...to` with `mergeBase`. Fails with
	 * UnknownRevisionError, or NoMergeBaseError when `mergeBase` is set and there is none.
	 */
	async compare(
		from: string,
		to: string,
		options: CompareOptions = {}
	): Promise<Comparison> {
		const [a, b] = await Promise.all([this.resolve(from), this.resolve(to)]);
		let base = a;
		if (options.mergeBase) {
			const result = await this.git.tryRun([
				'merge-base',
				'--end-of-options',
				a,
				b
			]);
			if (result.exitCode !== 0) throw new NoMergeBaseError(from, to);
			base = decode(result.stdout).trim();
		}
		const [files, diff] = await Promise.all([
			this.fileChanges(base, b, options),
			this.patch(base, b, options)
		]);
		return {base, target: b, files, diff};
	}

	/** The full hash of the commit a revision names. */
	private async resolve(revision: string): Promise<string> {
		const result = await this.git.tryRun([
			'rev-parse',
			'--verify',
			'--quiet',
			'--end-of-options',
			`${revision}^{commit}`
		]);
		if (result.exitCode !== 0) throw new UnknownRevisionError(revision);
		return decode(result.stdout).trim();
	}

	private async fileChanges(
		from: string | null,
		to: string,
		options: DiffOptions
	): Promise<FileChange[]> {
		return parseFileChanges(
			await this.git.run([
				...DIFF_TREE,
				'-z',
				'--raw',
				'--numstat',
				'--no-abbrev',
				...diffArgs(from, to, options)
			])
		);
	}

	private async patch(
		from: string | null,
		to: string,
		options: DiffOptions
	): Promise<FileDiff[]> {
		const output = await this.git.run([
			...DIFF_TREE,
			'-p',
			'--full-index',
			'--src-prefix=a/',
			'--dst-prefix=b/',
			...(options.wholeFiles ? [`--unified=${WHOLE_FILE_CONTEXT}`] : []),
			...diffArgs(from, to, options)
		]);
		const files = parseUnifiedDiff(decode(output));
		await Promise.all(
			files
				.filter((file) => file.binary)
				.map(async (file) => {
					[file.oldSize, file.newSize] = await Promise.all([
						this.blobSize(file.oldBlob),
						this.blobSize(file.newBlob)
					]);
				})
		);
		return files;
	}

	/** Size in bytes of a blob, or null when that side of the diff has no file. */
	private async blobSize(blob: string | undefined): Promise<number | null> {
		if (!blob || /^0+$/.test(blob)) return null;
		const output = await this.git.run([
			'cat-file',
			'-s',
			'--end-of-options',
			blob
		]);
		return Number(decode(output).trim());
	}

	private async parentsOf(hash: string): Promise<string[]> {
		const cached = this.parents.get(hash);
		if (cached) return cached;
		let output: Buffer;
		try {
			output = await this.git.run([
				'log',
				'-1',
				'--format=%P',
				'--end-of-options',
				hash,
				'--'
			]);
		} catch (error) {
			throw await this.explain(error, [hash]);
		}
		const text = decode(output).trim();
		const parents = text ? text.split(' ') : [];
		this.parents.set(hash, parents);
		return parents;
	}

	/** Turns a failed git command about `revisions` into the most specific error that fits. */
	private async explain(
		error: unknown,
		revisions: readonly string[]
	): Promise<unknown> {
		if (!(error instanceof GitCommandError)) return error;
		for (const revision of revisions) {
			// A full hash always "parses", so check that it names a commit. Anything else goes
			// through --revs-only, which also understands ranges such as a..b and ^a.
			const check = FULL_HASH.test(revision)
				? ['--verify', '--quiet', '--end-of-options', `${revision}^{commit}`]
				: ['--revs-only', '--end-of-options', revision, '--'];
			const result = await this.git.tryRun(['rev-parse', ...check]);
			if (result.exitCode === 0) continue;
			const anyRef = await this.git.run([
				'for-each-ref',
				'--count=1',
				'--format=x'
			]);
			if (anyRef.length === 0) return new EmptyRepositoryError(this.path);
			return new UnknownRevisionError(revision);
		}
		// "fatal: command line, '[': Invalid regular expression" from --grep, --author or -G.
		const regex = /^fatal: command line, '(.*)': (.*)$/m.exec(error.stderr);
		if (regex) return new InvalidQueryError(`${regex[2]}: ${regex[1]}`);
		return error;
	}
}

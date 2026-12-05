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
	NotARepositoryError,
	UnknownRevisionError
} from './errors.js';
import {decode, ensureGitVersion, Git} from './git.js';
import {logArgs, type LogQuery} from './log.js';
import {parseRefs, REF_FORMAT} from './refs.js';
import type {Commit, CommitDetails, FileDiff, Head, RefList} from './types.js';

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
	'-M',
	'--no-color',
	'--no-ext-diff',
	'--no-textconv'
];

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

	/** Metadata, full message and changed files of one commit, given its full hash. */
	async getCommit(hash: string): Promise<CommitDetails> {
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
		const files = parseFileChanges(
			await this.git.run([
				...DIFF_TREE,
				'-z',
				'--raw',
				'--numstat',
				'--no-abbrev',
				...this.diffRange(hash, details.parents)
			])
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
		const patch = await this.git.run([
			...DIFF_TREE,
			'-p',
			'--src-prefix=a/',
			'--dst-prefix=b/',
			...this.diffRange(hash, parents, options.paths)
		]);
		return parseUnifiedDiff(decode(patch));
	}

	private diffRange(
		hash: string,
		parents: string[],
		paths: readonly string[] = []
	): string[] {
		// Options must come before --end-of-options; everything after it is a revision.
		const [options, commits] = parents[0]
			? [[], [parents[0], hash]]
			: [['--root'], [hash]];
		return [
			'--no-commit-id',
			...options,
			'--end-of-options',
			...commits,
			'--',
			...paths
		];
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

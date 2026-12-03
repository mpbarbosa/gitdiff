// The only place that starts git. Every call goes through execFile-style argument arrays (no
// shell), with config and environment pinned so user settings cannot change the output we parse,
// run other programs, or write to the repository.

import {spawn, type ChildProcessWithoutNullStreams} from 'node:child_process';
import {GitCommandError, GitNotFoundError, GitTooOldError} from './errors.js';

/** `--end-of-options` arrived in git 2.24. */
export const MIN_GIT_VERSION = '2.24.0';

/**
 * Passed as `-c` to every command. Each one overrides a setting that would change output we parse
 * or make git do more than read.
 */
const CONFIG = [
	'core.quotePath=false',
	'color.ui=never',
	'i18n.logOutputEncoding=UTF-8',
	'log.showSignature=false',
	'core.fsmonitor=false'
].flatMap((setting) => ['-c', setting]);

/** Variables that would point git at a different repository than the one we opened. */
const REPOSITORY_VARIABLES = [
	'GIT_DIR',
	'GIT_WORK_TREE',
	'GIT_INDEX_FILE',
	'GIT_OBJECT_DIRECTORY',
	'GIT_ALTERNATE_OBJECT_DIRECTORIES',
	'GIT_COMMON_DIR',
	'GIT_NAMESPACE',
	'GIT_PREFIX'
];

function gitEnv(): NodeJS.ProcessEnv {
	const env = {...process.env};
	for (const name of REPOSITORY_VARIABLES) delete env[name];
	return {
		...env,
		// Never take locks or refresh the index: the viewer must not write to the repository.
		GIT_OPTIONAL_LOCKS: '0',
		GIT_TERMINAL_PROMPT: '0',
		// Paths we pass are file names, never pathspec magic such as `:(glob)`.
		GIT_LITERAL_PATHSPECS: '1',
		GIT_PAGER: 'cat',
		PAGER: 'cat',
		// English messages, so errors read the same everywhere. Output bytes are unaffected.
		LC_ALL: 'C'
	};
}

export class Git {
	constructor(
		readonly cwd: string,
		readonly binary = 'git'
	) {}

	private spawn(args: readonly string[]): ChildProcessWithoutNullStreams {
		return spawn(this.binary, [...CONFIG, ...args], {
			cwd: this.cwd,
			env: gitEnv(),
			stdio: ['ignore', 'pipe', 'pipe'],
			windowsHide: true
		}) as unknown as ChildProcessWithoutNullStreams;
	}

	private exitOf(
		child: ChildProcessWithoutNullStreams
	): Promise<number | null> {
		const exit = new Promise<number | null>((resolve, reject) => {
			child.once('error', (error: NodeJS.ErrnoException) =>
				reject(
					error.code === 'ENOENT' ? new GitNotFoundError(this.binary) : error
				)
			);
			child.once('close', (code) => resolve(code));
		});
		// The rejection is awaited later; this stops Node reporting it as unhandled meanwhile.
		exit.catch(() => undefined);
		return exit;
	}

	/** Runs git and returns stdout. Throws GitCommandError on a non-zero exit. */
	async run(args: readonly string[]): Promise<Buffer> {
		const result = await this.tryRun(args);
		if (result.exitCode !== 0)
			throw new GitCommandError(args, result.exitCode, result.stderr);
		return result.stdout;
	}

	/** Runs git and reports the exit code instead of throwing on failure. */
	async tryRun(
		args: readonly string[]
	): Promise<{stdout: Buffer; stderr: string; exitCode: number | null}> {
		const child = this.spawn(args);
		const exit = this.exitOf(child);
		const stdout: Buffer[] = [];
		const stderr: Buffer[] = [];
		child.stdout.on('data', (chunk: Buffer) => stdout.push(chunk));
		child.stderr.on('data', (chunk: Buffer) => stderr.push(chunk));
		const exitCode = await exit;
		return {
			stdout: Buffer.concat(stdout),
			stderr: Buffer.concat(stderr).toString('utf8'),
			exitCode
		};
	}

	/**
	 * Runs git and yields stdout as it arrives. Stopping early (a `break` in `for await`) kills git.
	 * Throws GitCommandError after the last chunk if git failed.
	 */
	async *stream(args: readonly string[]): AsyncGenerator<Buffer> {
		const child = this.spawn(args);
		const exit = this.exitOf(child);
		const stderr: Buffer[] = [];
		child.stderr.on('data', (chunk: Buffer) => stderr.push(chunk));
		let finished = false;
		try {
			for await (const chunk of child.stdout) yield chunk as Buffer;
			const exitCode = await exit;
			finished = true;
			if (exitCode !== 0) {
				throw new GitCommandError(
					args,
					exitCode,
					Buffer.concat(stderr).toString('utf8')
				);
			}
		} finally {
			if (!finished) child.kill();
		}
	}
}

/** "git version 2.39.3 (Apple Git-145)" → [2, 39, 3]. */
export function parseGitVersion(
	output: string
): [number, number, number] | null {
	const match = /git version (\d+)\.(\d+)(?:\.(\d+))?/.exec(output);
	if (!match) return null;
	return [Number(match[1]), Number(match[2]), Number(match[3] ?? 0)];
}

function compareVersions(a: readonly number[], b: readonly number[]): number {
	for (let i = 0; i < 3; i++) {
		const diff = (a[i] ?? 0) - (b[i] ?? 0);
		if (diff !== 0) return diff;
	}
	return 0;
}

const checkedBinaries = new Map<string, Promise<void>>();

/** Fails with GitNotFoundError or GitTooOldError. Runs once per executable per process. */
export function ensureGitVersion(git: Git): Promise<void> {
	let check = checkedBinaries.get(git.binary);
	if (!check) {
		check = (async () => {
			const output = (await git.run(['version'])).toString('utf8');
			const version = parseGitVersion(output);
			const minimum = parseGitVersion(`git version ${MIN_GIT_VERSION}`)!;
			if (!version || compareVersions(version, minimum) < 0) {
				throw new GitTooOldError(
					version ? version.join('.') : output.trim(),
					MIN_GIT_VERSION
				);
			}
		})();
		// A failed check is retried next time: the user may install or upgrade git meanwhile.
		check.catch(() => checkedBinaries.delete(git.binary));
		checkedBinaries.set(git.binary, check);
	}
	return check;
}

const decoder = new TextDecoder('utf-8');

/** Decodes git output. Invalid UTF-8 becomes U+FFFD rather than throwing. */
export function decode(bytes: Uint8Array): string {
	return decoder.decode(bytes);
}

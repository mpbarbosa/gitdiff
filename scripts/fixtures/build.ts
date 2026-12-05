// Builds throwaway git repositories covering the cases that history and diff parsers get wrong.
//
// Every repository is reproducible: identities, timestamps and config are pinned, so the same git
// version always produces the same object hashes. Nothing here reads the user's git config.

import {execFileSync} from 'node:child_process';
import {chmodSync, mkdirSync, rmSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {pathToFileURL} from 'node:url';

export const FIXTURE_NAMES = [
	'empty',
	'linear',
	'merges',
	'renames',
	'encoding',
	'hostile',
	'detached',
	'shallow',
	'tangled',
	'diffs'
] as const;

export type FixtureName = (typeof FIXTURE_NAMES)[number];

/** Seconds since the epoch of the first commit in every fixture: 2024-01-01T00:00:00Z. */
const EPOCH = 1_704_067_200;

const DEFAULT_AUTHOR = {name: 'Ana Lima', email: 'ana@example.com'};

export interface Identity {
	name: string;
	email: string;
}

export interface CommitOptions {
	author?: Identity;
	allowEmpty?: boolean;
	/** Extra `-c key=value` settings for this commit only. */
	config?: Record<string, string>;
}

/** A git environment with nothing inherited from the user or from an enclosing repository. */
function isolatedEnv(): NodeJS.ProcessEnv {
	const env: NodeJS.ProcessEnv = {};
	for (const [key, value] of Object.entries(process.env)) {
		if (!key.startsWith('GIT_')) env[key] = value;
	}
	return {
		...env,
		GIT_CONFIG_NOSYSTEM: '1',
		GIT_CONFIG_GLOBAL: '/dev/null',
		GIT_TERMINAL_PROMPT: '0',
		LC_ALL: 'C',
		TZ: 'UTC'
	};
}

export class FixtureRepo {
	private tick = 0;

	constructor(readonly dir: string) {}

	static init(dir: string): FixtureRepo {
		mkdirSync(dir, {recursive: true});
		const repo = new FixtureRepo(dir);
		repo.git('init', '--quiet', '--initial-branch=main');
		return repo;
	}

	/** Runs git in this repository. Returns stdout as raw bytes. */
	gitRaw(
		args: string[],
		env: NodeJS.ProcessEnv = {},
		input?: Uint8Array
	): Buffer {
		return execFileSync('git', args, {
			cwd: this.dir,
			env: {...isolatedEnv(), ...env},
			stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
			...(input === undefined ? {} : {input})
		});
	}

	git(...args: string[]): string {
		return this.gitRaw(args).toString('utf8').trimEnd();
	}

	write(path: string, content: string | Uint8Array): this {
		const full = join(this.dir, path);
		mkdirSync(dirname(full), {recursive: true});
		writeFileSync(full, content);
		return this;
	}

	remove(path: string): this {
		this.git('rm', '--quiet', '--', path);
		return this;
	}

	move(from: string, to: string): this {
		mkdirSync(dirname(join(this.dir, to)), {recursive: true});
		this.git('mv', '--', from, to);
		return this;
	}

	/** The timestamp the next commit or tag will get; every call advances the clock a minute. */
	private nextDate(): string {
		return `${EPOCH + 60 * this.tick++} +0000`;
	}

	/** Stages everything and commits. `message` may be bytes in the encoding set by `config`. */
	commit(message: string | Uint8Array, options: CommitOptions = {}): string {
		const author = options.author ?? DEFAULT_AUTHOR;
		const date = this.nextDate();
		const msgFile = join(this.dir, '.git', 'FIXTURE_MSG');
		writeFileSync(msgFile, message);
		const config = Object.entries(options.config ?? {}).flatMap(([k, v]) => [
			'-c',
			`${k}=${v}`
		]);
		this.git('add', '--all');
		this.gitRaw(
			[
				...config,
				'commit',
				'--quiet',
				'--no-verify',
				'--cleanup=verbatim',
				...(options.allowEmpty ? ['--allow-empty'] : []),
				'--file',
				msgFile
			],
			{
				GIT_AUTHOR_NAME: author.name,
				GIT_AUTHOR_EMAIL: author.email,
				GIT_AUTHOR_DATE: date,
				GIT_COMMITTER_NAME: DEFAULT_AUTHOR.name,
				GIT_COMMITTER_EMAIL: DEFAULT_AUTHOR.email,
				GIT_COMMITTER_DATE: date
			}
		);
		rmSync(msgFile);
		return this.git('rev-parse', 'HEAD');
	}

	/**
	 * Stages everything and writes the commit object by hand, bypassing `git commit`. Needed for
	 * messages git would rewrite: `git commit` turns invalid UTF-8 into Latin-1 characters.
	 */
	commitRaw(message: Uint8Array): string {
		this.git('add', '--all');
		const tree = this.git('write-tree');
		const parent = this.git('rev-parse', '--verify', 'HEAD');
		const ident = `${DEFAULT_AUTHOR.name} <${DEFAULT_AUTHOR.email}> ${this.nextDate()}`;
		const header = `tree ${tree}\nparent ${parent}\nauthor ${ident}\ncommitter ${ident}\n\n`;
		const object = Buffer.concat([Buffer.from(header), message]);
		const hash = this.gitRaw(
			['hash-object', '-t', 'commit', '-w', '--stdin'],
			{},
			object
		)
			.toString('utf8')
			.trim();
		this.git('update-ref', 'HEAD', hash);
		return hash;
	}

	/** Merges `branches` into the current branch with a merge commit (octopus when several). */
	merge(branches: string[], message: string): string {
		const date = this.nextDate();
		this.gitRaw(
			['merge', '--quiet', '--no-ff', '--no-edit', '-m', message, ...branches],
			{
				GIT_AUTHOR_NAME: DEFAULT_AUTHOR.name,
				GIT_AUTHOR_EMAIL: DEFAULT_AUTHOR.email,
				GIT_AUTHOR_DATE: date,
				GIT_COMMITTER_NAME: DEFAULT_AUTHOR.name,
				GIT_COMMITTER_EMAIL: DEFAULT_AUTHOR.email,
				GIT_COMMITTER_DATE: date
			}
		);
		return this.git('rev-parse', 'HEAD');
	}

	/** Annotated when `message` is given, lightweight otherwise. */
	tag(name: string, target: string, message?: string): void {
		if (message === undefined) {
			this.git('tag', name, target);
			return;
		}
		this.gitRaw(['tag', '--annotate', '--message', message, name, target], {
			GIT_COMMITTER_NAME: DEFAULT_AUTHOR.name,
			GIT_COMMITTER_EMAIL: DEFAULT_AUTHOR.email,
			GIT_COMMITTER_DATE: this.nextDate()
		});
	}

	switch(...args: string[]): void {
		this.git('switch', '--quiet', ...args);
	}
}

/** Deterministic bytes that git treats as binary (they include NUL). */
function binaryBlob(seed: number, length: number): Uint8Array {
	const bytes = new Uint8Array(length);
	let x = seed;
	for (let i = 0; i < length; i++) {
		x = (x * 1_103_515_245 + 12_345) >>> 0;
		bytes[i] = x >>> 24;
	}
	bytes[0] = 0;
	return bytes;
}

function lines(prefix: string, count: number): string {
	return Array.from(
		{length: count},
		(_, i) => `${prefix} line ${i + 1}\n`
	).join('');
}

const builders: Record<
	Exclude<FixtureName, 'shallow'>,
	(dir: string) => void
> = {
	/** `git init` and nothing else: no commits, HEAD points at an unborn branch. */
	empty(dir) {
		FixtureRepo.init(dir);
	},

	/**
	 * A straight line of commits: an empty commit, a very long subject, wide characters and emoji
	 * in names, subjects and paths, a lightweight and an annotated tag on commits other than HEAD.
	 */
	linear(dir) {
		const repo = FixtureRepo.init(dir);
		const first = repo
			.write('README.md', '# linear\n')
			.commit('Initial commit');
		const second = repo
			.write('src/main.ts', 'console.log("hi");\n')
			.commit('Add main entry point\n\nThe body has\nseveral lines.\n');
		repo.commit('Empty commit', {allowEmpty: true});
		repo
			.write('src/main.ts', 'console.log("hello");\n')
			.commit(`Long subject ${'x'.repeat(300)}`);
		repo
			.write('文档/说明.md', '中文内容\n')
			.write('emoji-🎉.txt', 'party\n')
			.commit('修复: 日本語のサブジェクト 🎉 👩‍💻 with wide characters', {
				author: {name: 'José 山田 🚀', email: 'jose@example.com'}
			});
		repo.tag('v0.1', first);
		repo.tag('v0.2', second, 'Release 0.2');
	},

	/** A regular merge of a feature branch, then an octopus merge of three branches. */
	merges(dir) {
		const repo = FixtureRepo.init(dir);
		repo.write('base.txt', 'base\n').commit('Base');
		repo.switch('--create', 'feature');
		repo.write('feature.txt', 'one\n').commit('Feature: first');
		repo.write('feature.txt', 'one\ntwo\n').commit('Feature: second');
		repo.switch('main');
		repo.write('base.txt', 'base\nmain\n').commit('Main moves on');
		repo.merge(['feature'], "Merge branch 'feature'");
		for (const name of ['octo-a', 'octo-b', 'octo-c']) {
			repo.switch('--create', name, 'main');
			repo.write(`${name}.txt`, `${name}\n`).commit(`Add ${name}`);
		}
		repo.switch('main');
		repo.merge(
			['octo-a', 'octo-b', 'octo-c'],
			'Octopus merge of three branches'
		);
		// A remote-tracking branch with a commit no local branch has.
		repo.switch('--create', 'review', 'feature');
		repo.write('feature.txt', 'one\ntwo\nreviewed\n').commit('Review: tidy');
		repo.git('update-ref', 'refs/remotes/origin/review', 'HEAD');
		repo.switch('main');
		repo.git('branch', '--delete', '--force', 'review');
	},

	/**
	 * Shapes a graph layout gets wrong: a criss-cross merge, a branch from an old commit merged
	 * much later, a second root merged in, and a merge whose parent another branch also leads to.
	 */
	tangled(dir) {
		const repo = FixtureRepo.init(dir);
		repo.write('a.txt', '1\n').commit('A1');
		repo.write('a.txt', '2\n').commit('A2');
		repo.switch('--create', 'old');
		repo.switch('main');
		repo.write('a.txt', '3\n').commit('A3');
		repo.switch('--create', 'x');
		const x1 = repo.write('x.txt', 'x\n').commit('X1');
		repo.switch('--create', 'y', 'main');
		const y1 = repo.write('y.txt', 'y\n').commit('Y1');
		// Criss-cross: each branch merges the other's first commit.
		repo.switch('x');
		repo.merge([y1], 'X2: merge Y1');
		repo.switch('y');
		repo.merge([x1], 'Y2: merge X1');
		repo.switch('old');
		repo.write('old.txt', 'old\n').commit('O1: on top of A2');
		repo.switch('--orphan', 'docs');
		repo.write('docs.txt', 'docs\n').commit('D1: unrelated root');
		repo.switch('main');
		repo.write('a.txt', '4\n').commit('A4');
		repo.merge(['x'], 'Merge x');
		repo.merge(['y'], 'Merge y');
		repo.merge(['old'], 'Merge old');
		repo.merge(['--allow-unrelated-histories', 'docs'], 'Merge docs');
		repo.write('a.txt', '5\n').commit('A5');
	},

	/**
	 * What diff display has to get right: a one-word edit, a re-indented block, a rewritten line, a
	 * whitespace-only change, a copy, a binary that changes size, a very large change, source in a
	 * few languages, and a side branch to compare against.
	 */
	diffs(dir) {
		const repo = FixtureRepo.init(dir);
		const app = (body: string, greeting = 'Hello') =>
			[
				"import {join} from 'node:path';",
				'',
				'/** Greets someone by name. */',
				'export function greet(name: string): string {',
				`	return \`${greeting}, \${name}!\`;`,
				'}',
				'',
				'export function paths(root: string): string[] {',
				body,
				'}',
				''
			].join('\n');
		const loop = [
			"	const out = ['a', 'b'].map((p) => join(root, p));",
			'	if (out.length > 1) {',
			"		console.log('many');",
			'	}',
			'	return out;'
		];
		repo
			.write('src/app.ts', app(loop.join('\n')))
			.write(
				'tools/build.py',
				'def build(target):\n    return target.upper()\n'
			)
			.write('config.json', '{\n  "name": "demo",\n  "debug": false\n}\n')
			.write('data/blob.bin', binaryBlob(7, 1000))
			.write('big.txt', lines('row', 600))
			.commit('Add sources');
		const base = repo.git('rev-parse', 'HEAD');

		// One word edited, a block re-indented, a line rewritten; a whitespace-only change in
		// build.py; a copy of app.ts (copies are found from files changed in the same commit); a
		// bigger binary; and every line of big.txt changed.
		const edited = [
			loop[0]!,
			'	if (out.length > 1)',
			'	{',
			"		console.log('many');",
			'	}',
			'	throw new Error(`no paths under ${root}`);'
		];
		repo
			.write('src/app.ts', app(edited.join('\n'), 'Hi'))
			.write('src/app-copy.ts', app(loop.join('\n')))
			.write(
				'tools/build.py',
				'def build(target):\n\treturn target.upper()   \n'
			)
			.write('data/blob.bin', binaryBlob(8, 1500))
			.write('big.txt', lines('changed row', 600))
			.commit('Edit words, whitespace and a binary');
		repo.move('config.json', 'settings.json');
		repo
			.write('settings.json', '{\n  "name": "demo",\n  "debug": true\n}\n')
			.commit('Rename the config');

		repo.switch('--create', 'topic', base);
		repo
			.write(
				'tools/build.py',
				'def build(target):\n    return target.lower()\n'
			)
			.commit('Topic: lower case');
		repo.switch('main');
	},

	/** Renames (exact and with edits), binary files, a deletion and a mode change. */
	renames(dir) {
		const repo = FixtureRepo.init(dir);
		repo
			.write('src/old-name.ts', lines('old', 20))
			.write('docs/guide.md', lines('guide', 10))
			.write('assets/logo.png', binaryBlob(1, 512))
			.write('script.sh', '#!/bin/sh\necho hi\n')
			.commit('Add files');
		repo.move('docs/guide.md', 'docs/handbook.md');
		repo.commit('Rename guide without changes');
		repo.move('src/old-name.ts', 'src/new-name.ts');
		repo.write('src/new-name.ts', lines('old', 19) + 'changed last line\n');
		repo.commit('Rename and edit a source file');
		repo
			.write('assets/logo.png', binaryBlob(2, 640))
			.commit('Replace binary logo');
		repo.git('update-index', '--chmod=+x', 'script.sh');
		chmodSync(join(dir, 'script.sh'), 0o755);
		repo.commit('Make script executable');
		repo.remove('assets/logo.png');
		repo.commit('Delete binary logo');
	},

	/**
	 * Messages that are not UTF-8: one declared as ISO-8859-1 (git re-encodes it on output) and
	 * one with invalid bytes and no encoding header (git passes the bytes through as they are).
	 */
	encoding(dir) {
		const repo = FixtureRepo.init(dir);
		repo.write('a.txt', 'a\n').commit('UTF-8 baseline: café');
		repo
			.write('b.txt', 'b\n')
			.commit(Buffer.from('Latin-1 subject: café com açúcar\n', 'latin1'), {
				config: {'i18n.commitEncoding': 'ISO-8859-1'}
			});
		repo
			.write('c.txt', 'c\n')
			.commitRaw(
				Buffer.concat([
					Buffer.from('Invalid UTF-8: '),
					Buffer.from([0xff, 0xfe, 0xc3]),
					Buffer.from('\n')
				])
			);
	},

	/**
	 * Data written to attack the viewer: ANSI and OSC escape sequences in a subject, a body and an
	 * author name, and refs whose names look like command-line options.
	 */
	hostile(dir) {
		const repo = FixtureRepo.init(dir);
		repo.write('a.txt', 'a\n').commit('Innocent first commit');
		const evil = repo
			.write('b.txt', 'b\n\x1b[31mred file content\x1b[0m\n')
			.commit(
				'Subject \x1b]0;pwned title\x07 with \x1b[2J clear screen\n\n' +
					'Body with OSC 52 clipboard write \x1b]52;c;cHduZWQ=\x07 and a bell \x07\n',
				{author: {name: 'Eve \x1b[31mRed\x1b[0m', email: 'eve@example.com'}}
			);
		repo.git('update-ref', 'refs/tags/--output=pwned', evil);
		repo.git('update-ref', 'refs/heads/-x', evil);
	},

	/** HEAD detached at a commit that a branch has since moved past. */
	detached(dir) {
		const repo = FixtureRepo.init(dir);
		repo.write('a.txt', '1\n').commit('One');
		const two = repo.write('a.txt', '2\n').commit('Two');
		repo.write('a.txt', '3\n').commit('Three');
		repo.switch('--detach', two);
	}
};

/**
 * Builds every fixture under `outDir`, replacing anything already there, and returns the path of
 * each repository.
 */
export function buildFixtures(outDir: string): Record<FixtureName, string> {
	rmSync(outDir, {recursive: true, force: true});
	mkdirSync(outDir, {recursive: true});
	const paths = Object.fromEntries(
		FIXTURE_NAMES.map((name) => [name, join(outDir, name)])
	) as Record<FixtureName, string>;
	for (const [name, build] of Object.entries(builders)) {
		build(paths[name as FixtureName]);
	}
	// A clone of `linear` that only has the last two commits. `file://` makes git honour --depth.
	execFileSync(
		'git',
		[
			'clone',
			'--quiet',
			'--depth=2',
			pathToFileURL(paths.linear).href,
			paths.shallow
		],
		{env: isolatedEnv(), stdio: ['ignore', 'pipe', 'pipe']}
	);
	return paths;
}

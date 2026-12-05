// Command-line parsing. Mirrors `git log`: revisions as arguments, the same filter options, and
// paths after `--`. The repository is chosen with -C, as in git.

import type {LogQuery} from '@gitdiff/core';

export const USAGE = `Usage: gitdiff [-C <dir>] [options] [<revision>...] [-- <path>...]

Browse a git repository's history and read any commit's diff, in a full-screen
terminal view. Revisions, filters and paths work as in git log:

  gitdiff --author=ana main -- src/

Options:
  -C <dir>                 Repository to open (default: the current directory)
  --all                    All refs instead of HEAD
  --author=<pattern>       Commits whose author matches the pattern
  --since=<date>           Commits after a date (also --after)
  --until=<date>           Commits before a date (also --before)
  --grep=<pattern>         Commits whose message matches the pattern
  -i, --regexp-ignore-case Ignore case in --author and --grep
  -S<string>               Commits that change how often the string occurs
  -G<regex>                Commits whose changed lines match the regex
  --follow                 Follow a single path across renames
  --first-parent           Follow only the first parent of merges
  --topo-order             Keep each branch's commits together (the default)
  --date-order             Order commits by commit date
  --ascii                  Draw the graph with ASCII instead of box drawing
  --compare=<A..B>         Compare two revisions; A...B compares from their
                           merge base. The list shows the commits in between
  -h, --help               Show this help
  -v, --version            Show the version

Press ? inside gitdiff for the keys.`;

export type Command =
	| {kind: 'help'}
	| {kind: 'version'}
	| {
			kind: 'view';
			path: string;
			query: LogQuery;
			ascii?: boolean;
			compare?: {from: string; to: string; mergeBase: boolean};
	  }
	| {kind: 'error'; message: string};

type StringField =
	| 'author'
	| 'since'
	| 'until'
	| 'grep'
	| 'pickaxe'
	| 'pickaxeRegex'
	| 'compare';

/** Long options that take a value, as `--name=value` or `--name value`. */
const LONG: Record<string, StringField> = {
	'--author': 'author',
	'--since': 'since',
	'--after': 'since',
	'--until': 'until',
	'--before': 'until',
	'--grep': 'grep',
	'--compare': 'compare'
};

/** Short options that take a value, as `-Xvalue` or `-X value`. */
const SHORT: Record<string, StringField | 'path'> = {
	'-S': 'pickaxe',
	'-G': 'pickaxeRegex',
	'-C': 'path'
};

export function parseArgs(argv: readonly string[]): Command {
	let path = '.';
	const query: {-readonly [K in keyof LogQuery]: LogQuery[K]} = {};
	let range: string | undefined;
	const revisions: string[] = [];
	let paths: string[] | null = null;
	let revisionsOnly = false;
	let ascii = false;

	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i]!;
		if (paths) {
			paths.push(arg);
			continue;
		}
		if (arg === '--') {
			paths = [];
			continue;
		}
		if (revisionsOnly || !arg.startsWith('-') || arg === '-') {
			revisions.push(arg);
			continue;
		}
		if (arg === '--end-of-options') {
			revisionsOnly = true;
			continue;
		}
		if (arg === '-h' || arg === '--help') return {kind: 'help'};
		if (arg === '-v' || arg === '--version') return {kind: 'version'};
		if (arg === '-i' || arg === '--regexp-ignore-case') {
			query.ignoreCase = true;
			continue;
		}
		if (arg === '--follow') {
			query.follow = true;
			continue;
		}
		if (arg === '--all') {
			query.all = true;
			continue;
		}
		if (arg === '--first-parent') {
			query.firstParent = true;
			continue;
		}
		if (arg === '--topo-order' || arg === '--date-order') {
			query.order = arg === '--topo-order' ? 'topo' : 'date';
			continue;
		}
		if (arg === '--ascii') {
			ascii = true;
			continue;
		}

		const equals = arg.indexOf('=');
		const name = equals === -1 ? arg : arg.slice(0, equals);
		const short = arg.slice(0, 2);
		let field: StringField | 'path' | undefined;
		let value: string | undefined;
		if (arg.startsWith('--') && name in LONG) {
			field = LONG[name];
			value = equals === -1 ? argv[++i] : arg.slice(equals + 1);
		} else if (!arg.startsWith('--') && short in SHORT) {
			field = SHORT[short];
			value = arg.length > 2 ? arg.slice(2) : argv[++i];
		} else {
			return {kind: 'error', message: `Unknown option: ${arg}`};
		}
		if (value === undefined)
			return {kind: 'error', message: `${name} needs a value`};
		if (field === 'path') path = value;
		else if (field === 'compare') range = value;
		else query[field!] = value;
	}

	let compare: {from: string; to: string; mergeBase: boolean} | undefined;
	if (range !== undefined) {
		const match = /^(.*?)(\.\.\.?)(.*)$/.exec(range);
		if (!match) {
			return {kind: 'error', message: '--compare needs A..B or A...B'};
		}
		if (revisions.length) {
			return {
				kind: 'error',
				message: '--compare cannot be combined with other revisions'
			};
		}
		// As in git, a side left out means HEAD.
		compare = {
			from: match[1] || 'HEAD',
			to: match[3] || 'HEAD',
			mergeBase: match[2] === '...'
		};
		revisions.push(range);
	}

	if (revisions.length) query.revisions = revisions;
	if (paths?.length) query.paths = paths;
	if (query.follow && paths?.length !== 1) {
		return {kind: 'error', message: '--follow needs exactly one path after --'};
	}
	return {
		kind: 'view',
		path,
		query,
		...(ascii ? {ascii} : {}),
		...(compare ? {compare} : {})
	};
}

// Command-line parsing for `gitdiff [path]`.

export const USAGE = `Usage: gitdiff [options] [path]

Browse the history of the git repository at path (default: the current directory)
and read any commit's diff, in a full-screen terminal view.

Options:
  -h, --help     Show this help
  -v, --version  Show the version

Press ? inside gitdiff for the keys.`;

export type Command =
	| {kind: 'help'}
	| {kind: 'version'}
	| {kind: 'view'; path: string}
	| {kind: 'error'; message: string};

export function parseArgs(argv: readonly string[]): Command {
	let path: string | null = null;
	let optionsDone = false;
	for (const arg of argv) {
		if (!optionsDone && arg === '--') optionsDone = true;
		else if (!optionsDone && (arg === '-h' || arg === '--help'))
			return {kind: 'help'};
		else if (!optionsDone && (arg === '-v' || arg === '--version'))
			return {kind: 'version'};
		else if (!optionsDone && arg.startsWith('-') && arg !== '-') {
			return {kind: 'error', message: `Unknown option: ${arg}`};
		} else if (path === null) path = arg;
		else return {kind: 'error', message: `Unexpected argument: ${arg}`};
	}
	return {kind: 'view', path: path ?? '.'};
}

#!/usr/bin/env node
// Entry point. Opens the repository before taking over the screen, so problems such as "not a
// repository" print as ordinary messages. Once the view is up, Ink restores the terminal on quit,
// Ctrl+C and signals; this file makes sure crashes do too, and that their message is printed after
// the normal screen is back rather than lost on the alternate one.

import {
	GitError,
	openRepository,
	sanitizeForTerminal,
	VERSION
} from '@gitdiff/core';
import {render} from 'ink';
import {App} from './App.js';
import {parseArgs, USAGE} from './args.js';
import {detectCharset} from './graph.js';

function fail(message: string, code = 1): never {
	// Messages may quote repository data (a path, git's stderr), so they are sanitized too.
	process.stderr.write(
		`gitdiff: ${sanitizeForTerminal(message, {newlines: true})}\n`
	);
	process.exit(code);
}

async function main(): Promise<void> {
	const command = parseArgs(process.argv.slice(2));
	if (command.kind === 'help') {
		process.stdout.write(`${USAGE}\n`);
		return;
	}
	if (command.kind === 'version') {
		process.stdout.write(`gitdiff ${VERSION}\n`);
		return;
	}
	if (command.kind === 'error') fail(`${command.message}\n\n${USAGE}`, 2);

	let repo;
	try {
		repo = await openRepository(command.path);
	} catch (error) {
		if (error instanceof GitError) fail(error.message);
		throw error;
	}

	if (!process.stdin.isTTY || !process.stdout.isTTY) {
		fail(
			'needs an interactive terminal (stdin and stdout must both be a TTY).'
		);
	}

	const charset = command.ascii ? 'ascii' : detectCharset();
	const instance = render(
		<App
			repo={repo}
			initialQuery={command.query}
			charset={charset}
			{...(command.compare ? {initialCompare: command.compare} : {})}
		/>,
		{
			// Both ends are terminals (checked above). Without this, Ink turns interactive mode off
			// whenever CI=true is set, and draws nothing until exit.
			interactive: true,
			alternateScreen: true,
			incrementalRendering: true,
			exitOnCtrlC: true
		}
	);

	let crash: unknown = null;
	const crashed = (error: unknown) => {
		crash ??= error;
		instance.unmount();
	};
	process.on('uncaughtException', crashed);
	process.on('unhandledRejection', crashed);

	try {
		await instance.waitUntilExit();
	} catch (error) {
		crash ??= error;
	}
	if (crash) {
		const text =
			crash instanceof Error ? (crash.stack ?? crash.message) : String(crash);
		process.stderr.write(
			`gitdiff crashed:\n${sanitizeForTerminal(text, {newlines: true})}\n`
		);
		process.exit(1);
	}
	// git may still be paused mid-history; exiting stops it.
	process.exit(0);
}

main().catch((error: unknown) => {
	fail(error instanceof Error ? (error.stack ?? error.message) : String(error));
});

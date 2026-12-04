// Runs the real CLI in a pseudo-terminal (via util-linux `script`) and checks that it leaves the
// terminal as it found it: alternate screen exited and cursor visible again. Linux only.

import {spawn, spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {describe, expect, inject, it} from 'vitest';

const root = fileURLToPath(new URL('../../..', import.meta.url));
const hasScript =
	process.platform === 'linux' &&
	spawnSync('script', ['--version']).status === 0;

const ENTER_ALT = '\x1b[?1049h';
const LEAVE_ALT = '\x1b[?1049l';
const SHOW_CURSOR = '\x1b[?25h';

/** Starts gitdiff in a pty, sends `key` once it has drawn, and returns everything it wrote. */
function runWithKey(
	repo: string,
	key: string
): Promise<{output: string; code: number | null}> {
	const command = `stty rows 24 cols 80; exec node --import tsx packages/tui/src/cli.tsx -C '${repo}'`;
	// CI=true is set on CI runners and in some shells; it must not stop the view from drawing.
	const child = spawn('script', ['-qfec', command, '/dev/null'], {
		cwd: root,
		env: {...process.env, CI: 'true'}
	});
	let output = '';
	let sent = false;
	// script reports its own failures (no pty, for example) on stderr.
	child.stderr.on(
		'data',
		(chunk: Buffer) => (output += chunk.toString('utf8'))
	);
	child.stdout.on('data', (chunk: Buffer) => {
		output += chunk.toString('utf8');
		// Wait for the first commit to be drawn, so the key reaches a running view.
		if (!sent && output.includes('Initial commit')) {
			sent = true;
			child.stdin.write(key);
		}
	});
	return new Promise((resolve, reject) => {
		const timer = setTimeout(() => {
			child.kill();
			reject(
				new Error(`gitdiff did not exit. Output:\n${JSON.stringify(output)}`)
			);
		}, 20_000);
		child.on('close', (code) => {
			clearTimeout(timer);
			resolve({output, code});
		});
	});
}

describe.skipIf(!hasScript)('terminal handling', () => {
	it.each([
		['q', 'q'],
		['Ctrl+C', '\x03']
	])(
		'restores the terminal after %s',
		async (_name, key) => {
			const {output, code} = await runWithKey(inject('fixtures').linear, key);
			expect(code).toBe(0);
			const entered = output.indexOf(ENTER_ALT);
			const left = output.lastIndexOf(LEAVE_ALT);
			expect(entered).toBeGreaterThanOrEqual(0);
			expect(left).toBeGreaterThan(entered);
			expect(output.lastIndexOf(SHOW_CURSOR)).toBeGreaterThan(entered);
		},
		30_000
	);
});

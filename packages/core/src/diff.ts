// Parsers for `git diff-tree` output: the file list (`--raw --numstat -z`) and the patch (`-p`).

import {decode} from './git.js';
import {readQuoted, unquotePath} from './quote.js';
import type {
	DiffLine,
	FileChange,
	FileDiff,
	FileStatus,
	Hunk
} from './types.js';

const STATUS: Record<string, FileStatus> = {
	A: 'added',
	M: 'modified',
	D: 'deleted',
	R: 'renamed',
	C: 'copied',
	T: 'typechange',
	U: 'unmerged'
};

/**
 * Parses `git diff-tree -r -z --raw --numstat`. With `-z`, paths are NUL-terminated and never
 * quoted, so any byte sequence a file name may hold comes through intact. git prints every raw
 * entry first, then every numstat entry, in the same order.
 */
export function parseFileChanges(output: Buffer): FileChange[] {
	const tokens = decode(output).split('\0');
	const changes: FileChange[] = [];
	let i = 0;

	// Raw entries: ":<old mode> <new mode> <old hash> <new hash> <status><score>\0<path>\0[<path>\0]"
	while (tokens[i]?.startsWith(':')) {
		const [oldMode, newMode, , , statusField] = tokens[i]!.slice(1).split(
			' '
		) as [string, string, string, string, string];
		const letter = statusField[0]!;
		const twoPaths = letter === 'R' || letter === 'C';
		const oldPath = tokens[i + 1]!;
		const path = twoPaths ? tokens[i + 2]! : oldPath;
		const score = statusField.slice(1);
		changes.push({
			status: STATUS[letter] ?? 'unknown',
			path,
			oldPath,
			...(twoPaths && score ? {similarity: Number(score)} : {}),
			oldMode,
			newMode,
			additions: null,
			deletions: null,
			binary: false
		});
		i += twoPaths ? 3 : 2;
	}

	// Numstat entries: "<added>\t<deleted>\t<path>\0", or for a rename
	// "<added>\t<deleted>\t\0<old path>\0<new path>\0". Binary files show "-" for both counts.
	// They come in the same order as the raw entries, but diff-index and diff-files leave out files
	// whose content did not change (see compareWorking), so a raw entry may have none.
	let next = 0;
	for (;;) {
		const match = /^(\d+|-)\t(\d+|-)\t([^]*)$/.exec(tokens[i] ?? '');
		if (!match) break;
		const path = match[3] ? match[3] : tokens[i + 2];
		i += match[3] ? 1 : 3;
		while (next < changes.length && changes[next]!.path !== path) next++;
		const change = changes[next++];
		if (!change) break; // Out of step: leave the remaining counts unknown.
		change.binary = match[1] === '-';
		change.additions = change.binary ? null : Number(match[1]);
		change.deletions = change.binary ? null : Number(match[2]);
	}
	return changes;
}

const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)$/;

/** Strips the `a/` or `b/` prefix from a header path, unquoting it first. */
function headerPath(raw: string, prefix: 'a/' | 'b/'): string | null {
	// git appends a tab to `---`/`+++` paths that contain a space, for the benefit of patch(1).
	const text = unquotePath(raw.endsWith('\t') ? raw.slice(0, -1) : raw);
	if (text === '/dev/null') return null;
	return text.startsWith(prefix) ? text.slice(prefix.length) : text;
}

/**
 * Best-effort paths from "diff --git a/X b/Y". Only needed when nothing else names the file (a
 * binary or mode-only change). Unquoted names are ambiguous if they contain " b/", but here both
 * names are the same, so the line splits exactly in half.
 */
function gitHeaderPaths(rest: string): [string, string] | null {
	if (rest.startsWith('"')) {
		const first = readQuoted(rest);
		if (!first || rest[first.end] !== ' ') return null;
		const secondRaw = rest.slice(first.end + 1);
		const second = secondRaw.startsWith('"')
			? unquotePath(secondRaw)
			: secondRaw;
		return [first.value.slice(2), second.slice(2)];
	}
	const half = (rest.length - 5) / 2;
	if (
		Number.isInteger(half) &&
		rest.startsWith('a/') &&
		rest.slice(2 + half, 5 + half) === ' b/'
	) {
		const a = rest.slice(2, 2 + half);
		if (a === rest.slice(5 + half)) return [a, a];
	}
	return null;
}

/**
 * Parses a unified diff from `git diff-tree -p --src-prefix=a/ --dst-prefix=b/` into files, hunks
 * and lines. Hunk bodies are read by their line counts, so a deleted line that reads "-- a/x" is
 * never mistaken for a file header.
 */
export function parseUnifiedDiff(patch: string): FileDiff[] {
	const files: FileDiff[] = [];
	const lines = patch.split('\n');
	if (lines.at(-1) === '') lines.pop();

	let file: FileDiff | null = null;
	let fromHeaders: {old?: string | null; new?: string | null} = {};
	let i = 0;

	const finish = () => {
		if (!file) return;
		if ('old' in fromHeaders) file.oldPath = fromHeaders.old ?? null;
		if ('new' in fromHeaders) file.newPath = fromHeaders.new ?? null;
		if (file.status === 'added') file.oldPath = null;
		if (file.status === 'deleted') file.newPath = null;
		files.push(file);
	};

	while (i < lines.length) {
		const line = lines[i++]!;

		if (line.startsWith('diff --git ')) {
			finish();
			const paths = gitHeaderPaths(line.slice('diff --git '.length));
			file = {
				status: 'modified',
				oldPath: paths?.[0] ?? null,
				newPath: paths?.[1] ?? null,
				binary: false,
				hunks: []
			};
			fromHeaders = {};
			continue;
		}
		if (!file) continue;

		const hunk = HUNK_HEADER.exec(line);
		if (hunk) {
			const parsed: Hunk = {
				header: line,
				oldStart: Number(hunk[1]),
				oldLines: hunk[2] === undefined ? 1 : Number(hunk[2]),
				newStart: Number(hunk[3]),
				newLines: hunk[4] === undefined ? 1 : Number(hunk[4]),
				section: hunk[5] ?? '',
				lines: []
			};
			let oldLine = parsed.oldStart;
			let newLine = parsed.newStart;
			let oldLeft = parsed.oldLines;
			let newLeft = parsed.newLines;
			while (
				i < lines.length &&
				(oldLeft > 0 || newLeft > 0 || lines[i]!.startsWith('\\'))
			) {
				const body = lines[i++]!;
				const marker = body[0];
				let entry: DiffLine | null = null;
				if (marker === '\\') {
					// "\ No newline at end of file" applies to the line before it.
					const previous = parsed.lines.at(-1);
					if (previous) previous.noNewlineAtEnd = true;
				} else if (marker === '+') {
					entry = {
						type: 'add',
						content: body.slice(1),
						oldLine: null,
						newLine: newLine++
					};
					newLeft--;
				} else if (marker === '-') {
					entry = {
						type: 'delete',
						content: body.slice(1),
						oldLine: oldLine++,
						newLine: null
					};
					oldLeft--;
				} else {
					// A space, or nothing at all if something stripped trailing whitespace.
					entry = {
						type: 'context',
						content: body.slice(1),
						oldLine: oldLine++,
						newLine: newLine++
					};
					oldLeft--;
					newLeft--;
				}
				if (entry) parsed.lines.push(entry);
			}
			file.hunks.push(parsed);
			continue;
		}

		// Extended headers between "diff --git" and the first hunk.
		if (line.startsWith('new file mode ')) {
			file.status = 'added';
			file.newMode = line.slice('new file mode '.length);
		} else if (line.startsWith('deleted file mode ')) {
			file.status = 'deleted';
			file.oldMode = line.slice('deleted file mode '.length);
		} else if (line.startsWith('old mode ')) {
			file.oldMode = line.slice('old mode '.length);
		} else if (line.startsWith('new mode ')) {
			file.newMode = line.slice('new mode '.length);
		} else if (line.startsWith('similarity index ')) {
			file.similarity = parseInt(line.slice('similarity index '.length), 10);
		} else if (
			line.startsWith('rename from ') ||
			line.startsWith('copy from ')
		) {
			file.status = line.startsWith('rename') ? 'renamed' : 'copied';
			fromHeaders.old = unquotePath(line.slice(line.indexOf(' from ') + 6));
		} else if (line.startsWith('rename to ') || line.startsWith('copy to ')) {
			fromHeaders.new = unquotePath(line.slice(line.indexOf(' to ') + 4));
		} else if (line.startsWith('--- ')) {
			if (!('old' in fromHeaders))
				fromHeaders.old = headerPath(line.slice(4), 'a/');
		} else if (line.startsWith('+++ ')) {
			if (!('new' in fromHeaders))
				fromHeaders.new = headerPath(line.slice(4), 'b/');
		} else if (
			line.startsWith('Binary files ') ||
			line === 'GIT binary patch'
		) {
			file.binary = true;
		} else if (line.startsWith('index ')) {
			// "index <old>..<new> <mode>": the mode is the same on both sides.
			const [, blobs, mode] = line.split(' ');
			const [oldBlob, newBlob] = blobs?.split('..') ?? [];
			if (oldBlob && newBlob) {
				file.oldBlob = oldBlob;
				file.newBlob = newBlob;
			}
			if (mode) {
				file.oldMode ??= mode;
				file.newMode ??= mode;
			}
		}
	}
	finish();
	return files;
}

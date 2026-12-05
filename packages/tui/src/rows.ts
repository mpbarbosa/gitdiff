// Turns commits, refs and diffs into rows of styled segments. Pure functions: no Ink, no git.
// Text here is still raw; layoutRow sanitizes it when the row is drawn.

import type {
	Commit,
	CommitDetails,
	FileChange,
	FileDiff,
	FileStatus,
	Head,
	Ref
} from '@gitdiff/core';
import {absoluteDate, relativeDate, shortHash} from './format.js';
import {displayWidth, expandTabs, type Row, type Segment} from './text.js';

interface Columns {
	date: number;
	shortDate: boolean;
	author: number;
}

/** Which columns the commit list shows at a given terminal width. */
export function listColumns(width: number): Columns | null {
	if (width < 60) return null; // Hash and subject only.
	if (width < 100) return {date: 4, shortDate: true, author: 12};
	return {date: 14, shortDate: false, author: width >= 140 ? 22 : 16};
}

function badge(ref: Ref, head: Head | null): Segment | null {
	const isHead = head?.type === 'branch' && head.ref === ref.name;
	if (ref.symref) return null; // refs/remotes/origin/HEAD and the like repeat another ref.
	switch (ref.kind) {
		case 'branch':
			return isHead
				? {text: `[HEAD → ${ref.shortName}]`, color: 'cyan', bold: true}
				: {text: `[${ref.shortName}]`, color: 'green', bold: true};
		case 'remote':
			return {text: `[${ref.shortName}]`, color: 'red'};
		case 'tag':
			return {text: `<${ref.shortName}>`, color: 'yellow', bold: true};
		default:
			return null;
	}
}

const BADGE_ORDER: Ref['kind'][] = ['branch', 'tag', 'remote', 'other'];

/** Ref badges for one commit, cut down to `maxWidth` cells with a "+N" for the rest. */
export function badges(
	commit: string,
	refs: readonly Ref[],
	head: Head | null,
	maxWidth: number
): Segment[] {
	const all: Segment[] = [];
	if (head?.type === 'detached' && head.commit === commit) {
		all.push({text: '[HEAD]', color: 'cyan', bold: true});
	}
	// HEAD's branch first, then branches, tags and remotes: the most useful survive a narrow row.
	const isHead = (ref: Ref) => head?.type === 'branch' && head.ref === ref.name;
	const rank = (ref: Ref) =>
		isHead(ref) ? 0 : BADGE_ORDER.indexOf(ref.kind) + 1;
	for (const ref of [...refs].sort((a, b) => rank(a) - rank(b))) {
		const segment = badge(ref, head);
		if (segment) all.push(segment);
	}
	const shown: Segment[] = [];
	let used = 0;
	for (const [i, segment] of all.entries()) {
		const w = displayWidth(segment.text) + 1;
		const rest = all.length - i - 1;
		const reserve = rest > 0 ? ` +${rest}`.length : 0;
		if (used + w + reserve > maxWidth && shown.length > 0) {
			shown.push({text: `+${all.length - i} `, dimColor: true});
			return shown;
		}
		shown.push(segment, {text: ' '});
		used += w;
	}
	return shown;
}

/** One line of the commit list. `graph` goes between the author and the subject. */
export function commitRow(
	commit: Commit,
	refs: readonly Ref[],
	head: Head | null,
	width: number,
	now: number,
	graph: readonly Segment[] = []
): Row {
	const columns = listColumns(width);
	// Every column is followed by its own space, so a truncated cell never touches the next one.
	const gap: Segment = {text: ' '};
	const row: Row = [
		{text: shortHash(commit.hash), width: 7, color: 'yellow'},
		gap
	];
	let used = 8;
	if (columns) {
		row.push(
			{
				text: relativeDate(commit.author.time, now, columns.shortDate),
				width: columns.date,
				dimColor: true
			},
			gap,
			{text: commit.author.name, width: columns.author, color: 'blue'},
			gap
		);
		used += columns.date + columns.author + 2;
	}
	row.push(...graph);
	used += graph.reduce((sum, s) => sum + displayWidth(s.text), 0);
	const room = width - used;
	row.push(
		...badges(commit.hash, refs, head, Math.max(12, Math.floor(room * 0.4)))
	);
	row.push({text: commit.subject});
	return row;
}

const STATUS_STYLE: Record<FileStatus, [letter: string, color: string]> = {
	added: ['A', 'green'],
	modified: ['M', 'yellow'],
	deleted: ['D', 'red'],
	renamed: ['R', 'cyan'],
	copied: ['C', 'cyan'],
	typechange: ['T', 'magenta'],
	unmerged: ['U', 'red'],
	unknown: ['?', 'gray']
};

function fileLabel(change: {
	status: FileStatus;
	path: string;
	oldPath: string;
}): string {
	return change.status === 'renamed' || change.status === 'copied'
		? `${change.oldPath} → ${change.path}`
		: change.path;
}

function fileRow(change: FileChange): Row {
	const [letter, color] = STATUS_STYLE[change.status];
	const counts: Segment[] = change.binary
		? [{text: 'binary', dimColor: true}]
		: [
				{text: `+${change.additions}`, color: 'green'},
				{text: ' '},
				{text: `-${change.deletions}`, color: 'red'}
			];
	return [
		{text: ` ${letter} `, color, bold: true},
		...counts,
		{text: '  '},
		{text: fileLabel(change)}
	];
}

function diffFileHeader(file: FileDiff): Row[] {
	const path =
		file.status === 'renamed' || file.status === 'copied'
			? `${file.oldPath} → ${file.newPath}`
			: (file.newPath ?? file.oldPath ?? '');
	const [, color] = STATUS_STYLE[file.status];
	const notes: string[] = [];
	if (file.status === 'added') notes.push('new file');
	if (file.status === 'deleted') notes.push('deleted');
	if (file.similarity !== undefined && file.status !== 'modified') {
		notes.push(`${file.similarity}% similar`);
	}
	if (file.oldMode && file.newMode && file.oldMode !== file.newMode) {
		notes.push(`mode ${file.oldMode} → ${file.newMode}`);
	}
	const rows: Row[] = [
		[],
		[
			{text: '━━ ', color},
			{text: path, bold: true},
			...(notes.length
				? [{text: `  (${notes.join(', ')})`, dimColor: true}]
				: [])
		]
	];
	if (file.binary)
		rows.push([{text: 'Binary file, contents not shown', dimColor: true}]);
	return rows;
}

/** The detail pane: metadata, message, file list and the diff of every file. */
export function detailRows(
	details: CommitDetails,
	diff: readonly FileDiff[],
	refs: readonly Ref[],
	head: Head | null,
	now: number
): Row[] {
	const rows: Row[] = [];
	const label = (text: string): Segment => ({
		text: text.padEnd(11),
		dimColor: true
	});
	const person = (who: CommitDetails['author']) =>
		`${who.name} <${who.email}>  ${absoluteDate(who.time)} (${relativeDate(who.time, now)})`;

	rows.push([
		{text: 'commit ', dimColor: true},
		{text: details.hash, color: 'yellow'}
	]);
	const refBadges = badges(details.hash, refs, head, Infinity);
	if (refBadges.length) rows.push([label('Refs'), ...refBadges]);
	if (details.parents.length > 1) {
		rows.push([
			label('Merge'),
			{text: details.parents.map(shortHash).join(' '), color: 'yellow'}
		]);
	}
	rows.push([label('Author'), {text: person(details.author)}]);
	const {committer, author} = details;
	if (
		committer.name !== author.name ||
		committer.email !== author.email ||
		committer.time !== author.time
	) {
		rows.push([label('Committer'), {text: person(committer)}]);
	}
	rows.push([]);

	const message = details.message.replace(/\n+$/, '').split('\n');
	for (const [i, line] of message.entries()) {
		rows.push([{text: `    ${expandTabs(line)}`, bold: i === 0}]);
	}
	rows.push([]);

	const additions = details.files.reduce(
		(sum, f) => sum + (f.additions ?? 0),
		0
	);
	const deletions = details.files.reduce(
		(sum, f) => sum + (f.deletions ?? 0),
		0
	);
	const count = details.files.length;
	rows.push([
		{text: `${count} file${count === 1 ? '' : 's'} changed  `, bold: true},
		{text: `+${additions}`, color: 'green'},
		{text: ' '},
		{text: `-${deletions}`, color: 'red'},
		...(details.parents.length > 1
			? [{text: '  (compared with the first parent)', dimColor: true}]
			: [])
	]);
	for (const change of details.files) rows.push(fileRow(change));

	for (const file of diff) {
		rows.push(...diffFileHeader(file));
		for (const hunk of file.hunks) {
			rows.push([{text: hunk.header, color: 'cyan'}]);
			for (const line of hunk.lines) {
				const content = expandTabs(line.content);
				if (line.type === 'add')
					rows.push([{text: `+${content}`, color: 'green'}]);
				else if (line.type === 'delete')
					rows.push([{text: `-${content}`, color: 'red'}]);
				else rows.push([{text: ` ${content}`}]);
				if (line.noNewlineAtEnd) {
					rows.push([{text: '\\ No newline at end of file', dimColor: true}]);
				}
			}
		}
	}
	return rows;
}

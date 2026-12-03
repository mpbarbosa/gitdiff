// Parses `git log` output. Each field ends in a NUL byte, which cannot occur inside a field, so
// the parser never has to guess where a message, name or subject ends.

import {decode} from './git.js';
import type {Commit, CommitDetails} from './types.js';

const LIST_FIELDS = [
	'%H',
	'%P',
	'%an',
	'%ae',
	'%at',
	'%cn',
	'%ce',
	'%ct',
	'%s'
];
const DETAIL_FIELDS = [...LIST_FIELDS, '%b', '%B'];

const toFormat = (fields: string[]) =>
	`--format=${fields.map((f) => `${f}%x00`).join('')}`;

export const LIST_FORMAT = toFormat(LIST_FIELDS);
export const DETAIL_FORMAT = toFormat(DETAIL_FIELDS);

const HASH = /^[0-9a-f]{40}([0-9a-f]{24})?$/;

function toCommit(fields: string[]): Commit {
	// `git log` ends each record with a newline, which lands at the start of the next hash.
	const hash = fields[0]!.replace(/^\n/, '');
	if (!HASH.test(hash))
		throw new Error(`Unexpected git log output: ${JSON.stringify(hash)}`);
	return {
		hash,
		parents: fields[1] ? fields[1].split(' ') : [],
		author: {name: fields[2]!, email: fields[3]!, time: Number(fields[4])},
		committer: {name: fields[5]!, email: fields[6]!, time: Number(fields[7])},
		subject: fields[8]!
	};
}

/**
 * Incremental parser for `git log` in LIST_FORMAT. Feed it chunks as they arrive; it returns the
 * commits completed so far. Splits on bytes before decoding, so a multi-byte character cut in half
 * by a chunk boundary still decodes correctly.
 */
export class CommitStreamParser {
	private pending: Buffer = Buffer.alloc(0);
	private fields: string[] = [];

	push(chunk: Buffer): Commit[] {
		const buffer = this.pending.length
			? Buffer.concat([this.pending, chunk])
			: chunk;
		const commits: Commit[] = [];
		let start = 0;
		for (
			let end = buffer.indexOf(0, start);
			end !== -1;
			end = buffer.indexOf(0, start)
		) {
			this.fields.push(decode(buffer.subarray(start, end)));
			start = end + 1;
			if (this.fields.length === LIST_FIELDS.length) {
				commits.push(toCommit(this.fields));
				this.fields = [];
			}
		}
		this.pending = Buffer.from(buffer.subarray(start));
		return commits;
	}

	/** Call after the last chunk. Throws if the output stopped in the middle of a commit. */
	end(): void {
		const rest = decode(this.pending).trim();
		if (this.fields.length || rest)
			throw new Error('git log output ended mid-commit');
	}
}

/** Parses `git log -1` output in DETAIL_FORMAT. `files` is filled in separately. */
export function parseCommitDetails(
	output: Buffer
): Omit<CommitDetails, 'files'> {
	const fields: string[] = [];
	let start = 0;
	for (
		let end = output.indexOf(0);
		end !== -1;
		end = output.indexOf(0, start)
	) {
		fields.push(decode(output.subarray(start, end)));
		start = end + 1;
	}
	if (fields.length !== DETAIL_FIELDS.length) {
		throw new Error(
			`Expected ${DETAIL_FIELDS.length} fields from git log, got ${fields.length}`
		);
	}
	return {...toCommit(fields), body: fields[9]!, message: fields[10]!};
}

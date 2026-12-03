// Parses `git for-each-ref`. Ref names cannot contain NUL or newline, so one line per ref with
// NUL-separated fields is unambiguous.

import {decode} from './git.js';
import type {Ref, RefKind} from './types.js';

export const REF_FORMAT =
	'--format=%(objectname)%00%(objecttype)%00%(*objectname)%00%(*objecttype)%00%(symref)%00%(refname)';

const NAMESPACES: [prefix: string, kind: RefKind][] = [
	['refs/heads/', 'branch'],
	['refs/remotes/', 'remote'],
	['refs/tags/', 'tag'],
	['refs/', 'other']
];

export function parseRefs(output: Buffer): Ref[] {
	const refs: Ref[] = [];
	for (const line of decode(output).split('\n')) {
		if (!line) continue;
		const [target, type, peeled, peeledType, symref, name] = line.split(
			'\0'
		) as [string, string, string, string, string, string];
		const [prefix, kind] = NAMESPACES.find(([p]) => name.startsWith(p)) ?? [
			'',
			'other'
		];
		const commit =
			type === 'commit' ? target : peeledType === 'commit' ? peeled : null;
		refs.push({
			name,
			shortName: name.slice(prefix.length),
			kind,
			target,
			commit,
			...(symref ? {symref} : {})
		});
	}
	return refs;
}

/** Groups refs by the commit they point at, for drawing ref badges next to commits. */
export function refsByCommit(refs: readonly Ref[]): Map<string, Ref[]> {
	const map = new Map<string, Ref[]>();
	for (const ref of refs) {
		if (!ref.commit) continue;
		const list = map.get(ref.commit);
		if (list) list.push(ref);
		else map.set(ref.commit, [ref]);
	}
	return map;
}

// How queries are shown and chosen in the UI.

import type {Head, LogQuery, Ref} from '@gitdiff/core';

const set = (value: string | undefined): value is string =>
	value !== undefined && value !== '';

/** A short summary for the status bar: "main · author:ana · -- src/". */
export function describeQuery(query: LogQuery): string {
	const parts: string[] = [];
	const revisions = (query.revisions ?? []).filter(set);
	if (query.all) parts.push('all refs');
	if (revisions.length) {
		parts.push(
			revisions
				.map((r) => r.replace(/^refs\/(heads|tags|remotes)\//, ''))
				.join(' ')
		);
	}
	if (!parts.length) parts.push('HEAD');
	if (set(query.author)) parts.push(`author:${query.author}`);
	if (set(query.since)) parts.push(`since:${query.since}`);
	if (set(query.until)) parts.push(`until:${query.until}`);
	if (set(query.grep)) parts.push(`grep:${query.grep}`);
	if (set(query.pickaxe)) parts.push(`-S ${query.pickaxe}`);
	if (set(query.pickaxeRegex)) parts.push(`-G ${query.pickaxeRegex}`);
	if (query.ignoreCase) parts.push('ignore case');
	const paths = (query.paths ?? []).filter(set);
	if (paths.length)
		parts.push(`${query.follow ? 'follow ' : ''}-- ${paths.join(' ')}`);
	if (query.firstParent) parts.push('first parents');
	if (query.order === 'date') parts.push('date order');
	if (query.hideRemotes) parts.push('no remotes');
	return parts.join(' · ');
}

/** How the commits are shown rather than which: kept when filters or the ref change. */
export function viewSettings(
	query: LogQuery
): Pick<LogQuery, 'order' | 'firstParent' | 'hideRemotes'> {
	return {
		...(query.order ? {order: query.order} : {}),
		...(query.firstParent ? {firstParent: true} : {}),
		...(query.hideRemotes ? {hideRemotes: true} : {})
	};
}

/** The query without its revision choice: the filters a ref picker keeps. */
export function withRevisions(
	query: LogQuery,
	choice: Pick<LogQuery, 'revisions' | 'all'>
): LogQuery {
	const filters = {...query};
	delete filters.revisions;
	delete filters.all;
	return {...filters, ...choice};
}

/** The query with every filter removed, keeping its revisions and view settings. */
export function withoutFilters(query: LogQuery): LogQuery {
	return {
		...(query.revisions ? {revisions: query.revisions} : {}),
		...(query.all ? {all: true} : {}),
		...viewSettings(query)
	};
}

export interface RefChoice {
	label: string;
	detail: string;
	color: string;
	choice: Pick<LogQuery, 'revisions' | 'all'>;
}

const ORDER: Ref['kind'][] = ['branch', 'tag', 'remote', 'other'];
const COLOR: Record<Ref['kind'], string> = {
	branch: 'green',
	tag: 'yellow',
	remote: 'red',
	other: 'gray'
};

/** Entries for the ref picker: HEAD, all refs, then branches, tags and remotes. */
export function refChoices(
	refs: readonly Ref[],
	head: Head | null
): RefChoice[] {
	const headDetail =
		head?.type === 'branch' || head?.type === 'unborn'
			? `current branch, ${head.ref.replace(/^refs\/heads\//, '')}`
			: 'detached';
	const choices: RefChoice[] = [
		{label: 'HEAD', detail: headDetail, color: 'cyan', choice: {}},
		{
			label: 'All refs',
			detail: 'every branch, tag and remote',
			color: 'cyan',
			choice: {all: true}
		}
	];
	const sorted = refs
		.filter((r) => !r.symref && r.commit)
		.sort(
			(a, b) =>
				ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind) ||
				a.shortName.localeCompare(b.shortName)
		);
	for (const ref of sorted) {
		choices.push({
			label: ref.shortName,
			detail: ref.kind,
			color: COLOR[ref.kind],
			// The full name: a branch and a tag may share a short name.
			choice: {revisions: [ref.name]}
		});
	}
	return choices;
}

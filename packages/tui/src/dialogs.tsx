// Full-screen dialogs: the ref picker and the filter form. Each owns the keyboard while it is open.

import {
	InvalidQueryError,
	logArgs,
	type Head,
	type LogQuery,
	type Ref
} from '@gitdiff/core';
import {useInput} from 'ink';
import {useMemo, useRef, useState} from 'react';
import {RowWindow} from './components.js';
import {editLine} from './input.js';
import {refChoices, viewSettings, type RefChoice} from './query.js';
import {clamp, follow} from './scroll.js';
import type {Row, Segment} from './text.js';

interface DialogProps {
	width: number;
	height: number;
	onCancel: () => void;
}

/** Choose HEAD, all refs, or one branch, tag or remote. Typing narrows the list. */
export function RefPicker({
	refs,
	head,
	loading,
	onSelect,
	onCancel,
	width,
	height
}: DialogProps & {
	refs: readonly Ref[];
	head: Head | null;
	/** Refs are still being read; only HEAD and "All refs" are listed so far. */
	loading: boolean;
	onSelect: (choice: RefChoice['choice']) => void;
}) {
	const all = useMemo(() => refChoices(refs, head), [refs, head]);
	const [filter, setFilter] = useState('');
	const [index, setIndex] = useState(0);
	const offset = useRef(0);
	const matching = (text: string) =>
		all.filter((c) => c.label.toLowerCase().includes(text.toLowerCase()));
	const shown = matching(filter);
	const listHeight = Math.max(1, height - 4);

	useInput((input, key) => {
		if (key.escape) return onCancel();
		const last = Math.max(0, shown.length - 1);
		if (key.downArrow || (key.ctrl && input === 'n'))
			return setIndex(clamp(index + 1, 0, last));
		if (key.upArrow || (key.ctrl && input === 'p'))
			return setIndex(clamp(index - 1, 0, last));
		if (key.pageDown) return setIndex(clamp(index + listHeight, 0, last));
		if (key.pageUp) return setIndex(clamp(index - listHeight, 0, last));
		const edited = editLine(filter, input, key);
		if (!edited) return;
		const changed = edited.value !== filter;
		if (edited.submit) {
			const choice = changed ? matching(edited.value)[0] : shown[index];
			if (choice) onSelect(choice.choice);
		}
		if (changed) {
			setFilter(edited.value);
			setIndex(0);
		}
	});

	offset.current = follow(offset.current, index, listHeight);
	const rows: Row[] = [
		[{text: 'Show the history of', bold: true}],
		[
			{text: 'Filter: ', dimColor: true},
			{text: filter},
			{text: '▏', color: 'cyan'}
		],
		...shown
			.slice(offset.current, offset.current + listHeight)
			.map((c): Row => [
				{text: c.label, color: c.color, bold: true},
				{text: `  ${c.detail}`, dimColor: true}
			])
	];
	if (loading) rows.push([{text: 'Loading refs…', dimColor: true}]);
	else if (!shown.length)
		rows.push([{text: 'No ref matches.', dimColor: true}]);
	while (rows.length < height - 1) rows.push([]);
	rows.push([
		{text: 'type to filter  ↑/↓ choose  Enter show  Esc cancel', dimColor: true}
	]);
	const selectedRow = index - offset.current + 2;
	return (
		<RowWindow
			rows={rows}
			offset={0}
			height={height}
			width={width}
			styleOf={(i) =>
				shown.length && i === selectedRow ? {inverse: true} : undefined
			}
		/>
	);
}

type TextField =
	'author' | 'since' | 'until' | 'grep' | 'path' | 'pickaxe' | 'pickaxeRegex';
type Toggle = 'ignoreCase' | 'follow';

const FIELDS: {key: TextField | Toggle; label: string; hint: string}[] = [
	{key: 'author', label: 'Author', hint: 'regex on "Name <email>"'},
	{key: 'since', label: 'Since', hint: 'e.g. 2024-01-31, 2 weeks ago'},
	{key: 'until', label: 'Until', hint: 'e.g. yesterday'},
	{key: 'grep', label: 'Message', hint: 'regex on the commit message'},
	{key: 'path', label: 'Path', hint: 'file or directory'},
	{key: 'pickaxe', label: 'Adds/removes', hint: '-S: text whose count changes'},
	{
		key: 'pickaxeRegex',
		label: 'Changed lines',
		hint: '-G: regex on added or removed lines'
	},
	{key: 'ignoreCase', label: 'Ignore case', hint: 'for Author and Message'},
	{key: 'follow', label: 'Follow renames', hint: 'needs a single Path'}
];

const isToggle = (key: TextField | Toggle): key is Toggle =>
	key === 'ignoreCase' || key === 'follow';

/** Edit every filter at once; Enter applies them all. */
export function FilterForm({
	query,
	onApply,
	onCancel,
	width,
	height
}: DialogProps & {query: LogQuery; onApply: (query: LogQuery) => void}) {
	const initialPath = (query.paths ?? []).join(' ');
	const [values, setValues] = useState<Record<TextField, string>>({
		author: query.author ?? '',
		since: query.since ?? '',
		until: query.until ?? '',
		grep: query.grep ?? '',
		path: initialPath,
		pickaxe: query.pickaxe ?? '',
		pickaxeRegex: query.pickaxeRegex ?? ''
	});
	const [toggles, setToggles] = useState<Record<Toggle, boolean>>({
		ignoreCase: Boolean(query.ignoreCase),
		follow: Boolean(query.follow)
	});
	const [index, setIndex] = useState(0);
	const [problem, setProblem] = useState('');
	const field = FIELDS[index]!;

	const apply = (values: Record<TextField, string>) => {
		// Several paths can only come from the command line; keep them unless the field changed.
		const paths =
			values.path === initialPath
				? (query.paths ?? [])
				: values.path
					? [values.path]
					: [];
		const next: LogQuery = {
			...(query.revisions ? {revisions: query.revisions} : {}),
			...(query.all ? {all: true} : {}),
			...viewSettings(query),
			author: values.author,
			since: values.since,
			until: values.until,
			grep: values.grep,
			pickaxe: values.pickaxe,
			pickaxeRegex: values.pickaxeRegex,
			paths,
			ignoreCase: toggles.ignoreCase,
			follow: toggles.follow
		};
		try {
			logArgs(next);
		} catch (error) {
			if (error instanceof InvalidQueryError) return setProblem(error.message);
			throw error;
		}
		onApply(next);
	};

	useInput((input, key) => {
		if (key.escape) return onCancel();
		if (key.return) return apply(values);
		const last = FIELDS.length - 1;
		if (key.downArrow || (key.tab && !key.shift))
			return setIndex(index === last ? 0 : index + 1);
		if (key.upArrow || (key.tab && key.shift))
			return setIndex(index === 0 ? last : index - 1);
		setProblem('');
		if (isToggle(field.key)) {
			if (input === ' ')
				setToggles({...toggles, [field.key]: !toggles[field.key]});
			return;
		}
		const edited = editLine(values[field.key], input, key);
		if (!edited) return;
		const next = {...values, [field.key]: edited.value};
		setValues(next);
		if (edited.submit) apply(next);
	});

	const labelWidth = Math.max(...FIELDS.map((f) => f.label.length)) + 2;
	const rows: Row[] = [[{text: 'Filter commits', bold: true}], []];
	for (const [i, f] of FIELDS.entries()) {
		const active = i === index;
		const value: Segment[] = isToggle(f.key)
			? [{text: toggles[f.key] ? '[x]' : '[ ]', color: 'cyan'}]
			: [
					{text: values[f.key]},
					...(active ? [{text: '▏', color: 'cyan'}] : [])
				];
		rows.push([
			{text: active ? '› ' : '  ', color: 'cyan'},
			{text: f.label, width: labelWidth, bold: active},
			...value,
			{text: `   ${f.hint}`, dimColor: true}
		]);
	}
	rows.push([]);
	if (problem) rows.push([{text: problem, color: 'red'}]);
	while (rows.length < height - 1) rows.push([]);
	rows.push([
		{
			text: '↑/↓ field  type to edit  Ctrl+U clear  Space toggle  Enter apply  Esc cancel',
			dimColor: true
		}
	]);
	return <RowWindow rows={rows} offset={0} height={height} width={width} />;
}

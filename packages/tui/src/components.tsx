import {Box, Text} from 'ink';
import {layoutRow, type Row, type Style} from './text.js';

/** Draws one row at exactly `width` cells. All repository text reaches the screen through here. */
export function RowView({
	row,
	width,
	style = {}
}: {
	row: Row;
	width: number;
	style?: Style;
}) {
	return (
		<Text wrap="truncate" {...style}>
			{layoutRow(row, width, style).map(({text, ...segmentStyle}, i) => (
				<Text key={i} {...segmentStyle}>
					{text}
				</Text>
			))}
		</Text>
	);
}

/** Draws `height` rows of `rows` starting at `offset`, padding with blank lines. */
export function RowWindow({
	rows,
	offset,
	height,
	width,
	styleOf
}: {
	rows: readonly Row[];
	offset: number;
	height: number;
	width: number;
	styleOf?: (index: number) => Style | undefined;
}) {
	const visible = [];
	for (let i = 0; i < height; i++) {
		const index = offset + i;
		const style = styleOf?.(index);
		visible.push(
			<RowView
				key={i}
				row={rows[index] ?? []}
				width={width}
				{...(style ? {style} : {})}
			/>
		);
	}
	return <Box flexDirection="column">{visible}</Box>;
}

const HELP: [keys: string, action: string][] = [
	['j / ↓', 'Next commit, or scroll down'],
	['k / ↑', 'Previous commit, or scroll up'],
	['PgDn / Ctrl+F / Space', 'Page down'],
	['PgUp / Ctrl+B', 'Page up'],
	['g / Home', 'First commit, or top of the diff'],
	['G / End', 'Last commit (loads the whole history), or end of the diff'],
	['Enter', 'Open the selected commit in the detail pane'],
	['/', 'Search the loaded commits (subject, author, hash, refs)'],
	['n / N', 'Next or previous search match'],
	['r', 'Choose what to show: HEAD, all refs, a branch, tag or remote'],
	['f', 'Filter by author, date, message, path or content'],
	['F', 'Clear all filters'],
	['p', 'First parents only, or every parent again'],
	['o', 'Switch between topological and date order'],
	['R', 'Hide or show remote branches'],
	['w', 'Ignore or show whitespace changes in diffs'],
	['s', 'Side-by-side diffs (160 columns or wider) or unified'],
	['] / [', 'Next or previous change in the diff'],
	['a', 'Whole files (every line, changes aligned) or only the changes'],
	['e', 'Expand or collapse large diffs'],
	[
		'm',
		'Compare the selected commit with the next one you select; m again to stop'
	],
	['.', 'While comparing: from the merge base (A...B) or directly (A..B)'],
	['Tab', 'Switch between the commit list and the detail pane'],
	['q / Esc', 'Back to the commit list; q quits from the list'],
	['Ctrl+C', 'Quit'],
	['?', 'Show or hide this help']
];

export function HelpScreen({width, height}: {width: number; height: number}) {
	const keyWidth = Math.max(...HELP.map(([k]) => k.length)) + 3;
	const rows: Row[] = [
		[{text: 'gitdiff keys', bold: true}],
		[],
		...HELP.map(([keys, action]): Row => [
			{text: keys, width: keyWidth, color: 'cyan'},
			{text: action}
		]),
		[],
		[{text: 'Press any key to close.', dimColor: true}]
	];
	return <RowWindow rows={rows} offset={0} height={height} width={width} />;
}

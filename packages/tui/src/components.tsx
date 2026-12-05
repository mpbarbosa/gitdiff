import {Box, Text} from 'ink';
import {BINDINGS} from './keys.js';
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

/** The help screen's lines, from the key table. */
const HELP = BINDINGS.map(({keys, help}) => [keys.join(' / '), help] as const);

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

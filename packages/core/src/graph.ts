// Commit graph layout: gives each commit a column and each parent edge a path, one row per commit,
// computed incrementally so it keeps up with a history that is still loading.
//
// Lanes stay in their column. A commit takes the leftmost lane that leads to it, every other lane
// leading to it ends on its row, and its first parent continues straight down. Further parents get
// new lanes. git instead shifts lanes sideways to keep them packed and spends extra lines drawing
// the shifts; with one row per commit some of those shifts cannot be drawn without lines touching
// ambiguously, so the columns differ from git's while the commits, their order and every edge are
// the same.
//
// Each row is a list of cells, one per column, with a bit for each direction a line leaves the
// cell. Every horizontal line on a row touches that row's commit, so a row always reads one way.

/** A line leaves the cell upwards, towards the row above. */
export const UP = 1;
/** A line leaves the cell downwards. */
export const DOWN = 2;
/** A horizontal line leaves the cell to the left. */
export const LEFT = 4;
/** A horizontal line leaves the cell to the right, crossing the gap before the next column. */
export const RIGHT = 8;
/** The row's commit is in this cell. */
export const NODE = 16;
/** A lane passes behind the row's horizontal line here, without connecting to it. */
export const CROSS = 32;

export interface GraphRow {
	/** The commit's column. */
	column: number;
	/** One cell per column, made of the bits above. Columns past the end are empty. */
	cells: Uint8Array;
	/**
	 * A colour index per column: the lane in that column, or for a cell where one lane ends and
	 * another starts, the one that starts. Lanes take colours in turn as they start, and a first
	 * parent keeps its child's colour, so a branch keeps one colour down its whole length.
	 */
	colors: Uint8Array;
}

export interface GraphOptions {
	/** Draw only first-parent edges, as `git log --graph --first-parent` does. */
	firstParent?: boolean;
	/**
	 * Which parents will be listed. git draws an edge only to a parent that is shown, so parents
	 * outside a range, hidden by `--since` or skipped by `--follow` get none. Default: all of them,
	 * which is right while more history may still arrive.
	 */
	isShown?: (hash: string) => boolean;
	/** How many colours to cycle through. Default 6. */
	colors?: number;
}

interface Lane {
	/** The commit this lane leads to. */
	target: string;
	color: number;
}

export class GraphLayout {
	private readonly lanes: (Lane | null)[] = [];
	private nextColor = 0;
	private readonly colorCount: number;

	constructor(private readonly options: GraphOptions = {}) {
		this.colorCount = options.colors ?? 6;
	}

	/** Lanes still waiting for a commit that has not been laid out yet. */
	get openLanes(): number {
		return this.lanes.filter(Boolean).length;
	}

	/** Lays out the next commit. Commits must come children first, as `--topo-order` gives them. */
	push(hash: string, parents: readonly string[]): GraphRow {
		const lanes = this.lanes;
		const above = lanes.slice();
		const ends: number[] = [];
		for (const [i, lane] of lanes.entries()) {
			if (lane?.target === hash) ends.push(i);
		}
		const column = ends[0] ?? freeSlot(lanes, 0, new Set()) ?? lanes.length;
		const color = ends.length ? lanes[column]!.color : this.takeColor();
		for (const i of ends) lanes[i] = null;

		const shown = this.options.isShown;
		let edges = [...new Set(parents)].filter((p) => !shown || shown(p));
		if (this.options.firstParent) edges = edges.slice(0, 1);
		const starts: number[] = [];
		if (edges.length) {
			lanes[column] = {target: edges[0]!, color};
			starts.push(column);
		}
		const taken = new Set(starts);
		for (const parent of edges.slice(1)) {
			// Prefer a free column to the right, so merges read left to right; then a gap on the left.
			const slot =
				freeSlot(lanes, column + 1, taken) ??
				freeSlot(lanes, 0, taken) ??
				lanes.length;
			lanes[slot] = {target: parent, color: this.takeColor()};
			starts.push(slot);
			taken.add(slot);
		}
		while (lanes.length && !lanes[lanes.length - 1]) lanes.pop();

		return drawRow(column, color, above, lanes, ends, starts);
	}

	private takeColor(): number {
		const color = this.nextColor;
		this.nextColor = (this.nextColor + 1) % this.colorCount;
		return color;
	}
}

function freeSlot(
	lanes: readonly (Lane | null)[],
	from: number,
	taken: ReadonlySet<number>
): number | undefined {
	for (let i = from; i < lanes.length; i++) {
		if (!lanes[i] && !taken.has(i)) return i;
	}
	return undefined;
}

function drawRow(
	column: number,
	color: number,
	above: readonly (Lane | null)[],
	below: readonly (Lane | null)[],
	ends: readonly number[],
	starts: readonly number[]
): GraphRow {
	const width = Math.max(above.length, below.length, column + 1);
	const cells = new Uint8Array(width);
	const colors = new Uint8Array(width);
	const endpoints = [...ends, ...starts].filter((i) => i !== column);
	const left = Math.min(column, ...endpoints);
	const right = Math.max(column, ...endpoints);

	for (let i = 0; i < width; i++) {
		const ending = ends.includes(i);
		const starting = starts.includes(i);
		// A lane that neither ends nor starts here is passing by on its way further down.
		const passing = Boolean(above[i]) && !ending;
		let cell = 0;
		if (i === column) cell |= NODE;
		if (ending || passing) cell |= UP;
		if (starting || passing) cell |= DOWN;
		if (i > left && i <= right) cell |= LEFT;
		if (i >= left && i < right) cell |= RIGHT;
		if (passing && cell & (LEFT | RIGHT)) cell |= CROSS;
		cells[i] = cell;
		colors[i] =
			i === column
				? color
				: starting
					? below[i]!.color
					: (above[i]?.color ?? 0);
	}
	return {column, cells, colors};
}

/**
 * Lays out a whole list at once. Use it after the last commit has arrived when `openLanes` shows
 * edges to parents that never appeared: passing the shown hashes drops those edges.
 */
export function layoutGraph(
	commits: readonly {hash: string; parents: readonly string[]}[],
	options: GraphOptions = {}
): GraphRow[] {
	const layout = new GraphLayout(options);
	return commits.map((c) => layout.push(c.hash, c.parents));
}

/**
 * Reads the edges back out of laid-out rows, as `[child, parent]` hash pairs, following each line
 * from the commit it leaves to the commit it reaches. An edge that runs past the last row (to a
 * parent not loaded yet) is left out. Throws if a line breaks off, which would mean a row cannot
 * be read unambiguously.
 */
export function readEdges(
	rows: readonly GraphRow[],
	hashes: readonly string[]
): [string, string][] {
	const cell = (row: number, column: number) => rows[row]!.cells[column] ?? 0;
	const edges: [string, string][] = [];
	for (const [r, row] of rows.entries()) {
		const starts: number[] = [];
		for (const [i, c] of row.cells.entries()) {
			const joined = c & (LEFT | RIGHT) && !(c & CROSS);
			if (c & DOWN && (c & NODE || joined)) starts.push(i);
		}
		for (const start of starts) {
			for (let k = r + 1; ; k++) {
				if (k === rows.length) break;
				const c = cell(k, start);
				// A line from above ends at the node, or at a corner that joins the node's row.
				if (c & NODE || (c & UP && c & (LEFT | RIGHT) && !(c & CROSS))) {
					edges.push([hashes[r]!, hashes[k]!]);
					break;
				}
				if (!(c & UP && c & DOWN)) {
					throw new Error(
						`Line from ${hashes[r]} breaks off at row ${k}, column ${start}`
					);
				}
			}
		}
	}
	return edges;
}

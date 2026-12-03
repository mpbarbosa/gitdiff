// Window arithmetic for scrolling lists.

export function clamp(value: number, min: number, max: number): number {
	return Math.max(min, Math.min(max, value));
}

/** The smallest change to `offset` that keeps `selected` inside a window of `height` rows. */
export function follow(
	offset: number,
	selected: number,
	height: number
): number {
	if (height <= 0) return selected;
	if (selected < offset) return selected;
	if (selected >= offset + height) return selected - height + 1;
	return offset;
}

/** Largest offset that still fills the window, for content of `total` rows. */
export function maxOffset(total: number, height: number): number {
	return Math.max(0, total - height);
}

// What a selection on the screen takes: the words alone, without the marks beside them, and of a change's two sides the
// one it began on. pi-tui asks one method for the columns of each line, for what it lights and for what it copies.
import { TuiAltScreen, visibleWidth } from "@earendil-works/pi-tui";
import { type Line, type Side, type Span, sideAt, wordsIn } from "../../tui/ink.ts";

interface Point {
	row: number;
	col: number;
	/** Set for a point on what scrolls, whose rows count from its first line. */
	scrollView?: unknown;
}
interface Selection {
	start: Point;
	end: Point;
}
interface Selecting {
	getSelectionBounds(): Selection | undefined;
	getSelectionColumns(
		line: string,
		row: number,
		selection: Selection,
		from?: number,
		to?: number,
	): { start: number; end: number };
}

/** The line at a row: of what scrolls, or of the screen; nothing where Castro did not draw it. */
export type LineAt = (row: number, isScrolled: boolean) => Line | undefined;

/** The side of a change a selection began on, and so stays on. */
let side: Side = "is";

export function selectionBegins(line: Line | undefined, column: number): void {
	side = line ? sideAt(line, column) : "is";
}

/** Has selections take words alone, by the lines `lineAt` tells. */
export function selectWords(lineAt: LineAt): void {
	const screen = TuiAltScreen.prototype as unknown as Selecting;
	const columnsOf = screen.getSelectionColumns;
	screen.getSelectionColumns = function (line, row, selection, from = 0, to = visibleWidth(line)) {
		// Rows count from the top of the screen as it is drawn, and from the first line of what scrolls as it is copied.
		const start = this.getSelectionBounds()?.start ?? selection.start;
		const own = lineAt(row - selection.start.row + start.row, start.scrollView !== undefined);
		const words: Span | undefined = own && wordsIn(own, side);
		return columnsOf.call(this, line, row, selection, Math.max(from, words?.from ?? 0), Math.min(to, words?.to ?? to));
	};
}

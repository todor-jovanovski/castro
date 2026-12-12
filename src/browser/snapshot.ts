// What changed between two of Playwright's snapshots of a page for AI, so an action's answer shows what it changed
// rather than the whole page again. A snapshot is a tree written as indented lines, "- role "name" [ref=e5]: text",
// whose references stay with their elements from one snapshot to the next.

export interface SnapshotChange {
	/** The lines of the new snapshot that are new or changed, marked +, with the lines of the elements holding them. */
	text: string;
	/** How many of its lines are new or changed. */
	changed: number;
	/** The elements of the old snapshot that are gone, the outermost of each part that went. */
	gone: string[];
}

/** Changes beyond this share of the new snapshot's lines read better as the whole snapshot. */
const MOSTLY_NEW = 0.5;

function refOf(line: string): string | undefined {
	return /\[ref=([^\]]+)\]/.exec(line)?.[1];
}

function indentOf(line: string): number {
	return line.length - line.trimStart().length;
}

/** A line as it is compared: without the mark of the element that has the focus, which moves with every action. */
function compared(line: string): string {
	return line.replace(" [active]", "");
}

/** The index of the line's parent, the nearest line above it indented less, or -1 for a line at the top. */
function parentOf(lines: readonly string[], index: number): number {
	const indent = indentOf(lines[index] ?? "");
	for (let parent = index - 1; parent >= 0; parent--) {
		if (indentOf(lines[parent] ?? "") < indent) return parent;
	}
	return -1;
}

/**
 * The lines of each snapshot that the other lacks, matched by their text, the first of equal lines with the first,
 * which keeps lines that only moved, as when an item is added above them, from counting as changed.
 */
function unmatched(before: string[], after: string[]): { added: boolean[]; removed: boolean[] } {
	const waiting = new Map<string, number[]>();
	before.forEach((line, index) => {
		const key = compared(line);
		const list = waiting.get(key) ?? [];
		list.push(index);
		waiting.set(key, list);
	});
	const removed = before.map(() => true);
	const added = after.map((line) => {
		const index = waiting.get(compared(line))?.shift();
		if (index === undefined) return true;
		removed[index] = false;
		return false;
	});
	return { added, removed };
}

/**
 * What changed from one snapshot to the next: undefined when nothing did, and "most" when most of the page did, which
 * the whole snapshot shows better.
 */
export function snapshotChange(before: string, after: string): SnapshotChange | undefined | "most" {
	const old = before.split("\n").filter((line) => line.trim() !== "");
	const now = after.split("\n").filter((line) => line.trim() !== "");
	const { added, removed } = unmatched(old, now);
	const byRef = new Map<string, number>();
	now.forEach((line, index) => {
		const ref = refOf(line);
		if (ref !== undefined) byRef.set(ref, index);
	});
	// What went from inside an element still there, as a text or an option without a reference of its own, changed
	// that element.
	const gone: string[] = [];
	old.forEach((line, index) => {
		if (!removed[index]) return;
		const ref = refOf(line);
		if (ref !== undefined && byRef.has(ref)) return;
		let holder = parentOf(old, index);
		while (holder >= 0 && refOf(old[holder] ?? "") === undefined) holder = parentOf(old, holder);
		const kept = holder >= 0 ? byRef.get(refOf(old[holder] ?? "") ?? "") : undefined;
		if (ref === undefined) {
			if (kept !== undefined) added[kept] = true;
			return;
		}
		const parent = parentOf(old, index);
		if (parent < 0 || !removed[parent]) gone.push(line);
	});
	const changed = added.filter(Boolean).length;
	if (changed === 0 && gone.length === 0) return undefined;
	if (changed > now.length * MOSTLY_NEW) return "most";
	const shown = now.map(() => false);
	now.forEach((_line, index) => {
		if (!added[index]) return;
		shown[index] = true;
		for (let parent = parentOf(now, index); parent >= 0; parent = parentOf(now, parent)) shown[parent] = true;
	});
	const lines: string[] = [];
	let skipped = false;
	now.forEach((line, index) => {
		if (!shown[index]) {
			skipped = true;
			return;
		}
		if (skipped && lines.length > 0) lines.push("  …");
		skipped = false;
		lines.push(`${added[index] ? "+" : " "} ${line}`);
	});
	if (skipped && lines.length > 0) lines.push("  …");
	return { text: lines.join("\n"), changed, gone };
}

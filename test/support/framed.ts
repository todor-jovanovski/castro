// What a component of Castro's terminal UI shows, as plain text: each line without its styles, and without the sides of
// the frame it may stand in.
import { type Component, stripTerminalSequences } from "@earendil-works/pi-tui";

export function plainLines(component: Pick<Component, "render">, width: number): string[] {
	return component
		.render(width)
		.map((line) => stripTerminalSequences(line).trimEnd())
		.map((line) => (line.startsWith("│ ") ? line.replace(/^│ | *│$/g, "") : line));
}

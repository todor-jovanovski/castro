// How Castro changes the Markdown pi shows, for display only: the session and the model's context keep the plain
// text. A message's location line shows dimmed. pi keeps one Markdown transformer per extension, so Castro's changes
// are one transformer.
import type { ExtensionAPI, ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import { trailingLocationLine } from "./location-line.ts";

/** A user message's Markdown with its location line dimmed, by a dimming function such as the theme's. */
export function dimLocationLine(markdown: string, dim: (text: string) => string): string {
	const line = trailingLocationLine(markdown);
	if (!line) return markdown;
	return `${markdown.slice(0, markdown.length - line.length)}${dim(line)}`;
}

/** Registers Castro's Markdown transformer; ui gives the current theme, once there is an interactive session. */
export function registerMarkdown(pi: ExtensionAPI, ui: () => ExtensionUIContext | undefined): void {
	pi.registerMarkdownTransformer(
		(markdown, { messageType }) => {
			if (messageType !== "user") return markdown;
			const theme = ui()?.theme;
			return theme ? dimLocationLine(markdown, (text) => theme.fg("dim", text)) : markdown;
		},
		{ messageTypes: ["user", "assistant", "assistant-thinking"] },
	);
}

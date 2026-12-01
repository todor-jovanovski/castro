// How Castro changes the Markdown pi shows, for display only: the session and the model's context keep the plain
// text. File references become castro: links, and a message's location line shows dimmed. pi keeps one Markdown
// transformer per extension, so Castro's changes are one transformer.
import type { ExtensionAPI, ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import { getCapabilities } from "@earendil-works/pi-tui";
import { linkerFor, linkMarkdown, type PathResolver } from "./links.ts";
import { trailingLocationLine } from "./location-line.ts";

/** A user message's Markdown with its location line dimmed, by a dimming function such as the theme's. */
export function dimLocationLine(markdown: string, dim: (text: string) => string): string {
	const line = trailingLocationLine(markdown);
	if (!line) return markdown;
	return `${markdown.slice(0, markdown.length - line.length)}${dim(line)}`;
}

/**
 * Registers Castro's Markdown transformer: ui gives the current theme, once there is an interactive session, and cwd
 * the session's folder, which references are relative to. Without hyperlinks in the terminal, pi would print each
 * link's address beside it, so references stay plain text.
 */
export function registerMarkdown(
	pi: ExtensionAPI,
	ui: () => ExtensionUIContext | undefined,
	cwd: () => string,
	resolver: PathResolver,
): void {
	const link = linkerFor(resolver, () => [cwd()]);
	pi.registerMarkdownTransformer(
		(markdown, { messageType }) => {
			const linked = getCapabilities().hyperlinks ? linkMarkdown(markdown, link) : markdown;
			if (messageType !== "user") return linked;
			const theme = ui()?.theme;
			return theme ? dimLocationLine(linked, (text) => theme.fg("dim", text)) : linked;
		},
		{ messageTypes: ["user", "assistant", "assistant-thinking"] },
	);
}

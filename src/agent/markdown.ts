// How Castro changes the Markdown pi shows, for display only: the session and the model's context keep the plain
// text. File references become castro: links, and a message's location line shows dimmed. pi keeps one Markdown
// transformer per extension, so Castro's changes are one transformer.
import type { ExtensionAPI, ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import { getCapabilities } from "@earendil-works/pi-tui";
import { type LinkWriter, linkerFor, linkMarkdown, type PathResolver } from "./links.ts";
import { trailingLocationLine } from "./location-line.ts";

/** A user message's Markdown with its location line dimmed, by a dimming function such as the theme's. */
export function dimLocationLine(markdown: string, dim: (text: string) => string): string {
	const line = trailingLocationLine(markdown);
	if (!line) return markdown;
	return `${markdown.slice(0, markdown.length - line.length)}${dim(line)}`;
}

/**
 * Writes a castro: link into Markdown as an OSC 8 hyperlink, styled as pi styles a Markdown link when there is a
 * theme. It ends with BEL rather than Esc \, whose backslash Markdown would take for an escape before punctuation.
 */
export function hyperlinkWriter(theme: ExtensionUIContext["theme"] | undefined): LinkWriter {
	return (text, url) => {
		const shown = theme ? theme.fg("mdLink", theme.underline(text)) : text;
		return `\x1b]8;;${url}\x07${shown}\x1b]8;;\x07`;
	};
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
			const theme = ui()?.theme;
			const linked = getCapabilities().hyperlinks ? linkMarkdown(markdown, link, hyperlinkWriter(theme)) : markdown;
			if (messageType !== "user") return linked;
			return theme ? dimLocationLine(linked, (text) => theme.fg("dim", text)) : linked;
		},
		{ messageTypes: ["user", "assistant", "assistant-thinking"] },
	);
}
